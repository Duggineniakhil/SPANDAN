// Sensor box demo, no phone needed. Every 6 s the box moves to the next state the app can send
// (Learning -> Running OK -> CHECK MACHINE -> RUNNING HOT -> ...): the LEDs follow include/panel.h
// (yellow learning, green OK, red alert/hot), the buzzer beeps 3 times when an alert or "hot" starts,
// and the OLED shows the state, a demo health % and the live ADXL345 reading (and the motor temperature
// if a DS18B20 answers). Shake the sensor and watch "Vib" change.
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Arduino.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <SPI.h>
#include <Wire.h>
#include <driver/gpio.h>

#include "panel.h"

#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int PIN_TEMP = 38, PIN_GREEN = 39, PIN_YELLOW = 40, PIN_RED = 45, PIN_BUZZER = 48;
constexpr int PIN_SDA = 1, PIN_SCL = 3;
constexpr int ADXL_CS = 21, ADXL_MOSI = 14, ADXL_SCK = 47, ADXL_MISO = 41;
#else
constexpr int PIN_TEMP = 13, PIN_GREEN = 25, PIN_YELLOW = 26, PIN_RED = 27, PIN_BUZZER = 33;
constexpr int PIN_SDA = 21, PIN_SCL = 22;
constexpr int ADXL_CS = 5, ADXL_MOSI = 23, ADXL_SCK = 18, ADXL_MISO = 19;
#endif
constexpr uint32_t STATE_MS = 6000;

using spandan::BoxState;
static const BoxState ORDER[] = {BoxState::Learning, BoxState::Ok, BoxState::Alert, BoxState::Hot};
static const int DEMO_HEALTH[] = {-1, 96, 58, 94};  // what the app would send with each state

OneWire oneWire(PIN_TEMP);
DallasTemperature temps(&oneWire);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
static bool oledOk = false, adxlOk = false, tempOk = false;

static void adxlRead(uint8_t reg, uint8_t* out, uint8_t n) {
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE3));
  digitalWrite(ADXL_CS, LOW);
  SPI.transfer(reg | 0x80 | (n > 1 ? 0x40 : 0));
  for (uint8_t i = 0; i < n; i++) out[i] = SPI.transfer(0);
  digitalWrite(ADXL_CS, HIGH);
  SPI.endTransaction();
}

static void adxlWrite(uint8_t reg, uint8_t v) {
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE3));
  digitalWrite(ADXL_CS, LOW);
  SPI.transfer(reg & 0x3F);
  SPI.transfer(v);
  digitalWrite(ADXL_CS, HIGH);
  SPI.endTransaction();
}

// Total acceleration in g (about 1.00 when still); NAN with no sensor.
static float adxlTotal() {
  if (!adxlOk) return NAN;
  uint8_t b[6];
  adxlRead(0x32, b, 6);
  float sum = 0;
  for (int i = 0; i < 3; i++) {
    const float g = (int16_t)(b[2 * i + 1] << 8 | b[2 * i]) / 256.0f;
    sum += g * g;
  }
  return sqrtf(sum);
}

static void beep(int n) {
  for (int i = 0; i < n; i++) {
    digitalWrite(PIN_BUZZER, HIGH);
    delay(150);
    digitalWrite(PIN_BUZZER, LOW);
    delay(250);
  }
}

static void draw(BoxState st, int health, float vib, float tempC, uint32_t leftMs) {
  if (!oledOk) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.print("SPANDAN demo");
  oled.setCursor(104, 0);
  oled.printf("%2lus", (unsigned long)(leftMs / 1000 + 1));
  oled.setCursor(0, 12);
  oled.print(spandan::stateText(st));
  oled.setTextSize(2);
  oled.setCursor(0, 25);
  if (health < 0) oled.print("--");
  else oled.printf("%d%%", health);
  oled.setTextSize(1);
  oled.setCursor(0, 45);
  if (isnan(vib)) oled.print("Vib  no sensor");
  else oled.printf("Vib  %.2f g", vib);
  oled.setCursor(0, 56);
  if (isnan(tempC)) oled.print("Motor --.- C");
  else oled.printf("Motor %.1f C", tempC);
  oled.display();
}

void setup() {
  Serial.begin(115200);
  for (int p : {PIN_GREEN, PIN_YELLOW, PIN_RED, PIN_BUZZER}) {
    pinMode(p, OUTPUT);
    digitalWrite(p, LOW);
  }
  gpio_set_drive_capability((gpio_num_t)PIN_BUZZER, GPIO_DRIVE_CAP_3);

  Wire.begin(PIN_SDA, PIN_SCL);
  oledOk = oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);

  pinMode(ADXL_CS, OUTPUT);
  digitalWrite(ADXL_CS, HIGH);
  SPI.begin(ADXL_SCK, ADXL_MISO, ADXL_MOSI, ADXL_CS);
  uint8_t id = 0;
  adxlRead(0x00, &id, 1);
  adxlOk = id == 0xE5;
  if (adxlOk) {
    adxlWrite(0x31, 0x0B);  // full resolution, +-16 g
    adxlWrite(0x2C, 0x0A);  // 100 Hz
    adxlWrite(0x2D, 0x08);  // measure
  }

  temps.begin();
  tempOk = temps.getDeviceCount() > 0;
  temps.setWaitForConversion(false);
  if (tempOk) temps.requestTemperatures();

  delay(500);
  Serial.printf("\n=== SPANDAN box demo ===\nOLED %s, ADXL345 %s, DS18B20 %s\n", oledOk ? "ok" : "none",
                adxlOk ? "ok" : "none", tempOk ? "ok" : "none");
  beep(1);  // hello
}

void loop() {
  static int idx = -1;
  static uint32_t stateStart = 0, lastDraw = 0, lastTemp = 0;
  static float tempC = NAN;
  const uint32_t now = millis();

  if (idx < 0 || now - stateStart >= STATE_MS) {
    const BoxState prev = idx < 0 ? BoxState::Waiting : ORDER[idx];
    idx = (idx + 1) % 4;
    stateStart = now;
    const BoxState st = ORDER[idx];
    const spandan::Leds l = spandan::ledsFor(st);
    digitalWrite(PIN_GREEN, l.green);
    digitalWrite(PIN_YELLOW, l.yellow);
    digitalWrite(PIN_RED, l.red);
    Serial.printf("STATE %-17s LEDs %s%s%s\n", spandan::stateText(st), l.green ? "green " : "",
                  l.yellow ? "yellow " : "", l.red ? "red " : "");
    if (spandan::beepOnChange(prev, st)) {
      Serial.println("BUZZER: 3 beeps");
      beep(3);
    }
  }
  if (tempOk && now - lastTemp >= 1000) {
    lastTemp = now;
    const float t = temps.getTempCByIndex(0);
    tempC = t == DEVICE_DISCONNECTED_C ? NAN : t;
    temps.requestTemperatures();
  }
  if (now - lastDraw >= 250) {
    lastDraw = now;
    draw(ORDER[idx], DEMO_HEALTH[idx], adxlTotal(), tempC, STATE_MS - (now - stateStart));
  }
}
