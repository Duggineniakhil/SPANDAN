"""Owner languages: one JSON file per language holds everything the owner reads or hears.

Each file: name, native name, Gnani locale, script (Unicode range, for checking the agent's voice script),
owner message templates, fault names, fixed voice phrases, and yes/no/filler words for voice replies.
`en.json` is the reference: every other file must have the same keys and {placeholders}
(tests/test_locales.py). Wording outside English still needs a native speaker's review.
"""
import json
from pathlib import Path

_DIR = Path(__file__).parent
# English first, then Indian languages in a fixed order (the order the app lists them in)
ORDER = ("en", "hi", "kn", "ta", "te", "ml", "mr", "bn", "gu", "pa", "or")
LOCALES: dict[str, dict] = {code: json.loads((_DIR / f"{code}.json").read_text(encoding="utf-8")) for code in ORDER}
LANGUAGES: tuple[str, ...] = ORDER


def text(section: str, key: str, lang: str) -> str:
    """A string from a language file, falling back to English."""
    return LOCALES.get(lang, LOCALES["en"])[section].get(key) or LOCALES["en"][section][key]


def fmt_day(d, lang: str, year: bool = False) -> str:
    """'15 Dec' / '15 ದಿಸೆಂಬರ್' (month name in the owner's language), optionally with the year."""
    months = LOCALES.get(lang, LOCALES["en"])["months"]
    return f"{d.day} {months[d.month - 1]}" + (f" {d.year}" if year else "")


def by_key(section: str) -> dict[str, dict[str, str]]:
    """{key: {lang: text}} for one section, e.g. by_key("owner")["reminder"]["ta"]."""
    return {k: {lang: d[section][k] for lang, d in LOCALES.items() if k in d[section]} for k in LOCALES["en"][section]}


def words(kind: str) -> set[str]:
    """All languages' approve / reject / filler words (owners mix languages and STT mixes scripts)."""
    return {w.lower() for d in LOCALES.values() for w in d["words"][kind]}
