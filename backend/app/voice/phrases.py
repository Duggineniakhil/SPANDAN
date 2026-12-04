"""Fixed spoken phrases (doc 06 §6 "cache + fallback"), pre-generated into app/voice/cache/ so they play
instantly and still work when Gnani is down.

Regenerate after changing the wording (needs GNANI_API_KEY):  python -m app.voice.phrases
Wording outside English still needs a native speaker's check.
"""
import sys
from pathlib import Path

from app.locales import by_key
from app.voice.provider import VoiceError, VoiceProvider, default_provider

CACHE = Path(__file__).parent / "cache"

PHRASES: dict[str, dict[str, str]] = by_key("phrases")  # app/locales/*.json


def phrase_text(name: str, lang: str) -> str:
    texts = PHRASES[name]
    return texts.get(lang, texts["en"])


def phrase_path(name: str, lang: str) -> Path:
    lang = lang if lang in PHRASES[name] else "en"
    return CACHE / f"{name}_{lang}.ogg"


def phrase_audio(name: str, lang: str, provider: VoiceProvider | None = None) -> bytes | None:
    """Cached audio, generated (and cached) on first use if a provider is available. None = text only."""
    path = phrase_path(name, lang)
    if path.exists():
        return path.read_bytes()
    provider = provider or default_provider()
    if provider is None:
        return None
    try:
        audio = provider.tts(phrase_text(name, lang), lang)
    except VoiceError:
        return None
    CACHE.mkdir(exist_ok=True)
    path.write_bytes(audio)
    return audio


def generate_all(force: bool = False) -> None:
    provider = default_provider()
    if provider is None:
        sys.exit("GNANI_API_KEY is not set in backend/.env")
    for name, texts in PHRASES.items():
        for lang in texts:
            path = phrase_path(name, lang)
            if path.exists() and not force:
                continue
            CACHE.mkdir(exist_ok=True)
            path.write_bytes(provider.tts(texts[lang], lang))
            print("wrote", path.name, path.stat().st_size, "bytes")


if __name__ == "__main__":
    generate_all(force="--force" in sys.argv)
