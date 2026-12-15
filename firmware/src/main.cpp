// SPANDAN sensor node: ESP32 + ADXL345 (SPI) → 10 s vibration windows over Bluetooth LE to the phone (docs/03).
//
// Two tasks:
//   sampler (core 1): ADXL345 FIFO watermark interrupt → read samples → queue (or a synthetic signal when built
//                     with SPANDAN_FAKE_SENSOR, for testing the board and the app with no accelerometer wired)
//   loop    (core 1): every `period` seconds, if the phone is connected and said START, take one window:
//                     pull samples from the queue, pack them into chunks (frame.h), notify each chunk, then the
//                     end chunk with the sample count and CRC-32.
// The phone, not the node, stores the windows: with no phone connected, windows are skipped.
// Run log (runlog.h): independent of the phone, every 60 s the loop takes a 2 s snapshot of the Y axis and writes
// one 20-byte record (running yes/no, RMS, peak) to a LittleFS ring; a BOOT record is written at every power-on.
// The phone pulls the records it has not seen with the LOG command.
// Sensor box panel (panel.h, all optional): DS18B20 motor temperature (in STATUS as temp_c), green/yellow/red
// LEDs, a buzzer and an SSD1306 OLED. The phone sends its state (STATE ok 96 ...) and the box shows it.
// Owner key (auth.h): a claimed box starts every connection locked until the phone answers AUTH; BOOT held 10 s resets it.
// OTA: the phone can send a new firmware over Bluetooth (OTA_BEGIN / chunks on OTA_UUID / OTA_END, SHA-256 checked).
// ADXL345 missing: BLE starts anyway, the app is told (STATUS fault "adxl_missing") and the probe retries every 5 s.
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Arduino.h>
#include <driver/gpio.h>
#include <DallasTemperature.h>
#include <NimBLEDevice.h>
#include <LittleFS.h>
#include <OneWire.h>
#include <Preferences.h>
#include <SPI.h>
#include <Wire.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_random.h>
#include <esp_timer.h>
#include <mbedtls/build_info.h>
#include <mbedtls/md.h>
#if __has_include(<psa/crypto.h>)
#include <psa/crypto.h>  // mbedtls 4: md.h runs on PSA, which must be initialised first
#define SPANDAN_PSA 1
#endif
#include <esp_mac.h>  // esp_read_mac (its own header since ESP-IDF 5 / Arduino-ESP32 3)

#include "auth.h"
#include "frame.h"
#include "panel.h"
#include "runlog.h"

#ifndef FW_VERSION
#define FW_VERSION "0.2.2"
#endif

// ---- wiring (docs/03 §2) ----
#if defined(CONFIG_IDF_TARGET_ESP32S3)
// ESP32-S3 camera board (N16R8 + OV3660, ESP32-S3-EYE layout): the camera uses GPIO 4-13 and 15-18, PSRAM 35-37,
// the SD slot 38-40 and USB 19/20, so the ADXL345 goes on pins none of them use. IO2 is the board's own LED.
constexpr int PIN_CS = 21, PIN_MOSI = 14, PIN_SCK = 47, PIN_MISO = 41, PIN_INT1 = 42, PIN_LED = 2;
#else
constexpr int PIN_CS = 5, PIN_MISO = 19, PIN_MOSI = 23, PIN_SCK = 18, PIN_INT1 = 4, PIN_LED = 2;
#endif
// Optional DS3231 clock (I2C 0x68): pins free on both boards (S3: not camera 4-13/15-18, PSRAM, SD, USB, ADXL, LED).
#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int PIN_SDA = 1, PIN_SCL = 3;
#else
constexpr int PIN_SDA = 21, PIN_SCL = 22;
#endif
constexpr uint8_t RTC_ADDR = 0x68;
// Sensor box panel. S3: GPIO 38-40 are the micro-SD slot's lines (leave the slot empty); 45 is a boot strap pin
// that must stay low at power-on, which an LED to GND does. OLED on the same I2C pins as the clock.
#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int PIN_TEMP = 38, PIN_GREEN = 39, PIN_YELLOW = 40, PIN_RED = 45, PIN_BUZZER = 48;
#else
constexpr int PIN_TEMP = 13, PIN_GREEN = 25, PIN_YELLOW = 26, PIN_RED = 27, PIN_BUZZER = 33;
#endif
constexpr uint8_t OLED_ADDR = 0x3C;
constexpr uint32_t TEMP_PERIOD_MS = 15000;  // a reading at least every 15 s; one conversion takes ~0.4 s at 11 bits
constexpr uint32_t BEEP_US = 150000;  // active buzzer: steady power, it makes its own tone (loudest)
constexpr uint32_t SPI_HZ = 5000000;
constexpr int PIN_BOOT = 0;                 // the BOOT button: held 10 s clears the owner key
constexpr uint32_t CHIP_RETRY_MS = 5000;    // ADXL345 not found: look again this often
constexpr uint32_t OTA_ACK_BYTES = 4096;    // a progress note to the phone every this many bytes written
constexpr uint32_t OTA_IDLE_MS = 20000;     // no chunk for this long aborts the update
constexpr size_t OTA_CHUNK = 244;           // largest chunk: MTU 247 - 3
constexpr int OTA_QUEUE = 48;               // chunks the BLE task may queue while loop() writes flash

// ---- sampling plan (docs/03 §3) ----
constexpr uint32_t ODR_HZ = 3200;       // the app assumes 3,200 Hz (frontend/src/lib/signal.ts FS)
constexpr uint32_t WINDOW_SECONDS = 10;
constexpr uint32_t WINDOW_SAMPLES = ODR_HZ * WINDOW_SECONDS;
constexpr uint32_t DEFAULT_PERIOD_S = 60;
constexpr uint32_t HEARTBEAT_MS = 30000;

// ---- run log ----
constexpr uint32_t LOG_PERIOD_S = 60;
constexpr uint32_t SNAP_SAMPLES = ODR_HZ * 2;  // 2 s snapshot
constexpr uint16_t DEFAULT_RUN_RMS = 25;       // mg: RMS at or above this = motor running
constexpr const char* LOG_FILE = "/runlog.bin";

// ---- BLE profile (docs/03 §4) ----
#define SERVICE_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define CONTROL_UUID "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
#define DATA_UUID "6e400003-b5a3-f393-e0a9-e50e24dcca9e"
#define STATUS_UUID "6e400004-b5a3-f393-e0a9-e50e24dcca9e"
#define LOG_UUID "6e400005-b5a3-f393-e0a9-e50e24dcca9e"
#define OTA_UUID "6e400006-b5a3-f393-e0a9-e50e24dcca9e"  // write-without-response: firmware chunks; notify: READY/PROG/DONE/ERR

struct Sample { int16_t x, y, z; };

static QueueHandle_t samples;               // sampler → loop, ~1.3 s of data
static volatile bool sampling = false;      // sampler pushes only while a window is being taken
static volatile uint32_t sampleOverruns = 0;
static SemaphoreHandle_t fifoReady;

static NimBLECharacteristic *dataChr, *statusChr, *logChr, *otaChr;
static volatile bool connected = false, started = false, sendNow = false;
static volatile uint16_t peerMtu = 23, connHandle = 0;
static volatile uint32_t periodS = DEFAULT_PERIOD_S, identifyAt = 0;
static volatile bool identifyOn = false;  // identify runs 5 s from identifyAt (wrap-safe: unsigned subtraction)
// run log state. The BLE callback only sets values and flags; flash and I2C work happens in loop().
static Preferences prefs;
static uint16_t bootNo = 0;
static uint32_t nextSeq = 0;
static volatile uint16_t runRms = DEFAULT_RUN_RMS;
static volatile uint32_t bootEpoch = 0;  // unix time at uptime 0 of this boot; 0 = unknown
static volatile bool timeFromRtc = false, rtcPresent = false;
static volatile bool timeDirty = false, runRmsDirty = false, logReq = false;
static volatile uint32_t logFrom = 0;
static uint32_t uptimeS() { return (uint32_t)(esp_timer_get_time() / 1000000); }  // 64-bit clock: no 49-day wrap
static uint32_t windowId = 0, droppedChunks = 0, droppedWindows = 0;
static char bleName[16] = "SPANDAN";

// owner key and lock (auth.h). The BLE callbacks only set values and flags; NVS is written by loop().
static spandan::Access acc;
static volatile bool keySave = false, keyClear = false;
static const char* lastErr = "";  // reason for the last refused command, shown in STATUS "err"
static bool bleOpen() { return !acc.claimed || acc.unlocked; }  // unclaimed box, or this connection proved the key
static void hmacSha256(const uint8_t* key, size_t kl, const uint8_t* msg, size_t ml, uint8_t out[32]) {
#if MBEDTLS_VERSION_MAJOR >= 4  // mbedtls 4 keeps its HMAC calls private: use the PSA API
  constexpr psa_algorithm_t alg = PSA_ALG_HMAC(PSA_ALG_SHA_256);
  psa_key_attributes_t at = PSA_KEY_ATTRIBUTES_INIT;
  psa_set_key_type(&at, PSA_KEY_TYPE_HMAC);
  psa_set_key_bits(&at, kl * 8);
  psa_set_key_usage_flags(&at, PSA_KEY_USAGE_SIGN_MESSAGE);
  psa_set_key_algorithm(&at, alg);
  mbedtls_svc_key_id_t id;
  size_t n = 0;
  memset(out, 0, 32);  // on any failure the answer is all zero, which never matches
  if (psa_import_key(&at, key, kl, &id) != PSA_SUCCESS) return;
  psa_mac_compute(id, alg, msg, ml, out, 32, &n);
  psa_destroy_key(id);
#else
  mbedtls_md_context_t c;
  mbedtls_md_init(&c);
  mbedtls_md_setup(&c, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&c, key, kl);
  mbedtls_md_hmac_update(&c, msg, ml);
  mbedtls_md_hmac_finish(&c, out);
  mbedtls_md_free(&c);
#endif
}

// ADXL345 present? (always true on the test board). Until it is found, no windows or run-log snapshots.
#ifdef SPANDAN_FAKE_SENSOR
static constexpr bool chipOk = true;
#else
static volatile bool chipOk = false;
#endif

// OTA over Bluetooth. The BLE task queues chunks; loop() writes them to flash (the BLE callbacks never touch flash).
enum : uint8_t { OTA_IDLE, OTA_RECEIVING };
struct OtaChunk { uint8_t len; uint8_t data[OTA_CHUNK]; };
static volatile uint8_t otaMode = OTA_IDLE;
static volatile bool otaBeginReq = false, otaEndReq = false, otaAbortReq = false, otaOverflow = false;
static spandan::OtaBegin otaWanted;
static spandan::OtaCount otaCount;
static QueueHandle_t otaQueue = nullptr;
static mbedtls_md_context_t otaSha;  // SHA-256 of the image as it arrives
static uint32_t otaRxAt = 0;

// panel: temperature, LEDs, buzzer, OLED (all optional hardware)
static OneWire oneWire(PIN_TEMP);
static DallasTemperature temps(&oneWire);
static Adafruit_SSD1306 oled(128, 64, &Wire, -1);
static bool tempPresent = false, oledPresent = false;
static volatile float tempC = NAN;  // last motor temperature, NAN = none
static volatile spandan::BoxState phoneState = spandan::BoxState::Waiting;
static volatile int phoneHealth = -1;
static volatile uint32_t phoneStateAt = 0;
static int lastRmsMg = -1;  // vibration of the last reading or run-log snapshot (radial axis, mg); -1 = none yet
static esp_timer_handle_t beepOff = nullptr;
static volatile uint8_t beepReq = 0;     // beeps asked for (IDENTIFY); alerts beep from loop()
static uint32_t lastWindowMs = 0;

#ifdef SPANDAN_FAKE_SENSOR
// Test board (no accelerometer): the same signal model as the app's simulator (frontend/src/lib/signal.ts
// generateWindow), so the cloud diagnoses the same faults. The app changes it with FAULT <name> <severity 0..1>.
enum : uint8_t { F_NONE, F_IMBALANCE, F_BEARING_OUTER, F_LOOSENESS };
static const char* const FAULT_NAMES[] = {"none", "imbalance", "bearing_outer", "looseness"};
static volatile uint8_t fakeFault = F_NONE;
static volatile float fakeSeverity = 0;
static float gauss() {  // Box-Muller
  const float u1 = ((esp_random() >> 8) + 1) / 16777217.0f, u2 = (esp_random() >> 8) / 16777216.0f;
  return sqrtf(-2 * logf(u1)) * cosf(2 * PI * u2);
}
static float uniform01() { return (esp_random() >> 8) / 16777216.0f; }
#endif

// ---------------- ADXL345 ----------------
namespace adxl {
constexpr uint8_t DEVID = 0x00, BW_RATE = 0x2C, POWER_CTL = 0x2D, INT_ENABLE = 0x2E, INT_MAP = 0x2F,
                  DATA_FORMAT = 0x31, DATAX0 = 0x32, FIFO_CTL = 0x38, FIFO_STATUS = 0x39;
SPISettings spi(SPI_HZ, MSBFIRST, SPI_MODE3);

void write(uint8_t reg, uint8_t v) {
  SPI.beginTransaction(spi);
  digitalWrite(PIN_CS, LOW);
  SPI.transfer(reg & 0x3F);
  SPI.transfer(v);
  digitalWrite(PIN_CS, HIGH);
  SPI.endTransaction();
}
void read(uint8_t reg, uint8_t* out, size_t n) {
  SPI.beginTransaction(spi);
  digitalWrite(PIN_CS, LOW);
  SPI.transfer(0x80 | (n > 1 ? 0x40 : 0) | (reg & 0x3F));  // read, multi-byte
  for (size_t i = 0; i < n; i++) out[i] = SPI.transfer(0);
  digitalWrite(PIN_CS, HIGH);
  SPI.endTransaction();
}
uint8_t read8(uint8_t reg) { uint8_t v; read(reg, &v, 1); return v; }

bool begin() {
  pinMode(PIN_CS, OUTPUT);
  digitalWrite(PIN_CS, HIGH);
  static bool spiStarted = false;  // begin() runs again every few seconds while the chip is missing
  if (!spiStarted) { SPI.begin(PIN_SCK, PIN_MISO, PIN_MOSI, PIN_CS); spiStarted = true; }
  if (read8(DEVID) != 0xE5) return false;
  write(POWER_CTL, 0x00);    // standby while configuring
  write(BW_RATE, 0x0F);      // 3,200 Hz output data rate
  write(DATA_FORMAT, 0x0B);  // full resolution (3.9 mg/LSB), ±16 g, INT active high
  write(FIFO_CTL, 0x90);     // stream mode, watermark at 16 samples
  write(INT_MAP, 0x00);      // all interrupts on INT1
  write(INT_ENABLE, 0x02);   // watermark interrupt
  write(POWER_CTL, 0x08);    // measure
  return true;
}

// Empties the FIFO (up to 32 entries); each read of DATAX0..DATAZ1 pops one sample.
void drain() {
  uint8_t entries = read8(FIFO_STATUS) & 0x3F;
  for (uint8_t i = 0; i < entries; i++) {
    uint8_t b[6];
    read(DATAX0, b, 6);
    if (!sampling) continue;
    Sample s{(int16_t)(b[0] | b[1] << 8), (int16_t)(b[2] | b[3] << 8), (int16_t)(b[4] | b[5] << 8)};
    if (xQueueSend(samples, &s, 0) != pdTRUE) sampleOverruns++;
  }
}
}  // namespace adxl

void IRAM_ATTR onFifoWatermark() {
  BaseType_t woke = pdFALSE;
  xSemaphoreGiveFromISR(fifoReady, &woke);
  if (woke) portYIELD_FROM_ISR();
}

void samplerTask(void*) {
#ifdef SPANDAN_FAKE_SENSOR
  // No accelerometer: a 2,880 RPM motor (48 Hz shaft), plus the fault the app asked for (FAULT command).
  constexpr double F1 = 48.0, BPFO = 3.585 * F1, RESONANCE = 1200, DECAY = 900;  // as in signal.ts
  constexpr uint32_t RING_LEN = ODR_HZ * 4 / 1000;                               // 4 ms of ringing per impact
  const auto counts = [](float g) { return (int16_t)constrain(lroundf(g / 0.0039f), -32768L, 32767L); };
  TickType_t last = xTaskGetTickCount();
  uint32_t n = 0, ringK = RING_LEN;
  double nextImpact = 0;
  float ringAmp = 0;
  for (;;) {
    vTaskDelayUntil(&last, pdMS_TO_TICKS(10));  // 32 samples every 10 ms = 3,200 Hz
    for (int i = 0; i < 32; i++, n++) {
      if (!sampling) continue;
      const uint8_t f = fakeFault;
      const float sv = fakeSeverity;
      const double t = (double)n / ODR_HZ;  // double: a float clock loses the 48 Hz phase after a few hours
      const float a1 = 0.05f * (f == F_IMBALANCE ? 1 + 7 * sv : 1);
      const float a2 = 0.015f * (f == F_LOOSENESS ? 1 + 6 * sv : 1);
      const float loose = f == F_LOOSENESS ? 0.03f * sv : 0;
      const float noise = 0.02f * (f == F_LOOSENESS ? 1 + 1.5f * sv : 1);
      float base = a1 * sin(2 * PI * F1 * t) + a2 * sin(2 * PI * 2 * F1 * t + 1.0) + 0.01f * sin(2 * PI * 100 * t);
      if (loose > 0) {
        for (int h = 3; h <= 6; h++) base += loose / (h - 2) * sin(2 * PI * h * F1 * t + h);
        base += loose * 0.6f * sin(2 * PI * 0.5 * F1 * t);  // half-order component typical of looseness
      }
      float y = base + noise * gauss(), x = 0.8f * base + noise * gauss(), z = 0.35f * base + 0.6f * noise * gauss();
      if (f == F_BEARING_OUTER && sv > 0) {  // impacts at BPFO, each ringing a decaying resonance
        if (t >= nextImpact) {
          ringK = 0;
          ringAmp = (0.9f * sv * sv + 0.15f * sv) * (0.7f + 0.6f * uniform01());
          nextImpact = t + (1 / BPFO) * (1 + 0.01 * gauss());
        }
        if (ringK < RING_LEN) {
          const double tt = (double)ringK++ / ODR_HZ;
          const float v = ringAmp * exp(-DECAY * tt) * sin(2 * PI * RESONANCE * tt);
          y += v; x += 0.6f * v; z += 0.25f * v;
        }
      } else {
        nextImpact = t;
      }
      Sample s{counts(x), counts(y), counts(z)};
      if (xQueueSend(samples, &s, 0) != pdTRUE) sampleOverruns++;
    }
  }
#else
  for (;;) {
    if (!chipOk) { vTaskDelay(pdMS_TO_TICKS(100)); continue; }  // nothing to read (a missing chip would give junk)
    // the watermark interrupt fires every 5 ms; the timeout also catches a missed edge
    xSemaphoreTake(fifoReady, pdMS_TO_TICKS(20));
    adxl::drain();
  }
#endif
}

// ---------------- DS3231 (optional) ----------------
static uint8_t bcd(uint8_t v) { return (v >> 4) * 10 + (v & 15); }
static uint8_t toBcd(int v) { return ((v / 10) << 4) | (v % 10); }

static bool rtcRead(uint32_t& t) {  // false = no chip, or its oscillator stopped (battery was empty): time is junk
  uint8_t b[16];
  Wire.beginTransmission(RTC_ADDR);
  Wire.write(0);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(RTC_ADDR, (uint8_t)16) != 16) return false;
  for (auto& v : b) v = Wire.read();
  if (b[15] & 0x80) return false;  // OSF flag
  t = spandan::unixFromCivil(2000 + bcd(b[6]), bcd(b[5] & 0x1F), bcd(b[4]), bcd(b[2] & 0x3F), bcd(b[1]), bcd(b[0] & 0x7F));
  return true;  // 24 h mode assumed: the chip is only ever set by rtcWrite below
}

static void rtcWrite(uint32_t t) {
  int y, mo, d, h, mi, s;
  spandan::civilFromUnix(t, y, mo, d, h, mi, s);
  Wire.beginTransmission(RTC_ADDR);
  Wire.write(0);
  const uint8_t b[7] = {toBcd(s), toBcd(mi), toBcd(h), 1, toBcd(d), toBcd(mo), toBcd(y - 2000)};
  Wire.write(b, 7);
  Wire.endTransmission();
  Wire.beginTransmission(RTC_ADDR);  // clear the oscillator-stopped flag
  Wire.write(0x0F);
  Wire.write((uint8_t)0);
  Wire.endTransmission();
}

// ---------------- run log storage ----------------
static void logFlags(spandan::Record& r, bool running, bool boot) {
  r.flags = (running ? spandan::kFlagRunning : 0) | (boot ? spandan::kFlagBoot : 0) | (timeFromRtc ? spandan::kFlagRtc : 0);
}

// Writes record number nextSeq at its ring slot, then saves the next number. Called from loop()/setup() only.
static void logAppend(uint32_t uptime, uint16_t rms, uint16_t peak, bool running, bool boot) {
  spandan::Record r;
  r.seq = nextSeq;
  r.boot = bootNo;
  r.uptime_s = uptime;
  r.epoch = bootEpoch ? bootEpoch + uptime : 0;
  r.rms_mg = rms;
  r.peak_mg = peak;
  logFlags(r, running, boot);
  uint8_t b[spandan::kRecSize];
  spandan::encodeRecord(r, b);
  File f = LittleFS.open(LOG_FILE, "r+");
  if (!f || !f.seek(spandan::ringOffset(r.seq)) || f.write(b, sizeof b) != sizeof b) {
    Serial.println("run log write failed");  // seq is not advanced: the next record reuses the slot
    if (f) f.close();
    return;
  }
  f.close();
  nextSeq++;
  prefs.putUInt("seq", nextSeq);  // once a minute
  Serial.printf("log #%lu boot %u up %lus rms %u mg peak %u mg%s\n", (unsigned long)r.seq, r.boot, (unsigned long)uptime,
                rms, peak, running ? " RUNNING" : "");
}

// ---------------- BLE ----------------
static bool notifyOn(NimBLECharacteristic* chr, const uint8_t* data, size_t len) {
  // The stack may be out of buffers for a moment: retry briefly, then count the chunk as lost (the phone drops
  // the window on the gap). Waiting longer would let the sample queue overflow instead.
  for (int tries = 0; tries < 40 && connected; tries++) {
    if (chr->notify(data, len, connHandle)) return true;
    vTaskDelay(pdMS_TO_TICKS(2));
  }
  droppedChunks++;
  return false;
}
static bool notifyChunk(const uint8_t* data, size_t len, void*) { return notifyOn(dataChr, data, len); }

static void publishStatus() {
  char json[512];
  if (acc.claimed && !acc.unlocked) {  // locked: only what the phone needs to unlock the box
    char nonce[spandan::kNonceLen * 2 + 1];
    spandan::toHex(acc.nonce, spandan::kNonceLen, nonce);
    snprintf(json, sizeof json, "{\"fw\":\"%s\",\"auth\":1,\"claimed\":true,\"locked\":true,\"nonce\":\"%s\",\"err\":\"%s\"}",
             FW_VERSION, nonce, lastErr);
  } else {
    char temp[12] = "null";
    if (!isnan(tempC)) snprintf(temp, sizeof temp, "%.1f", (double)tempC);
    snprintf(json, sizeof json,
             "{\"fw\":\"%s\",\"uptime\":%lu,\"odr\":%lu,\"period\":%lu,\"last_window_id\":%lu,\"dropped_chunks\":%lu,"
             "\"dropped_windows\":%lu,\"started\":%s,\"sensor\":\"%s\",\"fault\":\"%s\","
             "\"boot\":%u,\"boot_epoch\":%lu,\"log_next\":%lu,\"log_oldest\":%lu,\"run_rms\":%u,\"rtc\":%s,\"temp_c\":%s,"
             "\"auth\":1,\"ota\":1,\"claimed\":%s,\"locked\":false,\"err\":\"%s\"}",
             FW_VERSION, (unsigned long)uptimeS(), (unsigned long)ODR_HZ, (unsigned long)periodS,
             (unsigned long)windowId, (unsigned long)droppedChunks, (unsigned long)droppedWindows,
             started ? "true" : "false",
#ifdef SPANDAN_FAKE_SENSOR
             "simulated", FAULT_NAMES[fakeFault]
#else
             "adxl345", chipOk ? "none" : "adxl_missing"
#endif
             ,
             (unsigned)bootNo, (unsigned long)bootEpoch, (unsigned long)nextSeq, (unsigned long)spandan::oldestSeq(nextSeq),
             (unsigned)runRms, rtcPresent ? "true" : "false", temp, acc.claimed ? "true" : "false", lastErr);
  }
  statusChr->setValue((const uint8_t*)json, strlen(json));
  if (connected) statusChr->notify(connHandle);
}

class ServerCb : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* s, NimBLEConnInfo& info) override {
    if (connected) { s->disconnect(info.getConnHandle()); return; }  // one phone at a time: it must not reset the lock
    connHandle = info.getConnHandle();
    uint8_t nonce[spandan::kNonceLen];
    esp_fill_random(nonce, sizeof nonce);
    acc.connect(nonce);  // a claimed box is locked again, with a new nonce
    lastErr = "";
    connected = true;
    s->updateConnParams(info.getConnHandle(), 6, 12, 0, 400);  // 7.5–15 ms interval: enough for ~20 KB/s
    publishStatus();
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo& info, int) override {
    if (info.getConnHandle() != connHandle) return;  // the extra connection we refused
    connected = false;
    started = false;  // the phone sends START again after it reconnects
    acc.unlocked = false;
    peerMtu = 23;
  }
  void onMTUChange(uint16_t mtu, NimBLEConnInfo&) override { peerMtu = mtu; }
};

class ControlCb : public NimBLECharacteristicCallbacks {
  // Commands (ASCII): START, STOP, NOW, SET_PERIOD <s>, SET_ODR <hz>, IDENTIFY, FAULT <name> <0..1> (test board),
  // TIME <unix_s>, LOG <from_seq>, SET_RUN_RMS <mg> (run log; the flash work is done by loop(), not here),
  // STATE <learning|ok|alert|hot> [health] (what the box's LEDs, buzzer and OLED show; panel.h)
  // Lock/ownership: HELLO (new nonce), AUTH <hex>, CLAIM <32 hex>, UNCLAIM. OTA: OTA_BEGIN <size> <sha256>, OTA_END, OTA_ABORT.
  // A claimed box that is not unlocked refuses everything but HELLO and AUTH.
  void onWrite(NimBLECharacteristic* c, NimBLEConnInfo& info) override {
    std::string cmd = c->getValue();
    lastErr = "";
    if (!acc.allows(cmd.c_str())) { lastErr = "locked"; publishStatus(); return; }
    if (cmd == "HELLO") esp_fill_random(acc.nonce, sizeof acc.nonce);
    else if (cmd.rfind("AUTH ", 0) == 0) {
      switch (acc.auth(hmacSha256, cmd.c_str() + 5)) {
        case spandan::AuthResult::Hangup:
          NimBLEDevice::getServer()->disconnect(info.getConnHandle());
          return;
        case spandan::AuthResult::Bad:
          lastErr = "auth";
          esp_fill_random(acc.nonce, sizeof acc.nonce);  // each try gets its own nonce
          break;
        default: break;
      }
    } else if (cmd.rfind("CLAIM ", 0) == 0) {
      if (acc.claim(cmd.c_str() + 6)) keySave = true; else lastErr = "claim";
    } else if (cmd == "UNCLAIM") { acc.unclaim(); keyClear = true; }
    else if (cmd.rfind("OTA_BEGIN ", 0) == 0) {
      const esp_partition_t* slot = esp_ota_get_next_update_partition(nullptr);
      // only a claimed, unlocked box takes new firmware
      if (!acc.claimed || otaMode != OTA_IDLE || otaBeginReq || !slot || !spandan::parseOtaBegin(cmd.c_str(), slot->size, otaWanted)) lastErr = "ota";
      else otaBeginReq = true;
    } else if (cmd == "OTA_END") {
      if (otaMode == OTA_RECEIVING) otaEndReq = true; else lastErr = "ota";
    } else if (cmd == "OTA_ABORT") otaAbortReq = true;
    else if (cmd == "START") { started = true; sendNow = true; }
    else if (cmd == "STOP") started = false;
    else if (cmd == "NOW") sendNow = true;
    else if (cmd.rfind("SET_PERIOD ", 0) == 0) {
      long s = atol(cmd.c_str() + 11);
      if (s >= 15 && s <= 3600) periodS = s;  // a 10 s window needs at least 15 s between starts
    } else if (cmd.rfind("FAULT ", 0) == 0) {
#ifdef SPANDAN_FAKE_SENSOR  // test board only: a real motor makes its own faults
      char name[24] = {0};
      float sev = 0.7f;
      sscanf(cmd.c_str() + 6, "%23s %f", name, &sev);
      for (uint8_t i = 0; i < 4; i++)
        if (!strcmp(name, FAULT_NAMES[i])) { fakeSeverity = i ? constrain(sev, 0.0f, 1.0f) : 0; fakeFault = i; }
#endif
    } else if (cmd.rfind("TIME ", 0) == 0) {
      const unsigned long long t = strtoull(cmd.c_str() + 5, nullptr, 10);
      if (t > 1577836800ULL && t < 4102444800ULL && t > uptimeS()) {  // 2020..2100
        bootEpoch = (uint32_t)t - uptimeS();
        timeFromRtc = false;
        timeDirty = true;
      }
    } else if (cmd.rfind("LOG ", 0) == 0) {
      const long long from = atoll(cmd.c_str() + 4);
      logFrom = from < 0 ? 0 : (uint32_t)from;
      logReq = true;
    } else if (cmd.rfind("SET_RUN_RMS ", 0) == 0) {
      const long v = atol(cmd.c_str() + 12);
      if (v >= 5 && v <= 2000) { runRms = v; runRmsDirty = true; }
    } else if (cmd.rfind("SET_ODR ", 0) == 0) {
      // only 3,200 Hz for now: the app's features and fault frequencies assume it
    } else if (cmd == "IDENTIFY") { identifyAt = millis(); identifyOn = true; beepReq = 2; }
    else if (cmd.rfind("STATE ", 0) == 0) {
      spandan::BoxState st;
      int h;
      if (spandan::parseState(cmd.c_str(), st, h)) { phoneState = st; phoneHealth = h; phoneStateAt = millis(); }
      return;  // no status notify for every STATE
    }
    publishStatus();
  }
};

class OtaCb : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* c, NimBLEConnInfo&) override {
    if (otaMode != OTA_RECEIVING || otaEndReq || !acc.claimed || !acc.unlocked) return;
    NimBLEAttValue v = c->getValue();
    if (v.size() == 0 || v.size() > OTA_CHUNK) return;
    OtaChunk ch;
    ch.len = (uint8_t)v.size();
    memcpy(ch.data, v.data(), ch.len);
    if (xQueueSend(otaQueue, &ch, 0) != pdTRUE) otaOverflow = true;  // the phone sent faster than it was told to
  }
};

static void startBle() {
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_BT);
  char name[16];
  snprintf(name, sizeof name, "SPANDAN-%02X%02X", mac[4], mac[5]);
  strncpy(bleName, name, sizeof bleName - 1);

  NimBLEDevice::init(name);
  NimBLEDevice::setMTU(247);
  NimBLEDevice::setPower(9);  // dBm: the phone may sit a few metres away from the motor
  NimBLEServer* server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCb());
  server->advertiseOnDisconnect(true);
  NimBLEService* svc = server->createService(SERVICE_UUID);
  dataChr = svc->createCharacteristic(DATA_UUID, NIMBLE_PROPERTY::NOTIFY);
  svc->createCharacteristic(CONTROL_UUID, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR)->setCallbacks(new ControlCb());
  statusChr = svc->createCharacteristic(STATUS_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  logChr = svc->createCharacteristic(LOG_UUID, NIMBLE_PROPERTY::NOTIFY);
  otaChr = svc->createCharacteristic(OTA_UUID, NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::NOTIFY);
  otaChr->setCallbacks(new OtaCb());
  svc->start();

  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->setName(name);
  adv->addServiceUUID(SERVICE_UUID);
  adv->enableScanResponse(true);
  adv->start();
  Serial.printf("Advertising as %s\n", name);
}

// ---------------- OTA (loop() only) ----------------
static void otaNote(const char* msg) {
  for (int tries = 0; tries < 40 && connected; tries++) {
    if (otaChr->notify((const uint8_t*)msg, strlen(msg), connHandle)) return;
    vTaskDelay(pdMS_TO_TICKS(2));
  }
}

// Stops an update at any point: the running firmware stays and the other slot is left unused.
static void otaAbort(const char* why) {
  Update.abort();
  mbedtls_md_free(&otaSha);
  otaMode = OTA_IDLE;
  otaEndReq = otaOverflow = false;
  char msg[32];
  snprintf(msg, sizeof msg, "ERR %s", why);
  Serial.printf("OTA aborted: %s\n", why);
  otaNote(msg);
}

static void otaService(uint32_t now) {
  if (otaAbortReq) { otaAbortReq = false; if (otaMode != OTA_IDLE) otaAbort("aborted"); }
  if (otaBeginReq) {
    otaBeginReq = false;
    started = false;
    if (!otaQueue) otaQueue = xQueueCreate(OTA_QUEUE, sizeof(OtaChunk));
    if (!otaQueue || !Update.begin(otaWanted.size)) {
      lastErr = "ota";
      Serial.printf("OTA: no room for %lu bytes\n", (unsigned long)otaWanted.size);
      otaNote("ERR begin");
      return;
    }
    xQueueReset(otaQueue);
    mbedtls_md_init(&otaSha);
    mbedtls_md_setup(&otaSha, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 0);
    mbedtls_md_starts(&otaSha);
    otaCount.begin(otaWanted.size);
    otaOverflow = otaEndReq = false;
    otaRxAt = now;
    otaMode = OTA_RECEIVING;
    char msg[24];
    snprintf(msg, sizeof msg, "READY %u", (unsigned)(peerMtu > 23 ? (peerMtu - 3 < OTA_CHUNK ? peerMtu - 3 : OTA_CHUNK) : 20));
    Serial.printf("OTA: receiving %lu bytes\n", (unsigned long)otaWanted.size);
    otaNote(msg);
    return;
  }
  if (otaMode == OTA_IDLE) return;
  if (!connected) { otaAbort("disconnect"); return; }
  if (otaOverflow) { otaAbort("overflow"); return; }
  OtaChunk ch;
  while (xQueueReceive(otaQueue, &ch, 0) == pdTRUE) {
    if (!otaCount.add(ch.len)) { otaAbort("too_long"); return; }
    if (Update.write(ch.data, ch.len) != ch.len) { otaAbort("write"); return; }
    mbedtls_md_update(&otaSha, ch.data, ch.len);
    otaRxAt = now;
    if (otaCount.ackDue(OTA_ACK_BYTES)) {
      char msg[24];
      snprintf(msg, sizeof msg, "PROG %lu", (unsigned long)otaCount.got);
      otaNote(msg);
      otaCount.markAcked();
    }
  }
  if (otaEndReq) {  // every queued chunk is written (the queue is empty): check the count and the SHA-256
    otaEndReq = false;
    uint8_t digest[32];
    mbedtls_md_finish(&otaSha, digest);
    if (!otaCount.complete()) { otaAbort("size"); return; }
    if (!spandan::ctEqual(digest, otaWanted.sha, 32)) { otaAbort("hash"); return; }
    mbedtls_md_free(&otaSha);
    if (!Update.end(true)) { otaMode = OTA_IDLE; Serial.printf("OTA end failed: %s\n", Update.errorString()); otaNote("ERR end"); return; }
    otaNote("DONE");
    Serial.println("OTA done; restarting");
    delay(500);  // let the phone get DONE
    ESP.restart();
  }
  if (now - otaRxAt > OTA_IDLE_MS) otaAbort("timeout");
}

// ADXL345: probe it; retried every CHIP_RETRY_MS by loop() until it answers (0xE5). Tells the phone either way.
#ifndef SPANDAN_FAKE_SENSOR
static void probeChip(uint32_t now) {
  static uint32_t lastTry = 0;
  static bool told = false, irq = false;
  if (chipOk || (lastTry && now - lastTry < CHIP_RETRY_MS)) return;
  lastTry = now ? now : 1;
  if (adxl::begin()) {
    if (!irq) { pinMode(PIN_INT1, INPUT); attachInterrupt(PIN_INT1, onFifoWatermark, RISING); irq = true; }
    chipOk = true;
    Serial.println("ADXL345 found");
    publishStatus();
  } else if (!told) {
    told = true;
    Serial.println("FAULT adxl_missing: ADXL345 not found (check CS/SCK/MISO/MOSI wiring); trying again every 5 s");
    publishStatus();
  }
}
#endif

// ---------------- one window ----------------
static spandan::Framer framer(notifyChunk, nullptr);

static void takeWindow() {
  const uint32_t id = ++windowId;
  xQueueReset(samples);
  framer.begin(id, spandan::Framer::samplesFor(peerMtu));
  spandan::Stats vib;
  sampleOverruns = 0;
  sampling = true;
  uint32_t got = 0, lastData = millis();
  while (got < WINDOW_SAMPLES && connected && started) {
    Sample s;
    if (xQueueReceive(samples, &s, pdMS_TO_TICKS(100)) == pdTRUE) {
      framer.add(s.x, s.y, s.z);
      vib.add(s.y);
      got++;
      lastData = millis();
    } else if (millis() - lastData > 5000) {
      Serial.println("Accelerometer stopped sending; restarting");
      ESP.restart();  // watchdog for a hung sensor or SPI bus
    }
  }
  sampling = false;
  if (got < WINDOW_SAMPLES || sampleOverruns) {
    // Incomplete (phone left, STOP, or the queue overflowed): send no end chunk; the phone drops it.
    droppedWindows++;
    Serial.printf("Window %lu dropped (%lu samples, %lu overruns)\n", (unsigned long)id, (unsigned long)got,
                  (unsigned long)sampleOverruns);
    return;
  }
  lastRmsMg = vib.rmsMg();
  uint32_t lost = framer.finish();
  Serial.printf("Window %lu sent: %lu samples, %lu chunks lost\n", (unsigned long)id, (unsigned long)got, (unsigned long)lost);
}

// ---------------- run log: snapshot and transfer ----------------
// 2 s of the radial Y axis, taken by loop() so it can never overlap takeWindow(). Works with the fake signal too.
static void takeSnapshot() {
  spandan::Stats st;
  xQueueReset(samples);
  sampling = true;
  uint32_t got = 0, lastData = millis();
  const uint32_t at = uptimeS();
  while (got < SNAP_SAMPLES) {
    Sample s;
    if (xQueueReceive(samples, &s, pdMS_TO_TICKS(100)) == pdTRUE) {
      st.add(s.y);
      got++;
      lastData = millis();
    } else if (millis() - lastData > 5000) {
      Serial.println("Accelerometer stopped sending; restarting");
      ESP.restart();
    }
  }
  sampling = false;
  const uint16_t rms = st.rmsMg();
  lastRmsMg = rms;
  logAppend(at, rms, st.peakMg(), rms >= runRms, false);
}

// Sends every stored record with seq >= from: record chunks, then the end chunk. A chunk that cannot be sent
// stops the transfer with no end chunk (the phone asks again from its last saved seq). Never deletes anything.
static void sendLog(uint32_t from) {
  const uint32_t next = nextSeq, oldest = spandan::oldestSeq(next);
  uint8_t buf[2 + spandan::kMaxRecsPerChunk * spandan::kRecSize];
  uint8_t recs[spandan::kMaxRecsPerChunk * spandan::kRecSize];
  const size_t per = spandan::recordsPerChunk(peerMtu);
  File f = LittleFS.open(LOG_FILE, "r");
  for (uint32_t s = from < oldest ? oldest : from; s < next && f && connected;) {
    // up to `per` records, but not across the ring's wrap point (the file is contiguous only up to there)
    size_t n = next - s < per ? next - s : per;
    const size_t toWrap = spandan::kRunlogCap - s % spandan::kRunlogCap;
    if (n > toWrap) n = toWrap;
    if (!f.seek(spandan::ringOffset(s)) || f.read(recs, n * spandan::kRecSize) != n * spandan::kRecSize) {
      Serial.println("run log read failed");
      return;
    }
    if (!notifyOn(logChr, buf, spandan::encodeRecordChunk(buf, recs, n))) return;
    s += n;
  }
  if (f) f.close();
  if (!connected) return;
  notifyOn(logChr, buf, spandan::encodeEndChunk(buf, next, oldest));
}

// ---------------- panel: temperature, LEDs, buzzer, OLED ----------------
static void panelBegin() {
  for (int pin : {PIN_GREEN, PIN_YELLOW, PIN_RED, PIN_BUZZER}) { pinMode(pin, OUTPUT); digitalWrite(pin, LOW); }
  gpio_set_drive_capability((gpio_num_t)PIN_BUZZER, GPIO_DRIVE_CAP_3);  // full pin current: louder
  const esp_timer_create_args_t off = {.callback = [](void*) { digitalWrite(PIN_BUZZER, LOW); }, .name = "beep"};
  esp_timer_create(&off, &beepOff);
  temps.begin();
  tempPresent = temps.getDeviceCount() > 0;
  if (tempPresent) {
    temps.setResolution(11);
    temps.setWaitForConversion(false);
  }
  Wire.beginTransmission(OLED_ADDR);
  oledPresent = Wire.endTransmission() == 0 && oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  Serial.printf("Panel: temperature %s, OLED %s\n", tempPresent ? "DS18B20" : "none", oledPresent ? "SSD1306" : "none");
}

// Motor temperature: start a conversion, read it on the next call (non-blocking).
static void readTemperature(uint32_t now) {
  static uint32_t requestedAt = 0, lastRead = 0;
  static bool pending = false;
#ifdef SPANDAN_FAKE_SENSOR
  if (!tempPresent) {  // test board: a motor at 38 °C that heats up with the injected fault
    if (now - lastRead >= TEMP_PERIOD_MS || lastRead == 0) {
      lastRead = now;
      const float heat = fakeFault == F_BEARING_OUTER ? 30.0f : 6.0f;
      tempC = 38.0f + heat * fakeSeverity + 0.3f * gauss();
    }
    return;
  }
#endif
  if (!tempPresent) return;
  if (!pending && (now - lastRead >= TEMP_PERIOD_MS || lastRead == 0)) {
    temps.requestTemperatures();
    requestedAt = now;
    pending = true;
  } else if (pending && now - requestedAt >= 450) {
    const float c = temps.getTempCByIndex(0);
    tempC = (c == DEVICE_DISCONNECTED_C || c < -40 || c > 150) ? NAN : c;  // unplugged probe: no value
    pending = false;
    lastRead = now;
  }
}

static void drawOled(spandan::BoxState st, uint32_t now) {
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.print(bleName);
  const bool away = spandan::phoneAway(phoneState, now - phoneStateAt);  // latched alert, phone not updating it
  oled.setCursor(away ? 68 : connected ? 74 : 116, 0);
  oled.print(away ? "phone away" : connected ? "Connected" : "--");
  oled.setCursor(0, 12);
  // linked to the phone but no state from it yet: say so, not "Waiting for phone"
  if (!chipOk) oled.print(spandan::kFaultText);
  else if (st == spandan::BoxState::Waiting && connected) oled.print("Connected to phone");
  else if (st == spandan::BoxState::Learning) oled.print("Learning normal");
  else oled.print(spandan::stateText(st));
  oled.setTextSize(3);
  oled.setCursor(0, 26);
  const int h = phoneHealth;
  if (!chipOk) oled.print("!");
  else if (st != spandan::BoxState::Waiting && h >= 0) oled.printf("%d%%", h);  // health, or % learned while learning
  else oled.print("--");
  oled.setTextSize(1);
  oled.setCursor(0, 56);
  char line[16];
  spandan::motorLine(line, sizeof line, tempC, lastRmsMg, runRms);
  oled.print(line);
  if (lastWindowMs) {
    oled.setCursor(80, 56);
    oled.printf("%lus ago", (unsigned long)((now - lastWindowMs) / 1000));
  }
  oled.display();
}

// LEDs, beeps and the OLED follow the phone's state (or "waiting" with no phone).
static void updatePanel(uint32_t now) {
  static spandan::BoxState shown = spandan::BoxState::Waiting;
  static uint8_t beepsLeft = 0;
  static uint32_t nextBeep = 0, lastDraw = 0;
  const spandan::BoxState st = spandan::effectiveState(phoneState, connected, spandan::ageSince(now, phoneStateAt));
  static uint32_t lastFaultBeep = 0;
  const spandan::Leds l = chipOk ? spandan::ledsFor(st) : spandan::faultLeds(now);
  digitalWrite(PIN_GREEN, l.green);
  digitalWrite(PIN_YELLOW, l.yellow);
  digitalWrite(PIN_RED, l.red);
  if (spandan::beepOnChange(shown, st)) beepsLeft = 3;
  shown = st;
  if (!chipOk && spandan::faultBeepDue(now, lastFaultBeep)) { beepsLeft = 1; lastFaultBeep = now ? now : 1; }
  if (beepReq) { beepsLeft = beepReq; beepReq = 0; }
  if (beepsLeft && now >= nextBeep) {
    digitalWrite(PIN_BUZZER, HIGH);  // a timer switches it off, even if a window is being taken
    esp_timer_start_once(beepOff, BEEP_US);
    beepsLeft--;
    nextBeep = now + 400;
  }
  if (oledPresent && now - lastDraw >= 1000) { lastDraw = now; drawOled(st, now); }
}

// ---------------- setup / loop ----------------
#ifdef CONFIG_APP_ROLLBACK_ENABLE
extern "C" bool verifyRollbackLater() { return true; }  // setup() marks the image valid once BLE is up
#endif

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);

  // run log first: boot counter, then the BOOT record, before the sensor or the radio can fail
#ifdef SPANDAN_PSA
  psa_crypto_init();
#endif
  prefs.begin("spandan", false);
  acc.claimed = prefs.getBytes("okey", acc.key, spandan::kKeyLen) == spandan::kKeyLen;
  pinMode(PIN_BOOT, INPUT_PULLUP);
  bootNo = prefs.getUShort("boot", 0) + 1;
  prefs.putUShort("boot", bootNo);
  nextSeq = prefs.getUInt("seq", 0);
  runRms = prefs.getUShort("rms_run", DEFAULT_RUN_RMS);
  if (!LittleFS.begin(false)) {  // first run, or a damaged filesystem: format it and start the numbering again
    LittleFS.begin(true);
    nextSeq = 0;
  }
  if (!LittleFS.exists(LOG_FILE)) {
    File f = LittleFS.open(LOG_FILE, "w");
    if (f) f.close();
    nextSeq = 0;
  }
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.beginTransmission(RTC_ADDR);
  rtcPresent = Wire.endTransmission() == 0;
  uint32_t rtcNow;
  if (rtcPresent && rtcRead(rtcNow) && rtcNow > 1577836800u) {
    bootEpoch = rtcNow - uptimeS();
    timeFromRtc = true;
  }
  logAppend(0, 0, 0, false, true);
  panelBegin();

  samples = xQueueCreate(4096, sizeof(Sample));
  fifoReady = xSemaphoreCreateBinary();
  xTaskCreatePinnedToCore(samplerTask, "sampler", 4096, nullptr, 5, nullptr, 1);
  startBle();  // before the chip probe: a missing ADXL345 must not hide the box from the app
  publishStatus();
  esp_ota_mark_app_valid_cancel_rollback();  // BLE is up: a new image is good (no-op unless rollback is enabled)
}

void loop() {
  static uint32_t lastWindow = 0, lastBeat = 0, nextSnapS = LOG_PERIOD_S;
  const uint32_t now = millis();

  // run log housekeeping (flash / I2C, so not in the BLE callbacks)
  if (timeDirty) {
    timeDirty = false;
    prefs.putUInt("bootep", bootEpoch);
    prefs.putUShort("bootep_b", bootNo);
    if (rtcPresent) rtcWrite(bootEpoch + uptimeS());
  }
  if (runRmsDirty) { runRmsDirty = false; prefs.putUShort("rms_run", runRms); }
  if (keySave) { keySave = false; prefs.putBytes("okey", acc.key, spandan::kKeyLen); }
  if (keyClear) { keyClear = false; prefs.remove("okey"); }
  static spandan::HoldReset bootHold;
  if (bootHold.update(digitalRead(PIN_BOOT) == LOW, now)) {  // physical access: forget the owner key
    acc.unclaim();
    prefs.remove("okey");
    beepReq = 3;
    Serial.println("Owner key cleared (BOOT held 10 s)");
    publishStatus();
  }
  otaService(now);
#ifndef SPANDAN_FAKE_SENSOR
  probeChip(now);
#endif
  if (logReq) { logReq = false; if (connected && bleOpen()) sendLog(logFrom); }
  if (uptimeS() >= nextSnapS && chipOk && otaMode == OTA_IDLE) {
    takeSnapshot();
    nextSnapS += LOG_PERIOD_S;
    if (nextSnapS <= uptimeS()) nextSnapS = uptimeS() + LOG_PERIOD_S;  // fell behind (long window / transfer)
    publishStatus();
  }

  // LED: solid while connected, slow blink while advertising, fast blink on IDENTIFY
  if (identifyOn && now - identifyAt >= 5000) identifyOn = false;
  if (identifyOn) digitalWrite(PIN_LED, (now / 100) & 1);
  else digitalWrite(PIN_LED, connected ? HIGH : ((now / 1000) & 1));

  readTemperature(now);
  updatePanel(now);

  if (now - lastBeat >= HEARTBEAT_MS) { lastBeat = now; publishStatus(); }

  if (connected && started && bleOpen() && chipOk && otaMode == OTA_IDLE && (sendNow || now - lastWindow >= periodS * 1000)) {
    sendNow = false;
    lastWindow = now;
    takeWindow();
    lastWindowMs = millis();
    publishStatus();  // carries the motor temperature for this reading
  }
  delay(10);
}
