# SPANDAN sensor firmware (ESP32 + ADXL345)

Samples the motor's vibration at 3,200 Hz and streams one 10 s window a minute to the phone over Bluetooth LE.
Spec: `docs/03_Hardware_Firmware_Spec.md`. The web app's side is `frontend/src/lib/ble.ts`.

| File | What |
|------|------|
| `include/frame.h` | Chunk framing + CRC-32, plain C++ (shared by the firmware and the host test) |
| `src/main.cpp` | ADXL345 over SPI, sampler task, BLE server, commands, status, LED, watchdog |
| `test/host/frame_test.cpp` | Host test of `frame.h`; also writes the fixture the web app decodes |
| `platformio.ini` | `esp32dev` (real sensor) and `esp32dev-fake` (no accelerometer, synthetic signal) |

## Wiring (docs/03 §2)

| ADXL345 | ESP32 |
|---------|-------|
| VCC / GND | 3V3 / GND |
| CS | GPIO 5 |
| SDO (MISO) | GPIO 19 |
| SDA (MOSI) | GPIO 23 |
| SCL (SCLK) | GPIO 18 |
| INT1 | GPIO 4 |

Mount the sensor with the **Y axis radial** (perpendicular to the shaft). The on-board LED is GPIO 2.

## Build and flash

Needs [PlatformIO](https://platformio.org/install/cli) (`pip install platformio`; the first build downloads the
ESP32 toolchain, a few hundred MB).

```
cd firmware
pio run -e esp32dev -t upload          # real sensor
pio run -e esp32dev-fake -t upload     # board only: sends a synthetic 2,880 RPM signal
pio device monitor                     # logs: window sent / dropped, advertising name
```

## Use it with the app

1. Power the board. It advertises as `SPANDAN-XXXX` (last 4 hex digits of its Bluetooth address).
2. Open the app in Chrome on Android or a laptop (https or localhost) → **Machine → Demo controls → Pair Bluetooth
   sensor** → pick `SPANDAN-XXXX`.
3. The app sends `START`; the node sends a window at once, then one every 60 s. The phone learns the machine's
   normal from 30 real windows (30 minutes), then monitors.

LED: slow blink = waiting for the phone · solid = connected · fast blink = `IDENTIFY` · very fast blink at boot =
ADXL345 not found (check wiring).

## Protocol summary

- **DATA** (notify): `[seq u16][window_id u32][n u16][int16 x,y,z × n]`, little-endian, raw ADXL345 counts
  (3.9 mg/count). `seq` restarts at 0 each window. End chunk: `n = 0`, then `[count u32][crc32 u32]` (standard
  CRC-32 of all sample bytes). Up to 39 samples per chunk (MTU 247); fewer if the phone negotiates a smaller MTU.
- **CONTROL** (write, ASCII): `START`, `STOP`, `NOW` (take a window now), `SET_PERIOD <s>` (15–3600),
  `SET_ODR <hz>` (only 3200 accepted for now: the app's features assume it), `IDENTIFY` (blink 5 s).
- **STATUS** (read/notify, JSON, every 30 s and after each window or command): `fw, uptime, odr, period,
  last_window_id, dropped_chunks, dropped_windows, started, sensor`.

Reliability: a chunk the radio can't take within ~80 ms is counted and skipped (the phone drops that window on
the seq gap); a window cut short (phone left, `STOP`, sample queue overflow) gets no end chunk and is dropped too;
if the accelerometer sends nothing for 5 s while sampling, the board restarts.

## Tests

```
g++ -std=c++17 -I firmware/include firmware/test/host/frame_test.cpp -o frame_test
./frame_test frontend/src/lib/fixtures/esp32-window.hex
cd frontend && npx vitest run src/lib/esp32.test.ts
```

The first checks the framing (chunk sizes, seq, CRC, lost chunks) and rewrites the fixture; the second decodes that
fixture with the app's decoder, so firmware and app are proven to agree. Rerun both after changing `frame.h`.

**Not yet tested on hardware**: the SPI driver, interrupt timing and real BLE throughput (~20 KB/s needed) need the
board. Phase 1 in docs/03 says to measure throughput on the target phone first.
