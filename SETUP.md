# Run SPANDAN on a new laptop (software and hardware)

Step by step, for a teammate starting from a fresh Windows laptop. Everything runs from a terminal:
**no Arduino IDE is needed**, the firmware is built and flashed with PlatformIO from Python.

Commands are for **PowerShell**. Run each block from the folder it says.

---

## 0. What is in GitHub, and what is not

In GitHub: all code (backend, web app, firmware, sensor test), the trained models (`ml/results/*.joblib`),
database migrations, tests and docs.

**Not** in GitHub, on purpose:
| What | Why | What to do |
|---|---|---|
| `backend/.env`, `frontend/.env` | secrets (API keys) | copy from the `.env.example` files (step 3); get keys from the team privately, never commit them |
| `ml/data/` | big training datasets | not needed to run; models are trained on Kaggle |
| `backend/var/` | voice recordings (personal data) | created by itself |
| the database | lives in Docker on each laptop | created empty in step 3 |

---

## 1. Install once

| Tool | Version | Get it |
|---|---|---|
| Git | any | https://git-scm.com/download/win |
| Docker Desktop | any | https://www.docker.com/products/docker-desktop/ (start it once and let it finish) |
| Python | 3.11 or newer (we use 3.13) | https://www.python.org/downloads/ (tick **Add python.exe to PATH**) |
| Node.js | 20 or newer (we use 22) | https://nodejs.org (LTS) |
| Google Chrome | any | needed to pair the Bluetooth sensor |
| ffmpeg | optional | only for voice replies (`winget install ffmpeg`) |

Check:
```powershell
git --version
docker --version
python --version
node --version
```

## 2. Get the code

```powershell
git clone https://github.com/Duggineniakhil/SPANDAN.git
cd SPANDAN
```

## 3. Backend (API + database)

```powershell
cd backend
copy .env.example .env
docker compose up -d
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\alembic upgrade head
.venv\Scripts\uvicorn app.main:app --reload
```

- `.env` works as is for local use (`API_TOKEN=change-me` with `DEV_MODE=true`).
- For the AI repair plans, put **one** LLM key in `backend/.env`: `GROQ_API_KEY` or `GEMINI_API_KEY` (both have
  free keys) or `LYZR_API_KEY`. Without a key everything else works, but alerts end with "could not plan".
- Leave this terminal open. Check http://localhost:8000/health → `{"status":"ok"}`.

**Fill the sample mechanics and dealers** (once, in a second terminal):
```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8000/api/v1/sim/reset -Headers @{Authorization="Bearer change-me"}
```
(Use your `API_TOKEN` if you changed it.) It answers with the counts: 6 dealers, 12 parts, 4 mechanics.

## 4. Web app

New terminal, from the `SPANDAN` folder:
```powershell
cd frontend
copy .env.example .env
npm install
npm run dev
```

Open **http://localhost:5173** in Chrome → **Setup** → enter an owner and a machine → **Save and start learning**.
A simulated sensor stands in until the hardware is paired: it learns for 30 s, then **Demo controls → inject a
fault** shows the full flow (alert → diagnosis → repair plan → owner's yes → mechanic).

## 5. Check everything works (optional)

```powershell
cd backend
.venv\Scripts\python -m pytest tests -q
cd ..\frontend
npx vitest run
npx tsc -b
```
Backend tests need Docker running. All should pass.

---

## 6. Hardware

### Parts
ESP32-S3 board (we use the N16R8 camera board) or an ESP32 DevKit V1 · ADXL345 module (GY-291), **pins
soldered** · breadboard (the S3 is wide: straddle two breadboards) · 6 jumper wires · a **data** USB cable
(charge-only cables don't show up as a port).

### Wiring (SPI)

| ADXL345 | ESP32-S3 | ESP32 DevKit V1 |
|---|---|---|
| VCC | 3V3 | 3V3 |
| GND | GND | GND |
| CS | GPIO 21 | D5 |
| SDA | GPIO 14 | D23 |
| SCL | GPIO 47 | D18 |
| SDO | GPIO 41 | D19 |
| INT1 (optional) | GPIO 42 | D4 |

Wire with the USB cable **unplugged**. Never put a jumper from a GPIO pin onto 3V3 or GND.

### Optional: temperature, LEDs, buzzer, screen (ESP32-S3)

| Part | Wire to |
|---|---|
| DS18B20 red / black / yellow (data) | 3V3 / GND / **GPIO 38**, plus a **4.7 kΩ** resistor between GPIO 38 and 3V3 |
| Green LED | **GPIO 39** → 220–330 Ω resistor → LED long leg; short leg → GND |
| Yellow LED | **GPIO 40**, same way |
| Red LED | **GPIO 45**, same way |
| Active buzzer | + → **GPIO 48**, − → GND (an active buzzer beeps by itself on power; a passive one stays silent) |
| OLED (SSD1306) | VCC 3V3, GND, SDA → **GPIO 1**, SCL → **GPIO 3** |

Leave the micro-SD slot empty (GPIO 38–40 are its lines). Tape the DS18B20 probe flat on the motor body next to
the bearing. Each part is optional; the serial log says what was found: `Panel: temperature DS18B20, OLED SSD1306`.

### USB driver and port
Plug the board in. On the S3 use the USB port marked **COM** (not "USB"). Open **Device Manager → Ports (COM &
LPT)**:
- S3: **USB-Enhanced-SERIAL CH343 (COMx)**. Windows 11 usually installs it by itself.
- DevKit V1: **Silicon Labs CP210x (COMx)**. If it shows under "Other devices" with a warning, install the
  driver from https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers (right-click the `.inf` →
  Install).

Note the COM number (examples below use `COM6`).

### Step 1: test the sensor alone
```powershell
cd firmware\adxlcheck
python -m pip install platformio
python -m platformio run -e esp32s3 -t upload --upload-port COM6
python -m platformio device monitor -p COM6 -b 115200
```
(DevKit V1: use `-e esp32dev`.) The first build downloads the ESP32 toolchain, a few hundred MB, once.

Working sensor: lying flat it prints `X +0.01 g  Y -0.04 g  Z +1.00 g` five times a second, and the board's LED
stays on (flickers when you tilt it). If it says "No sensor answering", it prints which wire it can't see:
re-seat that wire, check the solder joints on the ADXL345 pins. `Ctrl+C` quits the monitor.

### Step 2: flash the SPANDAN firmware
```powershell
cd firmware
python flash.py --real --port COM6 --no-monitor
```
(DevKit V1: add `--board devkit`. Without `--real` it flashes a **fake** sensor for demos with no ADXL345.)

Check its log:
```powershell
python -m platformio device monitor -p COM6 -b 115200
```
Press the board's **RST** button: it prints `Advertising as SPANDAN-XXXX`. If it prints "ADXL345 not found",
go back to step 1.

### Step 3: pair it with the web app
1. Backend and web app running (steps 3 and 4), Windows Bluetooth **on**.
2. In **Chrome**, http://localhost:5173/machine → **Demo controls → Pair Bluetooth sensor** → pick
   **SPANDAN-XXXX**.
3. The line under the machine name changes to **Bluetooth sensor · 1 reading every 15 s while learning**.
4. Fix the sensor **firmly** on the running motor *before* pairing, and don't touch it for ~7½ minutes
   (30 readings). It then shows health and monitors one reading a minute.

---

## Every day

1. Start **Docker Desktop**.
2. `cd backend` → `docker compose up -d` → `.venv\Scripts\uvicorn app.main:app --reload`
3. `cd frontend` → `npm run dev`
4. After `git pull`: run `.venv\Scripts\python -m pip install -r requirements-dev.txt` and
   `.venv\Scripts\alembic upgrade head` in `backend`, and `npm install` in `frontend`, in case they changed.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Page looks old after `git pull` | F12 → Application → Storage → **Clear site data**, then `Ctrl+Shift+R` |
| "Pair Bluetooth sensor" greyed out | use **Chrome**. Brave: `brave://flags` → enable **Web Bluetooth API** → relaunch |
| Picker opens but no SPANDAN in it | Windows Bluetooth on; close other SPANDAN tabs (the board takes one connection); press RST |
| No COM port appears | data USB cable; on the S3 the **COM** port; driver (step 6) |
| Upload fails "port busy" | close any open serial monitor first |
| Threshold very high after learning | it learned while being moved or on a still table: mount it on the running motor → **Demo controls → Re-learn** |
| Backend: database connection refused | Docker Desktop not running, or `docker compose up -d` not done |
| Backend refuses to start: API_TOKEN | keep `DEV_MODE=true` with `change-me` locally, or set a long token |
| Start fresh (deletes all local owners and data) | `cd backend`, `docker compose down -v`, then `docker compose up -d`, `.venv\Scripts\alembic upgrade head` and the sandbox reset |

More detail: [README.md](README.md), [PROJECT_GUIDE.md](PROJECT_GUIDE.md), [firmware/README.md](firmware/README.md).
