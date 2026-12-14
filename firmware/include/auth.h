// SPANDAN sensor box: owner key, lock state and OTA bookkeeping (docs/03 §4). Plain C++ (no Arduino/ESP headers),
// so the host test (test/host/auth_test.cpp) checks the same rules the firmware runs. The HMAC itself is passed
// in as a function: mbedtls on the box, a fake in the test.
//
// A box with no owner key ("unclaimed") works as before and accepts CLAIM <32 hex> once. A claimed box starts every
// connection LOCKED: it refuses every command but HELLO and AUTH, and sends no readings or run log, until the phone
// answers AUTH <hex HMAC-SHA256(key, nonce)> to the fresh random nonce of this connection.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

namespace spandan {

constexpr size_t kKeyLen = 16, kNonceLen = 16, kMacLen = 32;
constexpr uint8_t kMaxAuthFails = 5;       // wrong AUTHs in one connection before the box hangs up
constexpr uint32_t kResetHoldMs = 10000;   // BOOT button held this long clears the owner key

inline int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

// Exactly 2*n hex digits (either case), nothing after them.
inline bool parseHex(const char* s, uint8_t* out, size_t n) {
  for (size_t i = 0; i < n; i++) {
    const int hi = hexVal(s[2 * i]);
    const int lo = hi < 0 ? -1 : hexVal(s[2 * i + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = (uint8_t)(hi << 4 | lo);
  }
  return s[2 * n] == 0;
}

inline void toHex(const uint8_t* in, size_t n, char* out) {  // out needs 2*n + 1 bytes
  static const char d[] = "0123456789abcdef";
  for (size_t i = 0; i < n; i++) { out[2 * i] = d[in[i] >> 4]; out[2 * i + 1] = d[in[i] & 15]; }
  out[2 * n] = 0;
}

// Compares without stopping at the first difference.
inline bool ctEqual(const uint8_t* a, const uint8_t* b, size_t n) {
  uint8_t diff = 0;
  for (size_t i = 0; i < n; i++) diff |= a[i] ^ b[i];
  return diff == 0;
}

using HmacFn = void (*)(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[kMacLen]);

enum class AuthResult : uint8_t { Ok, Bad, Hangup, Refused };

struct Access {
  bool claimed = false, unlocked = false;
  uint8_t fails = 0;
  uint8_t key[kKeyLen] = {0}, nonce[kNonceLen] = {0};

  // A new connection: locked again (if claimed), with a fresh random nonce.
  void connect(const uint8_t fresh[kNonceLen]) { unlocked = false; fails = 0; memcpy(nonce, fresh, kNonceLen); }
  // Does the box handle this command now? A locked box answers HELLO and AUTH only.
  bool allows(const char* cmd) const {
    if (!claimed || unlocked) return true;
    return !strcmp(cmd, "HELLO") || !strncmp(cmd, "AUTH ", 5);
  }
  // CLAIM <32 hex>: only an unclaimed box. The claiming connection counts as unlocked.
  bool claim(const char* hex) {
    uint8_t k[kKeyLen];
    if (claimed || !parseHex(hex, k, kKeyLen)) return false;
    memcpy(key, k, kKeyLen);
    claimed = unlocked = true;
    return true;
  }
  // AUTH <64 hex>. Refused on an unclaimed box (nothing to prove).
  AuthResult auth(HmacFn hmac, const char* hex) {
    uint8_t got[kMacLen], want[kMacLen];
    if (!claimed) return AuthResult::Refused;
    if (parseHex(hex, got, kMacLen)) {
      hmac(key, kKeyLen, nonce, kNonceLen, want);
      if (ctEqual(got, want, kMacLen)) { unlocked = true; fails = 0; return AuthResult::Ok; }
    }
    return ++fails >= kMaxAuthFails ? AuthResult::Hangup : AuthResult::Bad;
  }
  void unclaim() { claimed = unlocked = false; memset(key, 0, kKeyLen); }
};

// BOOT button: true once it has been held down for kResetHoldMs. Call every loop; `down` = pressed now.
struct HoldReset {
  uint32_t since = 0;
  bool was = false;
  bool update(bool down, uint32_t now) {
    if (!down) { was = false; return false; }
    if (!was) { was = true; since = now; return false; }
    if (now - since >= kResetHoldMs) { since = now; return true; }  // fires once per 10 s of holding
    return false;
  }
};

// ---- OTA over Bluetooth ----
// OTA_BEGIN <size> <sha256 hex>, then raw chunks, then OTA_END. The box checks the count and the SHA-256.
struct OtaBegin { uint32_t size; uint8_t sha[32]; };

inline bool parseOtaBegin(const char* cmd, uint32_t maxSize, OtaBegin& out) {
  if (strncmp(cmd, "OTA_BEGIN ", 10) != 0) return false;
  char* end = nullptr;
  const unsigned long long size = strtoull(cmd + 10, &end, 10);
  if (end == cmd + 10 || *end != ' ' || size == 0 || size > maxSize) return false;
  if (!parseHex(end + 1, out.sha, 32)) return false;
  out.size = (uint32_t)size;
  return true;
}

struct OtaCount {
  uint32_t size = 0, got = 0, acked = 0;
  void begin(uint32_t total) { size = total; got = acked = 0; }
  bool add(uint32_t n) { if (n > size - got) return false; got += n; return true; }  // false = more than announced
  bool complete() const { return size > 0 && got == size; }
  // A progress note every `step` bytes, and one at the very end.
  bool ackDue(uint32_t step) const { return got - acked >= step || (complete() && acked != got); }
  void markAcked() { acked = got; }
};

}  // namespace spandan
