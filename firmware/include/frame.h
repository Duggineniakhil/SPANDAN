// SPANDAN window framing over BLE (docs/03 §4). Plain C++ with no Arduino headers, so the same code runs on
// the ESP32 and in the host test (test/host/frame_test.cpp) that checks it against the web app's decoder.
//
// DATA notification, little-endian:
//   [seq u16][window_id u32][n u16][int16 x,y,z × n]      samples; seq restarts at 0 for each window
//   [seq u16][window_id u32][n=0 u16][count u32][crc u32]  end of window: samples sent, CRC-32 of all sample bytes
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace spandan {

constexpr size_t kHeader = 8;
constexpr size_t kMaxSamplesPerChunk = 39;  // 8 + 39*6 = 242 bytes: fits one notification at MTU 247
constexpr size_t kMaxChunk = kHeader + kMaxSamplesPerChunk * 6;

// Standard CRC-32 (zlib / IEEE 802.3), same as crc32() in frontend/src/lib/ble.ts.
class Crc32 {
 public:
  Crc32() {
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t c = i;
      for (int k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320u ^ (c >> 1) : c >> 1;
      table_[i] = c;
    }
  }
  void reset() { crc_ = 0xFFFFFFFFu; }
  void update(const uint8_t* p, size_t n) {
    for (size_t i = 0; i < n; i++) crc_ = table_[(crc_ ^ p[i]) & 0xFF] ^ (crc_ >> 8);
  }
  uint32_t value() const { return ~crc_; }

 private:
  uint32_t table_[256];
  uint32_t crc_ = 0xFFFFFFFFu;
};

inline void put16(uint8_t* p, uint16_t v) { p[0] = v & 0xFF; p[1] = v >> 8; }
inline void put32(uint8_t* p, uint32_t v) { for (int i = 0; i < 4; i++) p[i] = (v >> (8 * i)) & 0xFF; }

// Packs samples into chunks and hands each finished chunk to `send`. Returns false from send = chunk lost
// (the phone then sees a gap in seq and drops the whole window, as the spec requires).
class Framer {
 public:
  using Send = bool (*)(const uint8_t* data, size_t len, void* ctx);

  Framer(Send send, void* ctx) : send_(send), ctx_(ctx) {}

  // samplesPerChunk: as many as fit the negotiated MTU (see samplesFor()).
  void begin(uint32_t windowId, size_t samplesPerChunk) {
    id_ = windowId;
    per_ = samplesPerChunk < 1 ? 1 : (samplesPerChunk > kMaxSamplesPerChunk ? kMaxSamplesPerChunk : samplesPerChunk);
    seq_ = 0;
    n_ = 0;
    count_ = 0;
    lost_ = 0;
    crc_.reset();
  }

  void add(int16_t x, int16_t y, int16_t z) {
    uint8_t* s = buf_ + kHeader + n_ * 6;
    put16(s, (uint16_t)x);
    put16(s + 2, (uint16_t)y);
    put16(s + 4, (uint16_t)z);
    crc_.update(s, 6);
    count_++;
    if (++n_ == per_) flush();
  }

  // Sends any partial chunk, then the end chunk. Returns the number of chunks that could not be sent.
  uint32_t finish() {
    if (n_) flush();
    uint8_t end[kHeader + 8];
    header(end, 0);
    put32(end + kHeader, count_);
    put32(end + kHeader + 4, crc_.value());
    if (!send_(end, sizeof end, ctx_)) lost_++;
    seq_++;
    return lost_;
  }

  uint32_t count() const { return count_; }

  // Samples per chunk for a negotiated ATT MTU (notification payload = MTU - 3).
  static size_t samplesFor(uint16_t mtu) {
    if (mtu < 3 + kHeader + 6) return 1;
    size_t n = (mtu - 3 - kHeader) / 6;
    return n > kMaxSamplesPerChunk ? kMaxSamplesPerChunk : n;
  }

 private:
  void header(uint8_t* p, uint16_t n) {
    put16(p, seq_);
    put32(p + 2, id_);
    put16(p + 6, n);
  }
  void flush() {
    header(buf_, (uint16_t)n_);
    if (!send_(buf_, kHeader + n_ * 6, ctx_)) lost_++;
    seq_++;
    n_ = 0;
  }

  Send send_;
  void* ctx_;
  Crc32 crc_;
  uint8_t buf_[kMaxChunk];
  uint32_t id_ = 0, count_ = 0, lost_ = 0;
  uint16_t seq_ = 0;
  size_t per_ = kMaxSamplesPerChunk, n_ = 0;
};

}  // namespace spandan
