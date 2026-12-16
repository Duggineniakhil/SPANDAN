# SPANDAN sensor firmware (ESP32 + ADXL345)

Samples the motor's vibration at 3,200 Hz and streams one 10 s window a minute to the phone over Bluetooth LE.
Spec: `docs/03_Hardware_Firmware_Spec.md`. The web app's side is `frontend/src/lib/ble.ts`.

| File | What |
|------|------|
| `include/frame.h` | Chunk framing + CRC-32, plain C++ (shared by the firmware and the host test) |
| `include/runlog.h` | Run-log record (20 bytes), ring math, LOG chunking, RMS/peak helpers, plain C++ |
| `include/auth.h` | Owner key, lock state, `AUTH`/`CLAIM` rules, BOOT-hold timer, OTA command parsing and byte count, plain C++ |
| `src/main.cpp` | ADXL345 over SPI, sampler task, BLE server, commands, status, LED, watchdog, run log |
| `test/host/runlog_test.cpp` | Host test of `runlog.h`; also writes the fixture the web app decodes |
| `test/host/auth_test.cpp` | Host test of `auth.h` (fake HMAC; the real one is mbedtls on the box) |
| `test/host/frame_test.cpp` | Host test of `frame.h`; also writes the fixture the web app decodes |
| `platformio.ini` | `esp32dev` / `esp32s3` (real sensor) and `esp32dev-fake` / `esp32s3-fake` (no accelerometer, synthetic signal) |

## Wiring (docs/03 §2)

| ADXL345 | ESP32 (WROOM-32) | ESP32-S3 |
|---------|------------------|----------|
| VCC / GND | 3V3 / GND | 3V3 / GND |
| CS | GPIO 5 | GPIO 21 |
| SDO (MISO) | GPIO 19 | GPIO 41 |
| SDA (MOSI) | GPIO 23 | GPIO 14 |
| SCL (SCLK) | GPIO 18 | GPIO 47 |
| INT1 | GPIO 4 | GPIO 42 |
| Status LED | on-board, GPIO 2 | on-board (IO2), GPIO 2 |
| *Optional* DS3231 VCC / GND | 3V3 / GND | 3V3 / GND |
| *Optional* DS3231 SDA | GPIO 21 | GPIO 1 |
| *Optional* DS3231 SCL | GPIO 22 | GPIO 3 |

Mount the sensor with the **Y axis radial** (perpendicular to the shaft). The S3 pins are for the ESP32-S3 N16R8
camera board (OV3660, ESP32-S3-EYE layout): its camera uses GPIO 4–13 and 15–18, PSRAM 35–37, the SD slot 38–40 and
USB 19/20, so the ADXL345 uses pins none of those touch. The board is too wide for one breadboard: straddle the gap
between two, so each pin row has free holes.

The DS3231 clock (I2C address 0x68) is optional: the node looks for it at boot and works fine without it (see
Run log). Use a module with its own pull-ups and battery. On the S3 the pins 1 and 3 are free on the camera board;
GPIO 3 is a boot strapping pin, harmless here (the module only pulls it high).

## Build and flash

Needs [PlatformIO](https://platformio.org/install/cli) (`pip install platformio`; the first build downloads the
ESP32 toolchain, a few hundred MB).

```
cd firmware
pio run -e esp32dev -t upload          # real sensor
pio run -e esp32dev-fake -t upload     # board only: sends a synthetic 2,880 RPM signal
pio run -e esp32s3 -t upload           # ESP32-S3 board (esp32s3-fake for no accelerometer)
python flash.py                        # same, one command: installs PlatformIO, builds, flashes, opens the monitor
pio device monitor                     # logs: window sent / dropped, advertising name
```

On an ESP32-S3 DevKit with two USB ports, flash and read logs through the one marked **COM** / **UART**.

## Use it with the app

1. Power the board. It advertises as `SPANDAN-XXXX` (last 4 hex digits of its Bluetooth address).
2. Open the app in Chrome on Android or a laptop (https or localhost) → **Machine → Demo controls → Pair Bluetooth
   sensor** → pick `SPANDAN-XXXX`.
3. The app sends `START`; the node sends a window at once, then one every 60 s. The phone learns the machine's
   normal from 30 real windows (30 minutes), then monitors.

LED: slow blink = waiting for the phone · solid = connected · fast blink = `IDENTIFY`.

**ADXL345 not found:** Bluetooth still starts, so the app can say "Sensor chip not found: check the wiring". STATUS shows
`fault: "adxl_missing"`, the red LED blinks, the buzzer beeps once a minute and the OLED says SENSOR CHIP MISSING. The
chip is probed again every 5 s; when it answers the box starts normally. No windows or run-log minutes until then.

**Owner lock:** the first phone that pairs claims the box (a key kept on the server, so all of the owner's phones can
use it). A phone with a different key gets "This sensor box is locked to a different key. Hold the BOOT button for
10 seconds to reset it, then reconnect the sensor box": hold **BOOT** (GPIO 0) for 10 s and the box forgets its key
(three beeps). Reconnect afterward so the app can claim the reset box for this machine.

**Update the firmware over Bluetooth:** `pio run -e esp32dev` (or `esp32s3`), then in the app: Machine → Demo controls →
**Update sensor firmware** (main phone only) → choose `.pio/build/<env>/firmware.bin`. Needs a box already running
firmware 0.2.0 or newer; older boxes are flashed once with a cable. Keep the screen on and stay close until it finishes.

## Protocol summary

- **DATA** (notify): `[seq u16][window_id u32][n u16][int16 x,y,z × n]`, little-endian, raw ADXL345 counts
  (3.9 mg/count). `seq` restarts at 0 each window. End chunk: `n = 0`, then `[count u32][crc32 u32]` (standard
  CRC-32 of all sample bytes). Up to 39 samples per chunk (MTU 247); fewer if the phone negotiates a smaller MTU.
- **CONTROL** (write, ASCII): `START`, `STOP`, `NOW` (take a window now), `SET_PERIOD <s>` (15–3600),
  `SET_ODR <hz>` (only 3200 accepted for now: the app's features assume it), `IDENTIFY` (blink 5 s, beep twice).
  Panel: `STATE <learning|ok|alert|hot> [health 0–100]`, sent by the app after every reading (see Sensor box panel).
  Run log: `TIME <unix_s>`, `LOG <from_seq>`, `SET_RUN_RMS <mg>` (5–2000, saved).
- **Lock** (see Owner lock): `HELLO`, `AUTH <hex>`, `CLAIM <32 hex>`, `UNCLAIM` on CONTROL. A claimed box starts each
  connection locked (STATUS shows only `fw, auth, claimed, locked, nonce, err`) and refuses everything else until `AUTH`.
- **OTA** (UUID `6e400006-b5a3-f393-e0a9-e50e24dcca9e`, write-without-response + notify): `OTA_BEGIN <size> <sha256 hex>`,
  `OTA_END`, `OTA_ABORT` on CONTROL. Chunks (at most MTU-3, 244) on OTA. Notes: `READY <chunk bytes>`, `PROG <written>`
  (every 4 KB), `DONE`, `ERR <why>`. Details in `docs/03_Hardware_Firmware_Spec.md`.
- **STATUS** (read/notify, JSON, every 30 s and after each window, snapshot or command): `fw, uptime, odr, period,
  last_window_id, dropped_chunks, dropped_windows, started, sensor` and the run-log fields `boot` (u16 power-on
  count), `boot_epoch` (unix time at uptime 0 of this boot, 0 = unknown), `log_next` (next record number),
  `log_oldest`, `run_rms` (running threshold, mg), `rtc` (true if a DS3231 was found), `temp_c` (motor temperature
  from the DS18B20, °C, `null` with no probe; the test board simulates one that heats up with its fault). The JSON is about 270
  bytes, longer than one notification at MTU 247 (244): read the characteristic for the full text.
- **LOG** (notify, UUID `6e400005-b5a3-f393-e0a9-e50e24dcca9e`): the run log, sent after `LOG <from_seq>`:
  `[1][n u8][n × 20-byte record]` with `n ≤ (mtu − 5) / 20` (at least 1), then the end chunk
  `[2][0][next_seq u32][oldest_seq u32]`. Records sent: every stored seq ≥ max(from_seq, oldest_seq). If a chunk
  cannot be sent the transfer stops with no end chunk; ask again.

## Sensor box panel (optional)

Temperature probe, three LEDs, a buzzer and a small screen. Each part is optional: the node looks for them at boot
and works without them.

| Part | ESP32-S3 | ESP32 DevKit V1 |
|---|---|---|
| DS18B20 data (+ 4.7 kΩ to 3V3) | GPIO 38 | GPIO 13 |
| Green LED (+ 220–330 Ω) | GPIO 39 | GPIO 25 |
| Yellow LED (+ 220–330 Ω) | GPIO 40 | GPIO 26 |
| Red LED (+ 220–330 Ω) | GPIO 45 | GPIO 27 |
| Active buzzer (+) | GPIO 48 | GPIO 33 |
| SSD1306 OLED SDA / SCL (I2C 0x3C) | GPIO 1 / 3 | GPIO 21 / 22 |

On the S3 camera board GPIO 38–40 are the micro-SD slot's lines: leave the slot empty. GPIO 45 is a boot strapping
pin that must be low at power-on; an LED with its resistor to GND keeps it there. The OLED shares the I2C pins with
the optional DS3231 clock.

What it shows (the app sends `STATE` after every reading; `include/panel.h`, tested on the host):
- **LEDs:** green = running normally, yellow = learning or no phone (no `STATE` for 5 minutes), red = alert or
  motor running hot.
- **Buzzer:** 3 short beeps when an alert or "running hot" starts (once, not every reading); 2 on `IDENTIFY`.
  Use an **active** buzzer (it beeps by itself on steady power): the pin switches it on at full strength,
  which is the loudest it gets from 3.3 V. A passive buzzer stays silent.
- **OLED:** sensor name, Bluetooth link, status, health %, seconds since the last reading, and on the bottom line
  the motor temperature if a DS18B20 is fitted, else `ON 23mg` / `OFF 4mg`: whether the motor runs (vibration
  over the run threshold) and its vibration in the last reading.
- **Temperature:** read every 15 s, sent in STATUS with each window. The app learns the motor's normal temperature
  while it learns its vibration and warns "running hot" at 15 °C over normal or 80 °C (3 readings in a row). It is a
  separate warning: health % stays vibration-only; the cloud adds it as a hint to the diagnosis.

## Run log

Every 60 s of uptime the node takes a 2 s snapshot of the radial Y axis (6,400 samples), whether or not a phone is
connected, and writes one record: RMS (mean removed) and peak in mg, and `running` = RMS ≥ `run_rms` (default 25 mg;
change with `SET_RUN_RMS`; check the real idle and running RMS of your motor first). The snapshot is taken by the
main loop, so it never overlaps a 10 s phone window (a due snapshot just waits). The test board's synthetic signal
(about 40 mg RMS) counts as running.

Record, 20 bytes little-endian: `u32 seq | u16 boot | u32 uptime_s | u32 epoch | u16 rms_mg | u16 peak_mg | u8 flags | u8 0`.
Flags: bit0 RUNNING, bit1 BOOT (first record after power-on), bit2 TIME_FROM_RTC. `epoch` is unix seconds, 0 = unknown.

- **Storage**: LittleFS file `/runlog.bin`, a ring of 20,160 records (14 days, 403,200 bytes); record `seq` is at
  offset `(seq % 20160) × 20`. The filesystem is formatted on the first mount failure (numbering restarts at 0
  then). Nothing is ever deleted by a command; old records are overwritten after 14 days.
- **Power cuts**: a BOOT record is written first thing at every power-on, with the new `boot` number (kept in
  NVS with the next `seq`, namespace `spandan`). A gap in uptime plus a higher `boot` is how the server sees a cut.
  Up to the last minute before the cut is on flash.
- **Time without a clock**: the board has none. The app sends `TIME <unix_s>` on connect; the node keeps
  `boot_epoch = t − uptime` for that boot, and records written after that carry `epoch = boot_epoch + uptime_s`.
  Before the first `TIME` of a boot, `epoch` is 0; the app back-fills the records of the current boot from
  `boot_epoch` in STATUS. Records of earlier boots never seen by a phone stay undated.
- **DS3231 (optional)**: if one answers at 0x68 at boot (and its battery was not empty), the time is read from it, so
  records are dated even with no phone (flag bit2). `TIME` also sets the chip. Without it, nothing changes.
- **Not blocked by BLE**: the BLE callbacks only set flags; flash writes, NVS and I2C happen in `loop()`.

Reliability: a chunk the radio can't take within ~80 ms is counted and skipped (the phone drops that window on
the seq gap); a window cut short (phone left, `STOP`, sample queue overflow) gets no end chunk and is dropped too;
if the accelerometer sends nothing for 5 s while sampling, the board restarts.

## Tests

```
g++ -std=c++17 -I firmware/include firmware/test/host/frame_test.cpp -o frame_test
./frame_test frontend/src/lib/fixtures/esp32-window.hex
g++ -std=c++17 -I firmware/include firmware/test/host/runlog_test.cpp -o runlog_test
./runlog_test frontend/src/lib/fixtures/esp32-runlog.hex
g++ -std=c++17 -I firmware/include firmware/test/host/panel_test.cpp -o panel_test
./panel_test
g++ -std=c++17 -I firmware/include firmware/test/host/auth_test.cpp -o auth_test
./auth_test
cd frontend && npx vitest run src/lib/esp32.test.ts src/lib/boxlock.test.ts
```

The first checks the framing (chunk sizes, seq, CRC, lost chunks) and rewrites the fixture; the second does the same
for the run log (record bytes, ring math, LOG chunks, RMS/peak); the last decodes the fixtures with the app's
decoder, so firmware and app are proven to agree. Rerun after changing `frame.h` or `runlog.h`.

The lock and OTA logic in `auth.h` is checked on the host; the web side (claim/AUTH flow against a fake box, OTA
chunking and pacing, the HMAC against the RFC 4231 vector) in `frontend/src/lib/boxlock.test.ts`.

**Not yet tested on hardware**: the lock (real mbedtls/PSA HMAC against the browser's), OTA (flash writes, throughput,
reboot into the new image), the BOOT-button reset and the missing-chip path; also the SPI driver, interrupt timing and real BLE throughput (~20 KB/s needed) need the
board. Phase 1 in docs/03 says to measure throughput on the target phone first.
