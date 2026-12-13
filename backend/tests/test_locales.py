"""Every language file matches English: same keys, same {placeholders}, written in its own script."""
import re
import string

import pytest

from app.locales import LANGUAGES, LOCALES
from app.voice.intent import classify

EN = LOCALES["en"]
FIELDS = lambda t: {f for _, f, _, _ in string.Formatter().parse(t) if f}  # noqa: E731


@pytest.mark.parametrize("lang", [code for code in LANGUAGES if code != "en"])
def test_language_file_matches_english(lang):
    d = LOCALES[lang]
    lo, hi = d["script"]["from"], d["script"]["to"]
    for section in ("owner", "faults", "phrases"):
        assert set(d[section]) == set(EN[section]), section
        for key, text in d[section].items():
            assert FIELDS(text) == FIELDS(EN[section][key]), (section, key)
            plain = re.sub(r"\{\w+\}", "", text)
            letters = [c for c in plain if c.isalpha()]
            assert sum(lo <= c <= hi for c in letters) / len(letters) > 0.8, (section, key)  # own script
    assert d["locale"].endswith("-IN") and all(d["words"][k] for k in ("approve", "reject", "filler"))
    assert len(d["months"]) == 12 and all(  # dates in owner messages use these month names
        sum(lo <= c <= hi for c in m if c.isalpha()) / sum(c.isalpha() for c in m) > 0.8 for m in d["months"])


def test_dates_use_month_names_in_the_owners_language():
    from app.approval.messages import fmt_when
    from app.reports import _span
    assert fmt_when("2026-12-15T04:30:00+00:00") == "15 Dec, 10:00"  # IST
    assert fmt_when("2026-12-15T04:30:00+00:00", "kn") == "15 ಡಿಸೆಂಬರ್, 10:00"
    assert _span({"start_date": "2026-12-07", "end_date": "2026-12-13"}, "hi") == "7 दिसंबर – 13 दिसंबर 2026"
    assert _span({"start_date": "2026-12-29", "end_date": "2027-01-04"}, "en") == "29 Dec 2026 – 4 Jan 2027"


@pytest.mark.parametrize("lang", LANGUAGES)
def test_plain_yes_and_no_in_every_language(lang):
    w = LOCALES[lang]["words"]
    assert classify(w["approve"][0], lang, providers=[]).intent == "approve"
    assert classify(w["reject"][0], lang, providers=[]).intent == "reject"


def test_a_word_is_never_both_yes_and_no():
    approve = {x.lower() for d in LOCALES.values() for x in d["words"]["approve"]}
    reject = {x.lower() for d in LOCALES.values() for x in d["words"]["reject"]}
    assert not approve & reject
