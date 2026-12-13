// SPANDAN run log (one 20-byte record a minute, kept in the sensor's flash). Plain C++ with no Arduino headers,
// so the same code runs on the ESP32 and in the host test (test/host/runlog_test.cpp).
//
// Record, little-endian, packed (20 bytes):
//   u32 seq | u16 boot | u32 uptime_s | u32 epoch (0 = unknown) | u16 rms_mg | u16 peak_mg | u8 flags | u8 0
// LOG notification:
//   [1][n u8][n x 20-byte records]            n <= (mtu - 3 - 2) / 20, at least 1
//   [2][0][next_seq u32][oldest_seq u32]       end of the transfer
#pragma once
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "frame.h"  // put16 / put32

namespace spandan {

constexpr size_t kRecSize = 20;
constexpr uint32_t kRunlogCap = 20160;  // 14 days; record seq lives at (seq % cap) * 20
constexpr size_t kMaxRecsPerChunk = 25; // (517 - 5) / 20: the biggest MTU BLE allows
constexpr uint8_t kFlagRunning = 1, kFlagBoot = 2, kFlagRtc = 4;
constexpr double kMgPerCount = 3.9;     // ADXL345 full resolution

struct Record {
  uint32_t seq = 0;
  uint16_t boot = 0;
  uint32_t uptime_s = 0, epoch = 0;
  uint16_t rms_mg = 0, peak_mg = 0;
  uint8_t flags = 0;
};

inline uint16_t get16(const uint8_t* p) { return p[0] | p[1] << 8; }
inline uint32_t get32(const uint8_t* p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }

inline void encodeRecord(const Record& r, uint8_t* o) {
  put32(o, r.seq);
  put16(o + 4, r.boot);
  put32(o + 6, r.uptime_s);
  put32(o + 10, r.epoch);
  put16(o + 14, r.rms_mg);
  put16(o + 16, r.peak_mg);
  o[18] = r.flags;
  o[19] = 0;
}
inline Record decodeRecord(const uint8_t* p) {
  Record r;
  r.seq = get32(p);
  r.boot = get16(p + 4);
  r.uptime_s = get32(p + 6);
  r.epoch = get32(p + 10);
  r.rms_mg = get16(p + 14);
  r.peak_mg = get16(p + 16);
  r.flags = p[18];
  return r;
}

inline size_t ringOffset(uint32_t seq) { return (size_t)(seq % kRunlogCap) * kRecSize; }
inline uint32_t oldestSeq(uint32_t next) { return next > kRunlogCap ? next - kRunlogCap : 0; }

inline size_t recordsPerChunk(uint16_t mtu) {
  if (mtu < 3 + 2 + kRecSize) return 1;
  size_t n = (mtu - 3 - 2) / kRecSize;
  return n > kMaxRecsPerChunk ? kMaxRecsPerChunk : n;
}
// recs = n records already encoded back to back. Returns the notification length.
inline size_t encodeRecordChunk(uint8_t* out, const uint8_t* recs, size_t n) {
  out[0] = 1;
  out[1] = (uint8_t)n;
  memcpy(out + 2, recs, n * kRecSize);
  return 2 + n * kRecSize;
}
inline size_t encodeEndChunk(uint8_t* out, uint32_t next, uint32_t oldest) {
  out[0] = 2;
  out[1] = 0;
  put32(out + 2, next);
  put32(out + 6, oldest);
  return 10;
}

// RMS (mean removed) and peak |y - mean| of the radial axis, from raw counts, without storing the samples.
class Stats {
 public:
  void add(int16_t y) {
    n_++;
    sum_ += y;
    sq_ += (int64_t)y * y;
    if (y < min_) min_ = y;
    if (y > max_) max_ = y;
  }
  uint16_t rmsMg() const {
    if (!n_) return 0;
    const double mean = (double)sum_ / n_, var = (double)sq_ / n_ - mean * mean;
    return clamp16(sqrt(var > 0 ? var : 0) * kMgPerCount);
  }
  uint16_t peakMg() const {
    if (!n_) return 0;
    const double mean = (double)sum_ / n_, a = max_ - mean, b = mean - min_;
    return clamp16((a > b ? a : b) * kMgPerCount);
  }

 private:
  static uint16_t clamp16(double v) { return v >= 65535 ? 65535 : (uint16_t)(v + 0.5); }
  uint32_t n_ = 0;
  int64_t sum_ = 0, sq_ = 0;
  int32_t min_ = 32767, max_ = -32768;
};

// UTC date/time <-> unix seconds (for the optional DS3231 clock). Hinnant's days-from-civil.
inline uint32_t unixFromCivil(int y, int mo, int d, int h, int mi, int s) {
  y -= mo <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400, yoe = y - era * 400;
  const int doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1, doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  const int64_t days = (int64_t)era * 146097 + doe - 719468;
  return (uint32_t)(days * 86400 + h * 3600 + mi * 60 + s);
}
inline void civilFromUnix(uint32_t t, int& y, int& mo, int& d, int& h, int& mi, int& s) {
  const int64_t z = (int64_t)(t / 86400) + 719468;
  const int64_t era = z / 146097;
  const int doe = (int)(z - era * 146097), yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  const int doy = doe - (365 * yoe + yoe / 4 - yoe / 100), mp = (5 * doy + 2) / 153;
  d = doy - (153 * mp + 2) / 5 + 1;
  mo = mp < 10 ? mp + 3 : mp - 9;
  y = (int)(yoe + era * 400) + (mo <= 2);
  h = (t % 86400) / 3600;
  mi = (t % 3600) / 60;
  s = t % 60;
}

}  // namespace spandan
