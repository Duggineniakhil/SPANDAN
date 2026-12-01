"""Probe the Lyzr API with the key from backend/.env (the key is never printed)."""
import json
import sys

import httpx

from app.config import get_settings

BASE = "https://agent-prod.studio.lyzr.ai/v3"


def main() -> None:
    key = get_settings().lyzr_api_key
    if not key:
        sys.exit("LYZR_API_KEY is not set")
    h = {"x-api-key": key, "Content-Type": "application/json"}
    for path in sys.argv[1:] or ["/agents/"]:
        r = httpx.get(BASE + path, headers=h, timeout=30)
        body = r.text
        try:
            data = r.json()
            body = json.dumps(data, indent=1)[:2500]
        except ValueError:
            body = body[:800]
        print(f"GET {path} → {r.status_code}\n{body}\n")


if __name__ == "__main__":
    main()
