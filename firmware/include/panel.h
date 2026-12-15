// SPANDAN sensor box panel: status LEDs, buzzer and OLED, driven by the state the phone sends (docs/03 §4).
// Plain C++ with no Arduino headers, so the host test (test/host/panel_test.cpp) checks the same rules.
//
// The phone works out health and alerts; after every reading it writes "STATE <state> [health]" to CONTROL:
//   STATE learning        learning the machine's normal vibration
//   STATE ok 96           monitoring, health 96 %
//   STATE alert 41        unusual vibration (3 readings in a row over the threshold)
//   STATE hot 88          motor running hot (temperature), vibration may be fine
// With no phone connected, or no STATE for kStaleMs, the box shows "waiting" (yellow); alert and hot stay latched.
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace spandan {

enum class BoxState : uint8_t { Waiting, Learning, Ok, Alert, Hot, Off };  // Off: the motor is switched off

constexpr uint32_t kStaleMs = 5u * 60u * 1000u;  // the phone sends STATE every reading (1/min while monitoring)

struct Leds { bool green, yellow, red; };

// Parses "STATE <name> [health]". health = -1 when absent or out of 0..100. Returns false for anything else.
inline bool parseState(const char* cmd, BoxState& state, int& health) {
  if (strncmp(cmd, "STATE ", 6) != 0) return false;
  const char* p = cmd + 6;
  struct { const char* name; BoxState s; } names[] = {
      {"learning", BoxState::Learning}, {"ok", BoxState::Ok}, {"alert", BoxState::Alert}, {"hot", BoxState::Hot},
      {"off", BoxState::Off}};
  for (auto& n : names) {
    const size_t len = strlen(n.name);
    if (strncmp(p, n.name, len) == 0 && (p[len] == 0 || p[len] == ' ')) {
      state = n.s;
      health = -1;
      if (p[len] == ' ') {
        char* end = nullptr;
        const long h = strtol(p + len + 1, &end, 10);
        if (end != p + len + 1 && h >= 0 && h <= 100) health = (int)h;
      }
      return true;
    }
  }
  return false;
}

// What the box shows, given the phone's last state and how old it is.
// An alert is latched: it stays (even with the phone gone) until the phone sends another STATE or the box reboots.
inline bool isLatched(BoxState s) { return s == BoxState::Alert || s == BoxState::Hot; }
// Bottom line of the OLED: the motor temperature when a DS18B20 is fitted, else whether the motor is running
// and how strongly it vibrates (RMS of the last reading, mg), so the owner sees the sensor feels the motor.
// rmsMg < 0: nothing measured yet.
inline void motorLine(char* out, size_t n, float tempC, int rmsMg, int runRmsMg) {
  if (!isnan(tempC)) snprintf(out, n, "Motor %.1fC", (double)tempC);
  else if (rmsMg < 0) snprintf(out, n, "Motor --");
  else snprintf(out, n, "%s %dmg", rmsMg >= runRmsMg ? "ON" : "OFF", rmsMg);
}

// How long ago `at` was. The Bluetooth task can stamp `at` after loop() read the clock into `now`: that is
// "just now" (0), not 49 days ago, which made the box flash "Waiting for phone" right after a STATE.
inline uint32_t ageSince(uint32_t now, uint32_t at) { return static_cast<int32_t>(now - at) < 0 ? 0 : now - at; }

inline BoxState effectiveState(BoxState fromPhone, bool connected, uint32_t ageMs) {
  if (isLatched(fromPhone)) return fromPhone;
  return (!connected || ageMs > kStaleMs) ? BoxState::Waiting : fromPhone;
}
// A latched alert that is no longer being refreshed: the OLED says "phone away".
inline bool phoneAway(BoxState fromPhone, uint32_t ageMs) { return isLatched(fromPhone) && ageMs > kStaleMs; }

// Green = running normally, yellow = learning or no phone, red = alert or running hot.
inline Leds ledsFor(BoxState s) {
  switch (s) {
    case BoxState::Ok: return {true, false, false};
    case BoxState::Alert:
    case BoxState::Hot: return {false, false, true};
    default: return {false, true, false};
  }
}

// Beep once when a problem starts (not on every reading while it lasts, not when it clears).
inline bool beepOnChange(BoxState prev, BoxState next) {
  const bool bad = next == BoxState::Alert || next == BoxState::Hot;
  return bad && next != prev;
}

// ADXL345 missing: the app is told (STATUS fault "adxl_missing"); the box blinks red, beeps once a minute and says so.
constexpr uint32_t kFaultBeepMs = 60000;
inline Leds faultLeds(uint32_t nowMs) { return {false, false, ((nowMs / 500) & 1) != 0}; }
inline bool faultBeepDue(uint32_t nowMs, uint32_t lastBeepMs) { return lastBeepMs == 0 || nowMs - lastBeepMs >= kFaultBeepMs; }
constexpr const char* kFaultText = "SENSOR CHIP MISSING";

inline const char* stateText(BoxState s) {
  switch (s) {
    case BoxState::Learning: return "Learning";
    case BoxState::Ok: return "Running OK";
    case BoxState::Alert: return "CHECK MACHINE";
    case BoxState::Hot: return "RUNNING HOT";
    case BoxState::Off: return "Motor off";
    default: return "Waiting for phone";
  }
}

}  // namespace spandan
