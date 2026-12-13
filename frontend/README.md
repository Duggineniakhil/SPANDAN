# SPANDAN web app

React + Vite. Stands in for the phone gateway (Member 1's part) until the Android app and hardware exist:
a simulated sensor → vibration features → anomaly detector → health index → alerts → upload to the backend.

## Run

Start the backend first (`backend/README.md`), then:

```bash
cd frontend
cp .env.example .env        # API_TOKEN must match backend/.env
npm install
npm run dev                 # http://localhost:5173
```

The dev server proxies `/api` to the backend and adds the bearer token, so the token never reaches the browser.

## Pages

| Path | What it does |
|------|-------------|
| `/` | Landing page: background video, animated headline, illustrated how-it-works, example story, safety rules |
| `/setup` | Registers owner + machine in the backend, then starts baseline learning |
| `/machine` | The machine, in two tabs. **All actions are on the Owner tab only**; the Technical tab is read-only (see below) |
| `/signals` | What the sensor measures: anomaly score vs threshold, waveform, spectrum, envelope spectrum (BPFO), 3D waterfall, the phone's event log |
| `/messages` | Everything the owner was sent, in their language, grouped by day; plan messages link to the plan |
| `/mechanic` | Mechanic screen (sandbox mechanics, no sign-up yet): pick a mechanic, see the jobs booked after the owner's yes (machine, fault, time, part to collect, pay), **Accept**, then file the job card. The owner sees the confirmation |
| `/fleet` | Judge dashboard: every machine, headline numbers, health chart, diagnosis, alert timeline, audit log |

### Machine page: what goes on which tab

**Owner tab** = the owner's phone. Every action lives here, top to bottom:
1. Status: health ring + one plain answer (running normally / learning / repair needed / booked) and sensor or internet warnings.
2. What to do now (only when there is something):
   - a plan → "Yes, book the visit", "No" or "Ask for a different plan" (voice or buttons). The fault is shown as
     the *likely* problem; the mechanic (name, phone, skills, distance) checks first and the part is bought only
     if they confirm it. After booking, the same card shows the visit and the part's status (waiting / ordered /
     not needed);
   - no plan (the agent couldn't make one, or the last plan was rejected/expired) → "Find a plan again"
     (re-runs the agent, max 5 runs per alert per hour) and up to 3 nearby mechanics with the right skill:
     Call, or Choose → "Book <name>'s earliest free visit" (unclear cause → no retry, mechanics only);
   - always while nothing is booked: "My machine is fine (false alarm)" and "I fixed it myself".
3. Owner's messages (last 5; reports are not listed here).
4. Run hours, repairs & maintenance, report.

**Technical tab** = how it works, for us and the judges. No buttons:
health ring, numbers (anomaly score, threshold, speed, readings), digital twin, and the cloud panel
(fault probabilities, evidence, days left, model versions, the agent's plan as data, job status, messages).
The mechanic confirms the fault ("Fault confirmed: order the part" / "Different problem") and files the job card on the Mechanic page; demo actions (inject a fault, re-learn) are in Demo controls.

The simulated sensor runs in `MachineProvider` (`src/lib/machine.tsx`), above the routes, so it keeps reading and
uploading while you move between pages. **Demo controls** (on Machine, Signals and Messages) open a side drawer:
pause, offline, re-learn, inject a fault. Old addresses `/monitor` and `/dashboard` redirect.

### Sensor inputs (Demo controls → Sensor input)

| Input | Code | Notes |
|-------|------|-------|
| Simulated sensor | `src/lib/signal.ts` | Default; fault injection works only here |
| ESP32 over Bluetooth | `src/lib/ble.ts` | Chrome on Android or a laptop, https or localhost; firmware in `firmware/` |
| Phone microphone | `src/lib/mic.ts` | Lay the phone on the motor. Raw audio (no echo cancelling, noise suppression or gain control) is resampled to 3,200 Hz windows every 2 s; **only features leave the phone**, so the cloud can raise and plan on an alert but has no raw data to name the fault |

Switching input re-learns the machine's normal from the new input. Readings are kept on the device for 30 days
(`src/lib/store.ts`) and the online state follows the phone's real network.

## Install it like an app

The web app is installable (manifest, icons, service worker in `public/`; `src/pwa.ts`). In Chrome or Edge an
**Install app** button appears in the nav; on a phone, use "Add to Home screen". It opens full-screen on the
owner's view (`/machine?view=owner`), with shortcuts to Messages and Signals.

- The service worker runs only in the built app (`npm run build && npm run preview`, port 4173), not in `npm run dev`.
  It keeps the app shell (page, scripts, fonts, icons) so the app opens on a weak connection; it never caches
  `/api` or `/health` (readings, plans and approvals are always live) or the hero video.
- Browsers install only from a secure address: `localhost` on this laptop works; a phone needs **https** (a hosted
  copy or a tunnel), not `http://<laptop-ip>:5173`.

## 3D (`src/three/`)

Built with three.js + React Three Fiber; every model is made from simple shapes in code (no downloaded models or HDRs).

| Where | What |
|-------|------|
| Landing, "inside the bearing" | A 6205 bearing pulls apart as it scrolls in; hover a part (in 3D or the list) to see the frequency it fails at (BPFO 172 Hz, BPFI 260 Hz, 2×BSF 226 Hz, FTF 19 Hz) |
| `/machine`, `/signals` | Digital twin (Machine, technical view) driven by the live readings: imbalance wobbles at 1×, looseness rattles, bearing wear buzzes and the casing goes x-ray to show the damage; plus a 3D spectrum waterfall of the last 48 readings (Signals) |
| `/fleet` | "Mill floor": each machine as a small motor on a plinth, glowing in its health colour, alerts pulse red; click one to select it |
| Everywhere (CSS 3D) | Cards tilt toward the mouse with a glare, sections rise in from depth, the health ring is extruded, pages swing in on navigation |

three.js loads lazily (its own ~260 kB gzip chunk) and only on devices that get 3D: not with "reduce motion",
under 4 GB RAM or 2 CPU cores, or without WebGL. Those get the 2D site (flat charts, no 3D models). Force it with
`?3d=on` / `?3d=off`. Canvases stop rendering when scrolled off screen. Labels on 3D objects are plain HTML moved
by projecting their 3D point (`PinLayer` in `kit.tsx`).

## How detection works (`src/lib/`)

| File | Role |
|------|------|
| `signal.ts` | Simulated ADXL345 at 3.2 kHz: shaft 1×/2×, 100 Hz line, noise; faults: bearing outer race (impacts at BPFO ringing a 1.2 kHz resonance), imbalance, looseness |
| `fft.ts` | Radix-2 FFT, Welch amplitude spectrum |
| `features.ts` | ~25 features (contract C1): RMS, peak, crest, kurtosis, skew, 7 band energies, 1×/2×/3×, spectral centroid/flatness, envelope RMS, envelope BPFO amplitude |
| `detector.ts` | Baseline (30 readings) → standardised-distance score → threshold → health index; 3-in-a-row alert rule. Same interface the TFLite autoencoder will use |
| `gateway.ts` | Runs the loop once per second (stands for once per minute), queues rows, uploads in batches of 10, keeps the baseline in localStorage, simulates offline + SMS |

## Test

```bash
npm test
```

Checks the FFT, statistics, fault signatures (kurtosis, BPFO envelope line, 1× rise), < 2 % false alarms on healthy data, and detection of all three faults at 50 % severity.

## Media

Put the hero background video at `public/media/hero.mp4` and list its credit in `src/media.ts`.
Use only free-licence media (e.g. Pexels / Pixabay licence). Without the file, the hero falls back to the animated vibration waves.
All illustrations are original SVGs in `src/art/`.
