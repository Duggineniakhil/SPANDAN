// SPANDAN sensor box, Wokwi simulation (ESP32-S3). Same pins as the real box (firmware/README.md).
// Wokwi has no ADXL345 and no Bluetooth, so: the MPU6050 stands in for the vibration sensor, and the
// box runs on its own: it learns normal for 10 readings, then shows health %, "CHECK MACHINE" when
// vibration moves away from normal, and "RUNNING HOT" at 15 C over normal or 80 C (3 readings in a row).
// Try it: click the MPU6050 and move the acceleration sliders; click the DS18B20 and raise its temperature.
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DallasTemperature.h>
#include <OneWire.h>
#include <Wire.h>

constexpr int PIN_TEMP = 38, PIN_GREEN = 39, PIN_YELLOW = 40, PIN_RED = 45, PIN_BUZZER = 48;
constexpr int PIN_SDA = 1, PIN_SCL = 3;
constexpr uint8_t MPU_ADDR = 0x68, OLED_ADDR = 0x3C;
constexpr int LEARN_READINGS = 10, IN_A_ROW = 3;
constexpr float ALERT_DEV_G = 0.3f, HOT_RISE_C = 15.0f, HOT_ABS_C = 80.0f;

enum State { ST_LEARNING, ST_OK, ST_ALERT, ST_HOT };
const char* const STATE_TEXT[] = {"Learning", "Running OK", "CHECK MACHINE", "RUNNING HOT"};

OneWire oneWire(PIN_TEMP);
DallasTemperature temps(&oneWire);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
bool mpuOk = false, oledOk = false;

State state = ST_LEARNING;
int learned = 0, badRow = 0, hotRow = 0, health = 100;
float sumMag = 0, sumTemp = 0, normalMag = 1, normalTemp = NAN;

static bool mpuBegin() {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x6B);  // PWR_MGMT_1: wake up
  Wire.write(0x00);
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x1C);  // ACCEL_CONFIG: +-8 g, 4096 counts per g
  Wire.write(0x10);
  return Wire.endTransmission() == 0;
}

// Size of the acceleration vector in g (1.0 at rest).
static float readMagnitude() {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(MPU_ADDR, (uint8_t)6) != 6) return NAN;
  float g[3];
  for (float& v : g) v = (int16_t)((Wire.read() << 8) | Wire.read()) / 4096.0f;
  return sqrtf(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]);
}

static void setLeds() {
  digitalWrite(PIN_GREEN, state == ST_OK);
  digitalWrite(PIN_YELLOW, state == ST_LEARNING);
  digitalWrite(PIN_RED, state == ST_ALERT || state == ST_HOT);
}

static void beep3() {
  for (int i = 0; i < 3; i++) {
    tone(PIN_BUZZER, 2700, 150);
    delay(300);
  }
}

static void draw(float mag, float tempC) {
  if (!oledOk) return;
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.print("SPANDAN  sensor box");
  oled.setCursor(0, 12);
  oled.print(STATE_TEXT[state]);
  oled.setTextSize(2);
  oled.setCursor(0, 26);
  if (state == ST_LEARNING) oled.printf("%d/%d", learned, LEARN_READINGS);
  else oled.printf("%d%%", health);
  oled.setTextSize(1);
  oled.setCursor(0, 46);
  if (isnan(tempC)) oled.print("Motor --.- C");
  else oled.printf("Motor %.1f C", tempC);
  oled.setCursor(0, 56);
  oled.printf("Vib %.2f g", mag);
  oled.display();
}

void setup() {
  Serial.begin(115200);
  for (int p : {PIN_GREEN, PIN_YELLOW, PIN_RED, PIN_BUZZER}) pinMode(p, OUTPUT);
  Wire.begin(PIN_SDA, PIN_SCL);
  mpuOk = mpuBegin();
  oledOk = oled.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR);
  temps.begin();
  Serial.printf("SPANDAN box: MPU6050 %s, OLED %s, DS18B20 x%d\n", mpuOk ? "ok" : "MISSING",
                oledOk ? "ok" : "MISSING", temps.getDeviceCount());
  setLeds();
  tone(PIN_BUZZER, 2700, 100);  // hello beep
}

void loop() {
  temps.requestTemperatures();
  const float t = temps.getTempCByIndex(0);
  const float tempC = (t == DEVICE_DISCONNECTED_C) ? NAN : t;
  const float mag = mpuOk ? readMagnitude() : NAN;
  const State before = state;

  if (state == ST_LEARNING) {
    if (!isnan(mag)) {
      sumMag += mag;
      if (!isnan(tempC)) sumTemp += tempC;
      learned++;
    }
    if (learned >= LEARN_READINGS) {
      normalMag = sumMag / learned;
      normalTemp = sumTemp / learned;
      state = ST_OK;
      Serial.printf("Learned normal: %.2f g, %.1f C\n", normalMag, normalTemp);
    }
  } else {
    const float dev = fabsf(mag - normalMag);
    // 100% at normal, 70% at the alert line, never below 10%.
    health = constrain((int)lroundf(100 - dev * 100), 10, 100);
    badRow = dev > ALERT_DEV_G ? badRow + 1 : 0;
    const bool hotNow = !isnan(tempC) && (tempC >= normalTemp + HOT_RISE_C || tempC >= HOT_ABS_C);
    hotRow = hotNow ? hotRow + 1 : 0;
    if (badRow >= IN_A_ROW) state = ST_ALERT;
    else if (hotRow >= IN_A_ROW) state = ST_HOT;
    else if (badRow == 0 && hotRow == 0) state = ST_OK;
  }

  setLeds();
  if (state != before && (state == ST_ALERT || state == ST_HOT)) beep3();
  draw(mag, tempC);
  Serial.printf("%-13s health %3d%%  vib %.2f g  motor %.1f C\n", STATE_TEXT[state], health, mag, tempC);
  delay(1000);
}
