// ADXL345 (or MPU6050) simple test, 4 wires (I2C): VCC->3V3, GND->GND, SDA, SCL (S3: GPIO 14/47; DevKit V1: D21/D22). CS, SDO, INT1, INT2 can stay
// unplugged (the GY-291 board pulls CS high = I2C mode). Prints X, Y, Z in g five times a second:
// flat on the table Z is about +1 g; tilt it and the 1 g moves to X or Y. If nothing answers it says why.
#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>

#if defined(CONFIG_IDF_TARGET_ESP32S3)
constexpr int PIN_LED = 2;  // the board's own IO2 LED (GPIO 1 is free for a sensor wire)
static int PIN_SDA = 14, PIN_SCL = 47;  // expected; if the wires are elsewhere the test finds them
// readable pins (not flash/PSRAM 26-37, not the serial port 43/44); 0, 4, 5, 38-40 have the board's own pull-ups
static const int ALL[] = {0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20, 21, 35, 36, 37, 38, 39, 40, 41, 42, 45, 46, 47, 48};
static bool boardOwn(int p) { return p == 0 || p == 4 || p == 5 || p == 38 || p == 39 || p == 40; }
static const int PAIRS[][2] = {{1, 42}, {42, 1}, {14, 47}, {47, 14}, {1, 47}, {14, 42}};
constexpr int SPI_CS = 21, SPI_MOSI = 14, SPI_SCK = 47, SPI_MISO = 41;  // the SPANDAN firmware's SPI pins
#else  // ESP32 DevKit V1: I2C on D21 (SDA) / D22 (SCL), the blue LED on D2
constexpr int PIN_LED = 2;
static int PIN_SDA = 21, PIN_SCL = 22;
// pins with an internal pull-down (34-39 have none; 1/3 = USB serial; 6-11 = flash; 0, 2, 12, 15 = boot straps)
static const int ALL[] = {4, 5, 13, 14, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33};
static bool boardOwn(int) { return false; }
static const int PAIRS[][2] = {{21, 22}, {22, 21}, {23, 18}, {18, 23}};
constexpr int SPI_CS = 5, SPI_MOSI = 23, SPI_SCK = 18, SPI_MISO = 19;   // the SPANDAN firmware's SPI pins
#endif
// IO2 LED: short blinks = how many sensor lines it sees (0-2); SOLID ON = sensor works; fast flicker = tilted
static uint8_t addr = 0;  // ADXL345: 0x53 (SDO low) / 0x1D (SDO high); MPU6050: 0x68 (AD0 low) / 0x69
static bool mpu = false;  // MPU6050 found instead of an ADXL345

static bool readRegs(uint8_t reg, uint8_t* out, uint8_t n) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(addr, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) out[i] = Wire.read();
  return true;
}

static void writeReg(uint8_t reg, uint8_t v) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write(v);
  Wire.endTransmission();
}

static bool find() {
  for (uint8_t a : {0x68, 0x69}) {  // MPU6050, for checking the wiring with another sensor
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      addr = a;
      uint8_t id = 0;
      // WHO_AM_I: 0x68 on a genuine MPU6050 (clones answer 0x70, 0x72, 0x98); 0x00/0xFF = line noise, not a chip
      if (!readRegs(0x75, &id, 1) || id == 0x00 || id == 0xFF) { addr = 0; continue; }
      Serial.printf("MPU6050 found at 0x%02X, WHO_AM_I 0x%02X: the wires, pins and I2C work\n", a, id);
      writeReg(0x6B, 0x00);  // wake up
      writeReg(0x1C, 0x00);  // +-2 g, 16384 counts per g
      mpu = true;
      return true;
    }
  }
  for (uint8_t a : {0x53, 0x1D}) {
    Wire.beginTransmission(a);
    if (Wire.endTransmission() == 0) {
      addr = a;
      uint8_t id = 0;
      readRegs(0x00, &id, 1);
      Serial.printf("ADXL345 found at 0x%02X, chip id 0x%02X %s\n", a, id, id == 0xE5 ? "(correct)" : "(want 0xE5)");
      writeReg(0x31, 0x0B);  // full resolution, +-16 g
      writeReg(0x2D, 0x08);  // measure
      return id == 0xE5;
    }
  }
  return false;
}

void setup() {
  Serial.begin(115200);
  delay(500);
  pinMode(PIN_LED, OUTPUT);
  Wire.begin(PIN_SDA, PIN_SCL, 100000);
}

// I2C mode needs CS held high; the board's own pull-up may be weak against the scan's pull-down, so drive it.
static void csHigh() { pinMode(SPI_CS, OUTPUT); digitalWrite(SPI_CS, HIGH); }

void loop() {
  if (!addr) { csHigh(); Wire.end(); Wire.begin(PIN_SDA, PIN_SCL, 50000); delay(5); }
  if (!addr && !find()) {
    addr = 0;
    digitalWrite(PIN_LED, LOW);
    pinMode(PIN_SDA, INPUT_PULLDOWN);
    pinMode(PIN_SCL, INPUT_PULLDOWN);
    delay(2);
    const bool sda = digitalRead(PIN_SDA), scl = digitalRead(PIN_SCL);
    Serial.printf("No sensor answering. SDA(GPIO %d) %s, SCL(GPIO %d) %s -> %s\n", PIN_SDA, sda ? "HIGH" : "low", PIN_SCL, scl ? "HIGH" : "low",
                  !sda && !scl ? "module has no power: check VCC->3V3 and GND->GND"
                  : !sda       ? "power OK, the SDA wire is not reaching its pin"
                  : !scl       ? "power OK, the SCL wire is not reaching its pin"
                               : "lines pulled up but no answer: check the solder joints");
    // Every other readable pin (not flash/PSRAM 26-37, not the serial port 43/44): a wire on the wrong pin of a
    // powered module shows up here as HIGH. 38-40 (SD slot) and 4/5 (camera I2C) have their own pull-ups.
    for (int p : ALL) pinMode(p, INPUT_PULLDOWN);
    delay(2);
    Serial.print("  pins reading HIGH:");
    int cand[8], nc = 0;
    for (int p : ALL) if (digitalRead(p)) {
      Serial.printf(" %d", p);
      if (!boardOwn(p) && nc < 8) cand[nc++] = p;  // not the board's own
    }
    Serial.println();
    // A powered module pulls its SDA and SCL up: try every pair of such pins, both ways round.
    for (int i = 0; i < nc && !addr; i++)
      for (int j = 0; j < nc && !addr; j++) {
        if (i == j) continue;
        Wire.end();
        Wire.begin(cand[i], cand[j], 100000);
        if (find()) { PIN_SDA = cand[i]; PIN_SCL = cand[j]; Serial.printf("  -> your SDA wire is on GPIO %d, SCL on GPIO %d\n", PIN_SDA, PIN_SCL); }
      }
    // Boards without their own pull-ups don't show up above: also try the wired pins directly, with the
    // S3's internal pull-ups (Wire turns them on).
    for (auto& pr : PAIRS) {
      if (addr) break;
      csHigh();
      Wire.end();
      Wire.begin(pr[0], pr[1], 50000);
      delay(5);
      if (find()) { PIN_SDA = pr[0]; PIN_SCL = pr[1]; Serial.printf("  -> found with SDA on GPIO %d, SCL on GPIO %d\n", PIN_SDA, PIN_SCL); }
    }
    if (addr) return;
    // Full SPANDAN wiring (SPI): read the chip id the way the real firmware does, slowly.
    {
      pinMode(SPI_CS, OUTPUT);
      digitalWrite(SPI_CS, HIGH);
      SPI.begin(SPI_SCK, SPI_MISO, SPI_MOSI, -1);
      SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE3));
      digitalWrite(SPI_CS, LOW);
      SPI.transfer(0x80);
      const uint8_t id = SPI.transfer(0);
      digitalWrite(SPI_CS, HIGH);
      SPI.endTransaction();
      SPI.end();
      Serial.printf("  SPI (CS %d, SDA/MOSI %d, SCL/SCK %d, SDO/MISO %d): chip id 0x%02X %s\n", SPI_CS, SPI_MOSI, SPI_SCK,
                    SPI_MISO, id, id == 0xE5 ? "-> ADXL345 WORKS over SPI (the real firmware's wiring)" : "(want 0xE5)");
      if (id == 0xE5) { digitalWrite(PIN_LED, HIGH); delay(1500); return; }
    }
    if (nc == 1) Serial.printf("  -> only one module line found, on GPIO %d: the other wire (SDA or SCL) is loose\n", cand[0]);
    // Live hint on the IO2 LED: one short blink per sensor line the S3 can see (0, 1 or 2).
    for (int k = 0; k < nc; k++) { digitalWrite(PIN_LED, HIGH); delay(120); digitalWrite(PIN_LED, LOW); delay(200); }
    Wire.end();
    Wire.begin(PIN_SDA, PIN_SCL, 100000);
    delay(500);
    return;
  }
  uint8_t b[6];
  if (!readRegs(mpu ? 0x3B : 0x32, b, 6)) { Serial.println("lost the sensor"); addr = 0; mpu = false; return; }
  float x, y, z;
  if (mpu) {  // big-endian, 16384 per g
    x = (int16_t)(b[0] << 8 | b[1]) / 16384.0f; y = (int16_t)(b[2] << 8 | b[3]) / 16384.0f; z = (int16_t)(b[4] << 8 | b[5]) / 16384.0f;
  } else {    // little-endian, 3.9 mg per count
    x = (int16_t)(b[0] | b[1] << 8) * 0.0039f; y = (int16_t)(b[2] | b[3] << 8) * 0.0039f; z = (int16_t)(b[4] | b[5] << 8) * 0.0039f;
  }
  const bool tilted = fabsf(x) > 0.5f || fabsf(y) > 0.5f;
  digitalWrite(PIN_LED, tilted ? (millis() / 100) & 1 : HIGH);  // found: solid on; tilted: fast flicker
  Serial.printf("X %+5.2f g   Y %+5.2f g   Z %+5.2f g%s\n", x, y, z, tilted ? "   TILTED (LED on)" : "");
  delay(200);
}
