// Host test for auth.h (no ESP32 needed):
//   g++ -std=c++17 -I firmware/include firmware/test/host/auth_test.cpp -o auth_test && ./auth_test
#include <cstdio>

#include "auth.h"

using namespace spandan;

static int fails = 0;
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d: %s\n", __LINE__, #c); fails++; } } while (0)

// Stand-in for mbedtls HMAC-SHA256: any function of (key, msg) will do to test the gate logic.
static void fakeHmac(const uint8_t* key, size_t kl, const uint8_t* msg, size_t ml, uint8_t out[kMacLen]) {
  for (size_t i = 0; i < kMacLen; i++) out[i] = key[i % kl] ^ msg[i % ml] ^ (uint8_t)(i * 7);
}
static void hexMac(const Access& a, char* out) {
  uint8_t m[kMacLen];
  fakeHmac(a.key, kKeyLen, a.nonce, kNonceLen, m);
  toHex(m, kMacLen, out);
}

int main() {
  const char* keyHex = "00112233445566778899aabbccddeeff";
  uint8_t nonce[kNonceLen];
  for (int i = 0; i < 16; i++) nonce[i] = (uint8_t)(i * 3 + 1);

  // hex helpers
  uint8_t b[4];
  CHECK(parseHex("00ff10Ab", b, 4) && b[0] == 0 && b[1] == 255 && b[2] == 16 && b[3] == 0xab);
  CHECK(!parseHex("00ff10", b, 4));      // too short
  CHECK(!parseHex("00ff10abcd", b, 4));  // too long
  CHECK(!parseHex("00ff10zz", b, 4));
  char h[9];
  toHex(b, 4, h);
  CHECK(!strcmp(h, "00ff10ab"));
  CHECK(ctEqual(b, b, 4));
  uint8_t c[4] = {0, 255, 16, 0xaa};
  CHECK(!ctEqual(b, c, 4));

  // unclaimed: everything allowed, AUTH has nothing to prove, CLAIM works once
  Access a;
  a.connect(nonce);
  CHECK(a.allows("START") && a.allows("OTA_BEGIN 1 x"));
  CHECK(a.auth(fakeHmac, "00") == AuthResult::Refused);
  CHECK(!a.claim("00112233445566778899aabbccddee"));   // short key
  CHECK(!a.claimed);
  CHECK(a.claim(keyHex) && a.claimed && a.unlocked);
  CHECK(!a.claim("ffffffffffffffffffffffffffffffff"));  // already claimed: refused, key unchanged
  uint8_t want[kKeyLen];
  parseHex(keyHex, want, kKeyLen);
  CHECK(ctEqual(a.key, want, kKeyLen));

  // claimed: a new connection is locked, only HELLO and AUTH get through
  a.connect(nonce);
  CHECK(a.claimed && !a.unlocked);
  CHECK(a.allows("HELLO") && a.allows("AUTH abcd"));
  CHECK(!a.allows("START") && !a.allows("LOG 0") && !a.allows("CLAIM 00") && !a.allows("OTA_BEGIN 1 x") && !a.allows("UNCLAIM"));
  CHECK(!a.allows("AUTH"));  // no argument is not AUTH

  // wrong answers count; right one unlocks; 5 wrong in a row hang up
  char mac[65];
  hexMac(a, mac);
  CHECK(a.auth(fakeHmac, "00") == AuthResult::Bad);
  CHECK(a.auth(fakeHmac, "zz") == AuthResult::Bad);
  CHECK(!a.unlocked && a.fails == 2);
  CHECK(a.auth(fakeHmac, mac) == AuthResult::Ok && a.unlocked && a.fails == 0);
  CHECK(a.allows("START") && a.allows("UNCLAIM"));
  a.connect(nonce);
  for (int i = 0; i < 4; i++) CHECK(a.auth(fakeHmac, mac + 1) == AuthResult::Bad);  // 63 hex chars
  CHECK(a.auth(fakeHmac, "11") == AuthResult::Hangup && !a.unlocked);

  // a different nonce gives a different answer: an old answer does not unlock
  uint8_t other[kNonceLen];
  memcpy(other, nonce, kNonceLen);
  other[0] ^= 1;
  a.connect(other);
  CHECK(a.auth(fakeHmac, mac) == AuthResult::Bad);

  // unclaim
  a.connect(nonce);
  a.auth(fakeHmac, mac);
  a.unclaim();
  CHECK(!a.claimed && a.allows("START"));

  // BOOT button: only a full 10 s hold fires, a release starts over
  HoldReset r;
  CHECK(!r.update(true, 1000));
  CHECK(!r.update(true, 10999));
  CHECK(r.update(true, 11000));
  CHECK(!r.update(true, 11500));
  CHECK(!r.update(false, 12000));
  CHECK(!r.update(true, 12100) && !r.update(true, 20000));
  CHECK(r.update(true, 22100));

  // OTA_BEGIN parsing
  OtaBegin o;
  const char* sha = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
  char cmd[128];
  snprintf(cmd, sizeof cmd, "OTA_BEGIN 900000 %s", sha);
  CHECK(parseOtaBegin(cmd, 1310720, o) && o.size == 900000 && o.sha[0] == 0 && o.sha[31] == 0x1f);
  snprintf(cmd, sizeof cmd, "OTA_BEGIN 2000000 %s", sha);
  CHECK(!parseOtaBegin(cmd, 1310720, o));  // bigger than the slot
  snprintf(cmd, sizeof cmd, "OTA_BEGIN 0 %s", sha);
  CHECK(!parseOtaBegin(cmd, 1310720, o));
  CHECK(!parseOtaBegin("OTA_BEGIN 1000 abcd", 1310720, o));
  CHECK(!parseOtaBegin("OTA_BEGIN 1000", 1310720, o));
  CHECK(!parseOtaBegin("OTA_BEGINX 1000 00", 1310720, o));

  // OTA byte count and progress notes
  OtaCount n;
  n.begin(10000);
  CHECK(!n.ackDue(4096) && !n.complete());
  CHECK(n.add(4096) && n.ackDue(4096));
  n.markAcked();
  CHECK(!n.ackDue(4096));
  CHECK(n.add(5000) && n.ackDue(4096));
  n.markAcked();
  CHECK(!n.add(1000));  // would pass the announced size
  CHECK(n.add(904) && n.complete() && n.ackDue(4096));  // the last bytes always get a note
  n.markAcked();
  CHECK(!n.ackDue(4096));

  if (fails == 0) std::printf("auth_test: all checks passed\n");
  return fails ? 1 : 0;
}
