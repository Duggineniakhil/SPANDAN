// Host test for frame.h (no ESP32 needed):
//   g++ -std=c++17 -I firmware/include firmware/test/host/frame_test.cpp -o frame_test && ./frame_test <fixture>
// Checks the framing rules, then writes one window as hex chunks to <fixture>; the web app's decoder
// (frontend/src/lib/esp32.test.ts) reads that file, so firmware and app are proven to agree byte for byte.
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "frame.h"

using spandan::Framer;

static std::vector<std::vector<uint8_t>> chunks;
static bool failNext = false;
static bool collect(const uint8_t* d, size_t n, void*) {
  if (failNext) { failNext = false; return false; }
  chunks.emplace_back(d, d + n);
  return true;
}
static int fails = 0;
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d: %s\n", __LINE__, #c); fails++; } } while (0)

static uint16_t u16(const std::vector<uint8_t>& c, size_t o) { return c[o] | c[o + 1] << 8; }
static uint32_t u32(const std::vector<uint8_t>& c, size_t o) { return c[o] | c[o + 1] << 8 | c[o + 2] << 16 | (uint32_t)c[o + 3] << 24; }

// The test window: x = i, y = a 48 Hz tone in counts, z = -i (all exact int16, easy to check from TypeScript).
constexpr double kPi = 3.14159265358979323846;
static int16_t ty(int i) { return (int16_t)std::lround(1000.0 * std::sin(2 * kPi * 48.0 * i / 3200.0)); }

int main(int argc, char** argv) {
  // CRC-32 standard check value
  spandan::Crc32 crc;
  crc.reset();
  crc.update((const uint8_t*)"123456789", 9);
  CHECK(crc.value() == 0xCBF43926u);

  // samples per chunk follow the MTU
  CHECK(Framer::samplesFor(247) == 39);
  CHECK(Framer::samplesFor(517) == 39);
  CHECK(Framer::samplesFor(23) == 2);

  // a 100-sample window at MTU 247: 3 chunks of 39/39/22, then the end chunk
  Framer f(collect, nullptr);
  chunks.clear();
  f.begin(7, Framer::samplesFor(247));
  for (int i = 0; i < 100; i++) f.add(i, ty(i), -i);
  CHECK(f.finish() == 0);
  CHECK(chunks.size() == 4);
  CHECK(u16(chunks[0], 6) == 39 && u16(chunks[2], 6) == 22 && chunks[0].size() == 8 + 39 * 6);
  for (size_t k = 0; k < chunks.size(); k++) { CHECK(u16(chunks[k], 0) == k); CHECK(u32(chunks[k], 2) == 7); }
  const auto& end = chunks.back();
  CHECK(end.size() == 16 && u16(end, 6) == 0 && u32(end, 8) == 100);
  // end-chunk CRC covers exactly the sample bytes, in order
  spandan::Crc32 c2;
  c2.reset();
  for (size_t k = 0; k + 1 < chunks.size(); k++) c2.update(chunks[k].data() + 8, chunks[k].size() - 8);
  CHECK(u32(end, 12) == c2.value());

  // a chunk the radio could not send is counted, and its seq number is skipped (the phone sees the gap)
  chunks.clear();
  f.begin(8, 10);
  failNext = false;
  for (int i = 0; i < 10; i++) f.add(1, 2, 3);   // chunk 0 sent
  failNext = true;
  for (int i = 0; i < 10; i++) f.add(1, 2, 3);   // chunk 1 lost
  CHECK(f.finish() == 1);
  CHECK(chunks.size() == 2 && u16(chunks[1], 0) == 2);

  // fixture for the app: window 42, 640 samples, small MTU (100) so there are many chunks
  if (argc > 1) {
    chunks.clear();
    f.begin(42, Framer::samplesFor(100));
    for (int i = 0; i < 640; i++) f.add(i, ty(i), -i);
    f.finish();
    FILE* out = std::fopen(argv[1], "w");
    if (!out) { std::printf("cannot write %s\n", argv[1]); return 1; }
    std::fprintf(out, "# ESP32 framing (firmware/include/frame.h): window 42, 640 samples, MTU 100. One chunk per line, hex.\n");
    for (const auto& c : chunks) {
      for (uint8_t b : c) std::fprintf(out, "%02x", b);
      std::fprintf(out, "\n");
    }
    std::fclose(out);
    std::printf("wrote %zu chunks to %s\n", chunks.size(), argv[1]);
  }

  std::printf(fails ? "%d FAILED\n" : "all frame tests passed\n", fails);
  return fails ? 1 : 0;
}
