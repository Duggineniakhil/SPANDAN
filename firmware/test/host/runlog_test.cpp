// Host test for runlog.h (no ESP32 needed):
//   g++ -std=c++17 -I firmware/include firmware/test/host/runlog_test.cpp -o runlog_test && ./runlog_test <fixture>
// Checks the record layout, ring math, LOG chunking and stats, then writes one LOG transfer as hex lines to
// <fixture>; the web app's decoder reads that file, so firmware and app agree byte for byte.
#include <cmath>
#include <cstdio>
#include <vector>

#include "runlog.h"

using namespace spandan;

static int fails = 0;
#define CHECK(c) do { if (!(c)) { std::printf("FAIL line %d: %s\n", __LINE__, #c); fails++; } } while (0)

int main(int argc, char** argv) {
  // record layout: every field at its byte offset, little-endian
  Record r;
  r.seq = 0x01020304; r.boot = 0x0506; r.uptime_s = 0x0708090A; r.epoch = 0x0B0C0D0E;
  r.rms_mg = 0x0F10; r.peak_mg = 0x1112; r.flags = 7;
  uint8_t b[kRecSize];
  encodeRecord(r, b);
  const uint8_t want[kRecSize] = {4, 3, 2, 1, 6, 5, 10, 9, 8, 7, 14, 13, 12, 11, 0x10, 0x0F, 0x12, 0x11, 7, 0};
  CHECK(memcmp(b, want, kRecSize) == 0);
  Record d = decodeRecord(b);
  CHECK(d.seq == r.seq && d.boot == r.boot && d.uptime_s == r.uptime_s && d.epoch == r.epoch);
  CHECK(d.rms_mg == r.rms_mg && d.peak_mg == r.peak_mg && d.flags == 7);

  // ring: seq s at (s % 20160) * 20; oldest only moves once the ring is full
  CHECK(ringOffset(0) == 0 && ringOffset(1) == 20 && ringOffset(20159) == 20159u * 20);
  CHECK(ringOffset(20160) == 0 && ringOffset(20161) == 20);
  CHECK(oldestSeq(0) == 0 && oldestSeq(20160) == 0 && oldestSeq(20161) == 1 && oldestSeq(50000) == 29840);

  // records per chunk follow the MTU
  CHECK(recordsPerChunk(247) == 12 && recordsPerChunk(23) == 1 && recordsPerChunk(25) == 1);
  CHECK(recordsPerChunk(45) == 2 && recordsPerChunk(517) == 25 && recordsPerChunk(1000) == 25);

  // stats: constant offset has no vibration; 1000-count sine = 707 rms, 1000 peak
  Stats flat;
  for (int i = 0; i < 6400; i++) flat.add(300);
  CHECK(flat.rmsMg() == 0 && flat.peakMg() == 0);
  Stats sine;
  const double kPi = 3.14159265358979323846;
  for (int i = 0; i < 6400; i++) sine.add((int16_t)std::lround(500 + 1000.0 * std::sin(2 * kPi * 50.0 * i / 3200.0)));
  CHECK(std::abs((int)sine.rmsMg() - (int)std::lround(1000 / std::sqrt(2.0) * 3.9)) <= 2);
  CHECK(std::abs((int)sine.peakMg() - 3900) <= 2);
  Stats big;  // clamps to u16
  for (int i = 0; i < 100; i++) big.add(i & 1 ? 32767 : -32768);
  CHECK(big.rmsMg() == 65535 && big.peakMg() == 65535);

  // unix time <-> calendar
  CHECK(unixFromCivil(1970, 1, 1, 0, 0, 0) == 0);
  CHECK(unixFromCivil(2000, 3, 1, 0, 0, 0) == 951868800u);
  CHECK(unixFromCivil(2025, 12, 13, 10, 42, 0) == 1765622520u);
  for (uint32_t t : {0u, 951782399u, 951868800u, 1765620120u, 1900000000u}) {
    int y, mo, dd, h, mi, s;
    civilFromUnix(t, y, mo, dd, h, mi, s);
    CHECK(unixFromCivil(y, mo, dd, h, mi, s) == t);
  }

  // the fixture: 3 records in one chunk, then the end chunk
  Record rec[3];
  rec[0].seq = 0; rec[0].boot = 7; rec[0].flags = kFlagBoot;
  rec[1].seq = 1; rec[1].boot = 7; rec[1].uptime_s = 60; rec[1].rms_mg = 41; rec[1].peak_mg = 180; rec[1].flags = kFlagRunning;
  rec[2].seq = 2; rec[2].boot = 7; rec[2].uptime_s = 120; rec[2].epoch = 1765620120; rec[2].rms_mg = 3; rec[2].peak_mg = 9;
  uint8_t recs[3 * kRecSize], chunk[2 + 3 * kRecSize], end[10];
  for (int i = 0; i < 3; i++) encodeRecord(rec[i], recs + i * kRecSize);
  const size_t clen = encodeRecordChunk(chunk, recs, 3), elen = encodeEndChunk(end, 3, 0);
  CHECK(clen == 62 && chunk[0] == 1 && chunk[1] == 3 && memcmp(chunk + 2, recs, 60) == 0);
  CHECK(elen == 10 && end[0] == 2 && end[1] == 0 && get32(end + 2) == 3 && get32(end + 6) == 0);

  if (argc > 1) {
    FILE* out = std::fopen(argv[1], "w");
    if (!out) { std::printf("cannot write %s\n", argv[1]); return 1; }
    for (size_t i = 0; i < clen; i++) std::fprintf(out, "%02x", chunk[i]);
    std::fprintf(out, "\n");
    for (size_t i = 0; i < elen; i++) std::fprintf(out, "%02x", end[i]);
    std::fprintf(out, "\n");
    std::fclose(out);
    std::printf("wrote 2 notifications to %s\n", argv[1]);
  }

  std::printf(fails ? "%d FAILED\n" : "all runlog tests passed\n", fails);
  return fails ? 1 : 0;
}
