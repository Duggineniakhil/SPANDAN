"""Build and flash the SPANDAN sensor firmware from a terminal (no Arduino IDE needed).

    python flash.py                  # ESP32-S3 camera board, simulated signal (no ADXL345 needed)
    python flash.py --real           # ESP32-S3 with the ADXL345 wired
    python flash.py --board devkit   # ESP32 DevKit V1 instead of the S3
    python flash.py --build-only     # compile only, nothing plugged in
    python flash.py --port COM5      # pick the port if several boards are plugged in

Installs PlatformIO if it's missing. The first build downloads the ESP32 toolchain (a few hundred MB, once).
After flashing it opens the serial monitor (Ctrl+C to quit).
"""
import argparse
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENVS = {"s3": "esp32s3", "devkit": "esp32dev"}


def pio(*args: str) -> int:
    return subprocess.call([sys.executable, "-m", "platformio", *args], cwd=HERE)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--board", choices=ENVS, default="s3")
    ap.add_argument("--real", action="store_true", help="real ADXL345 instead of the simulated signal")
    ap.add_argument("--build-only", action="store_true")
    ap.add_argument("--port", help="serial port, e.g. COM5 (default: auto-detect)")
    ap.add_argument("--no-monitor", action="store_true")
    a = ap.parse_args()

    if subprocess.call([sys.executable, "-m", "platformio", "--version"], stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL) != 0:
        print("Installing PlatformIO ...")
        if subprocess.call([sys.executable, "-m", "pip", "install", "-U", "platformio"]) != 0:
            return 1

    env = ENVS[a.board] + ("" if a.real else "-fake")
    port = ["--upload-port", a.port] if a.port else []
    print(f"Environment: {env}")
    if a.build_only:
        return pio("run", "-e", env)

    print("Plugged into the board's COM/UART USB port? If the upload can't connect: hold BOOT, tap RST, release BOOT.")
    if pio("run", "-e", env, "-t", "upload", *port) != 0:
        print("\nUpload failed. Check: data USB cable, COM/UART port, driver (CH343/CP210x), BOOT+RST, --port.")
        print("List ports with:  python -m platformio device list")
        return 1
    if a.no_monitor:
        return 0
    print("\nFlashed. Serial monitor (expect 'Advertising as SPANDAN-XXXX'); Ctrl+C to quit.")
    return pio("device", "monitor", "-b", "115200", *(["-p", a.port] if a.port else []))


if __name__ == "__main__":
    sys.exit(main())
