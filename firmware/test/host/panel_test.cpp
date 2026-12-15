// Host test for panel.h (no ESP32 needed):
//   g++ -std=c++17 -I firmware/include firmware/test/host/panel_test.cpp -o panel_test && ./panel_test
#include <cstdio>

#include "panel.h"

using namespace spandan;

static int fails = 0;
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d: %s\n", __LINE__, #c); fails++; } } while (0)

int main() {
  BoxState s = BoxState::Waiting;
  int h = 0;

  // STATE commands
  CHECK(parseState("STATE ok 96", s, h) && s == BoxState::Ok && h == 96);
  CHECK(parseState("STATE learning", s, h) && s == BoxState::Learning && h == -1);
  CHECK(parseState("STATE alert 41", s, h) && s == BoxState::Alert && h == 41);
  CHECK(parseState("STATE off 88", s, h) && s == BoxState::Off && h == 88);  // motor switched off: last health
  CHECK(ledsFor(BoxState::Off).yellow && !ledsFor(BoxState::Off).red);
  CHECK(parseState("STATE hot 88", s, h) && s == BoxState::Hot && h == 88);
  CHECK(parseState("STATE ok 140", s, h) && s == BoxState::Ok && h == -1);  // out of range: no number shown
  CHECK(parseState("STATE ok x", s, h) && h == -1);
  CHECK(!parseState("STATE okay 50", s, h));
  CHECK(!parseState("STATE", s, h));
  CHECK(!parseState("START", s, h));

  // no phone, or nothing heard for 5 minutes: waiting
  CHECK(effectiveState(BoxState::Ok, true, 1000) == BoxState::Ok);
  CHECK(effectiveState(BoxState::Ok, false, 1000) == BoxState::Waiting);
  CHECK(effectiveState(BoxState::Learning, true, kStaleMs + 1) == BoxState::Waiting);
  // alert and hot stay latched when the phone leaves or goes quiet
  CHECK(effectiveState(BoxState::Alert, true, kStaleMs + 1) == BoxState::Alert);
  CHECK(effectiveState(BoxState::Alert, false, kStaleMs + 1) == BoxState::Alert);
  CHECK(effectiveState(BoxState::Hot, false, 1000) == BoxState::Hot);
  CHECK(phoneAway(BoxState::Alert, kStaleMs + 1));
  CHECK(!phoneAway(BoxState::Alert, 1000));
  CHECK(!phoneAway(BoxState::Ok, kStaleMs + 1));
  // STATE stamped just after loop() read the clock: "just now", not stale
  CHECK(ageSince(1000, 1005) == 0);
  CHECK(effectiveState(BoxState::Learning, true, ageSince(1000, 1005)) == BoxState::Learning);
  CHECK(ageSince(5000, 1000) == 4000);
  CHECK(ageSince(10, 0xFFFFFFF0u) == 26);  // millis() wrapped

  // OLED bottom line: temperature if a probe is fitted, else motor on/off and vibration
  char line[16];
  motorLine(line, sizeof line, 41.26f, 23, 15);
  CHECK(strcmp(line, "Motor 41.3C") == 0);
  motorLine(line, sizeof line, NAN, 23, 15);
  CHECK(strcmp(line, "ON 23mg") == 0);
  motorLine(line, sizeof line, NAN, 4, 15);
  CHECK(strcmp(line, "OFF 4mg") == 0);
  motorLine(line, sizeof line, NAN, -1, 15);
  CHECK(strcmp(line, "Motor --") == 0);

  // LEDs: exactly one on
  Leds l = ledsFor(BoxState::Ok);
  CHECK(l.green && !l.yellow && !l.red);
  l = ledsFor(BoxState::Learning);
  CHECK(!l.green && l.yellow && !l.red);
  l = ledsFor(BoxState::Waiting);
  CHECK(!l.green && l.yellow && !l.red);
  l = ledsFor(BoxState::Alert);
  CHECK(!l.green && !l.yellow && l.red);
  l = ledsFor(BoxState::Hot);
  CHECK(!l.green && !l.yellow && l.red);

  // beep once when a problem starts
  CHECK(beepOnChange(BoxState::Ok, BoxState::Alert));
  CHECK(beepOnChange(BoxState::Ok, BoxState::Hot));
  CHECK(beepOnChange(BoxState::Alert, BoxState::Hot));
  CHECK(!beepOnChange(BoxState::Alert, BoxState::Alert));
  CHECK(!beepOnChange(BoxState::Alert, BoxState::Ok));
  CHECK(!beepOnChange(BoxState::Waiting, BoxState::Learning));

  // chip missing: red blinks 500 ms on / 500 ms off, one beep a minute
  CHECK(!faultLeds(0).red && faultLeds(500).red && !faultLeds(1000).red && !faultLeds(0).green && !faultLeds(0).yellow);
  CHECK(faultBeepDue(5000, 0) && !faultBeepDue(5000 + 59999, 5000) && faultBeepDue(5000 + 60000, 5000));

  std::printf(fails ? "%d FAILED\n" : "panel: all checks passed\n", fails);
  return fails ? 1 : 0;
}
