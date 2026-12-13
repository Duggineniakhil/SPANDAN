// Board check: blinks the external red LED (GPIO 1 → resistor → LED long leg; short leg → GND) and the on-board
// LED (GPIO 2, "IO2") together, once a second, and prints a counter on the serial monitor.
#include <Arduino.h>

constexpr int PIN_EXT_LED = 1;  // external LED on the breadboard
constexpr int PIN_BOARD_LED = 2;  // on-board IO2 LED: shows the code runs even if the external LED is wired wrong

void setup() {
  Serial.begin(115200);
  pinMode(PIN_EXT_LED, OUTPUT);
  pinMode(PIN_BOARD_LED, OUTPUT);
}

void loop() {
  static uint32_t n = 0;
  digitalWrite(PIN_EXT_LED, HIGH);
  digitalWrite(PIN_BOARD_LED, HIGH);
  delay(1000);
  digitalWrite(PIN_EXT_LED, LOW);
  digitalWrite(PIN_BOARD_LED, LOW);
  delay(1000);
  Serial.printf("SPANDAN board check: blink %lu (GPIO 1 + IO2)\n", (unsigned long)++n);
}
