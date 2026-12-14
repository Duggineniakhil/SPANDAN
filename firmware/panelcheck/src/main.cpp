// Sensor box check, same pins as the SPANDAN firmware (firmware/README.md, "Sensor box panel").
// Reports what is wired to each panel pin, reads the ADXL345 id over SPI, keeps all three LEDs on (to fix
// wiring), beeps the buzzer every 4 s (3 at normal, 3 at full pin strength) and prints X/Y/Z twice a second.
#include <Arduino.h>
#include <driver/gpio.h>
#include <DallasTemperature.h>
#include <OneWire.h>

#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int PIN_TEMP = 38, PIN_GREEN = 39, PIN_YELLOW = 40, PIN_RED = 45, PIN_BUZZER = 48;
#else
constexpr int PIN_TEMP = 13, PIN_GREEN = 25, PIN_YELLOW = 26, PIN_RED = 27, PIN_BUZZER = 33;
#endif

OneWire oneWire(PIN_TEMP);
DallasTemperature temps(&oneWire);
static int probes = 0;

static void leds(bool g, bool y, bool r) {
  digitalWrite(PIN_GREEN, g);
  digitalWrite(PIN_YELLOW, y);
  digitalWrite(PIN_RED, r);
}

static void ledAndBuzzerTest() {
  const struct { int pin; const char* name; } list[] = {{PIN_GREEN, "GREEN"}, {PIN_YELLOW, "YELLOW"}, {PIN_RED, "RED"}};
  for (auto& l : list) {
    leds(false, false, false);
    digitalWrite(l.pin, HIGH);
    Serial.printf("LED: %s on (GPIO %d)\n", l.name, l.pin);
    delay(1500);
  }
  leds(true, true, true);
  Serial.println("LED: all three on");
  delay(1500);
  leds(false, false, false);

  Serial.printf("BUZZER A: 3 tone beeps at 2.7 kHz (GPIO %d)\n", PIN_BUZZER);
  for (int i = 0; i < 3; i++) {
    tone(PIN_BUZZER, 2700, 150);
    delay(400);
  }
  noTone(PIN_BUZZER);
  pinMode(PIN_BUZZER, OUTPUT);
  delay(800);
  Serial.println("BUZZER B: 1 steady beep, 0.5 s (active buzzer only)");
  digitalWrite(PIN_BUZZER, HIGH);
  delay(500);
  digitalWrite(PIN_BUZZER, LOW);
  Serial.println("TEST DONE");
}

// Looks for a 1-Wire device on every free pin, in case the data wire is on another pin.
static void scanPins() {
#if defined(CONFIG_IDF_TARGET_ESP32S3)
  static const int pins[] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 41, 42, 47};
#else
  static const int pins[] = {4, 5, 13, 14, 16, 17, 18, 19, 21, 22, 23, 32};
#endif
  bool any = false;
  for (int pin : pins) {
    OneWire bus(pin);
    uint8_t a[8];
    if (bus.reset() && bus.search(a)) {
      Serial.printf("SCAN: DS18B20 answers on GPIO %d\n", pin);
      any = true;
    }
  }
  if (!any) Serial.println("SCAN: no 1-Wire device on any free pin (power wires, or probe pins swapped)");
}

// What is wired to each panel pin: weak pull-up, then weak pull-down, read the pin each time.
// An LED (with resistor) or a buzzer to GND drags the pin LOW against the pull-up.
static void sensePins() {
  const struct { int pin; const char* name; } list[] = {
      {PIN_GREEN, "green LED"}, {PIN_YELLOW, "yellow LED"}, {PIN_RED, "red LED"}, {PIN_BUZZER, "buzzer"}, {PIN_TEMP, "probe data"}};
  for (auto& l : list) {
    pinMode(l.pin, INPUT_PULLUP);
    delay(20);
    const int up = digitalRead(l.pin);
    pinMode(l.pin, INPUT_PULLDOWN);
    delay(20);
    const int down = digitalRead(l.pin);
    const char* verdict = !up ? "something to GND is connected"
                          : down ? "pulled to 3V3 (resistor to 3V3, or the board's own pull-up)"
                                 : "NOTHING connected (or its GND side is not on GND)";
    Serial.printf("SENSE: GPIO %d (%s): pull-up reads %d, pull-down reads %d -> %s\n", l.pin, l.name, up, down, verdict);
    pinMode(l.pin, OUTPUT);
    digitalWrite(l.pin, LOW);
  }
}

static void findProbe() {
  pinMode(PIN_TEMP, INPUT);
  delay(5);
  const int idle = digitalRead(PIN_TEMP);  // the 4.7k pull-up holds an idle 1-Wire line high
  temps.begin();
  probes = temps.getDeviceCount();
  Serial.printf("TEMP: data line GPIO %d idles %s; %d DS18B20 found\n", PIN_TEMP, idle ? "HIGH" : "LOW", probes);
  if (probes == 0) {
    if (!idle) Serial.println("TEMP: line is LOW: data shorted to GND, or data/GND swapped");
    else Serial.println("TEMP: no answer: check the probe's 3V3 and GND wires, and that data is on the right pin");
    scanPins();
    return;
  }
  DeviceAddress a;
  if (temps.getAddress(a, 0)) {
    Serial.print("TEMP: probe address ");
    for (uint8_t b : a) Serial.printf("%02X", b);
    Serial.printf(", %s power\n", temps.isParasitePowerMode() ? "parasite (VCC not connected?)" : "normal");
  }
  temps.setResolution(11);
}

// ADXL345 over SPI, same pins as the SPANDAN firmware.
#include <SPI.h>
#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int ADXL_CS = 21, ADXL_MOSI = 14, ADXL_SCK = 47, ADXL_MISO = 41;
#else
constexpr int ADXL_CS = 5, ADXL_MOSI = 23, ADXL_SCK = 18, ADXL_MISO = 19;
#endif
static bool adxlOk = false;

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

static void adxlBegin() {
  pinMode(ADXL_CS, OUTPUT);
  digitalWrite(ADXL_CS, HIGH);
  SPI.begin(ADXL_SCK, ADXL_MISO, ADXL_MOSI, ADXL_CS);
  uint8_t id = 0;
  adxlRead(0x00, &id, 1);
  adxlOk = id == 0xE5;
  Serial.printf("ADXL345: device id 0x%02X -> %s\n", id,
                adxlOk ? "OK (0xE5)"
                : id == 0x00 ? "NO ANSWER: check VCC/GND, CS (21) and SDO->41"
                : id == 0xFF ? "NO ANSWER (line stuck high): check SDO->41 and GND"
                             : "WRONG ID: check SDA->14 and SCL->47");
  if (!adxlOk) return;
  adxlWrite(0x31, 0x0B);  // DATA_FORMAT: full resolution, +-16 g (256 counts per g)
  adxlWrite(0x2C, 0x0A);  // 100 Hz
  adxlWrite(0x2D, 0x08);  // POWER_CTL: measure
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("\n=== SPANDAN LED + ADXL345 check ===");
  for (int p : {PIN_GREEN, PIN_YELLOW, PIN_RED, PIN_BUZZER}) {
    pinMode(p, OUTPUT);
    digitalWrite(p, LOW);
  }
  sensePins();
  adxlBegin();
  Serial.println("LEDs: all three ON (GPIO 39, 40, 45)");
}

void loop() {
  static uint32_t lastLed = 0, lastAdxl = 0;
  static int led = 0;
  const int pins[] = {PIN_GREEN, PIN_YELLOW, PIN_RED};
  const char* names[] = {"GREEN", "YELLOW", "RED"};
  if (millis() - lastLed >= 1000) {  // all three steadily on while fixing the wiring
    lastLed = millis();
    leds(true, true, true);
    (void)pins; (void)names; (void)led;
  }
  static uint32_t lastBeep = 0;
  if (millis() - lastBeep >= 4000) {
    // Active buzzer: loudest on steady power (it makes its own tone); a PWM tone chops it and is quieter.
    // A: 3 short beeps at normal pin strength. B: 3 short beeps at the pin's maximum strength (~40 mA).
    pinMode(PIN_BUZZER, OUTPUT);
    for (int strong = 0; strong < 2; strong++) {
      gpio_set_drive_capability((gpio_num_t)PIN_BUZZER, strong ? GPIO_DRIVE_CAP_3 : GPIO_DRIVE_CAP_2);
      Serial.printf("BUZZER %s: 3 steady beeps, %s strength\n", strong ? "B" : "A", strong ? "MAX" : "normal");
      for (int i = 0; i < 3; i++) {
        digitalWrite(PIN_BUZZER, HIGH);
        delay(150);
        digitalWrite(PIN_BUZZER, LOW);
        delay(250);
      }
      delay(800);
    }
    lastBeep = millis();
  }
  if (millis() - lastAdxl >= 500) {
    lastAdxl = millis();
    if (!adxlOk) {
      static int tries = 0;
      if (++tries % 10 == 0) adxlBegin();
      return;
    }
    uint8_t b[6];
    adxlRead(0x32, b, 6);
    const float x = (int16_t)(b[1] << 8 | b[0]) / 256.0f, y = (int16_t)(b[3] << 8 | b[2]) / 256.0f,
                z = (int16_t)(b[5] << 8 | b[4]) / 256.0f;
    Serial.printf("ADXL345: x %+.2f g  y %+.2f g  z %+.2f g  total %.2f g\n", x, y, z, sqrtf(x * x + y * y + z * z));
  }
}
