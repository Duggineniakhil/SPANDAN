"""Lyzr provider: the JSON tool protocol over Lyzr's chat API, with a fake transport (no credits spent)."""
import json

import httpx
import pytest

from app.agent.llm import LyzrProvider, ProviderError, ToolDef, ToolResult, default_providers
from app.config import get_settings

KEY = "sk-test-not-a-real-key"
TOOLS = [ToolDef("search_parts", "List dealers for a part", {"type": "object", "properties": {"part_code": {"type": "string"}}})]


def provider(replies: list, seen: list | None = None) -> LyzrProvider:
    """A LyzrProvider whose HTTP calls return `replies` in order (str = agent text; int = HTTP status)."""
    p = LyzrProvider(KEY, "agent123", "https://lyzr.test/v3", timeout_s=5)
    it = iter(replies)

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        if seen is not None:
            seen.append({"headers": dict(req.headers), "body": body, "url": str(req.url)})
        r = next(it)
        if isinstance(r, int):
            return httpx.Response(r, json={"detail": "boom"})
        return httpx.Response(200, json={"response": r, "total_tokens": 100})

    p.client = httpx.Client(transport=httpx.MockTransport(handler), headers=p.client.headers)
    return p


def test_tool_calls_are_parsed_and_results_go_back_in_the_next_message():
    seen: list = []
    p = provider(['{"tool_calls": [{"name": "search_parts", "arguments": {"part_code": "6205-2RS"}}]}',
                  '{"done": "plan submitted"}'], seen)
    s = p.start("Plan the repair.", TOOLS, "event 42")
    turn = s.next(None)
    assert [(c.name, c.args) for c in turn.tool_calls] == [("search_parts", {"part_code": "6205-2RS"})]
    turn2 = s.next([ToolResult(turn.tool_calls[0], {"options": [{"price_inr": 1180}]})])
    assert turn2.tool_calls == [] and turn2.text == "plan submitted"
    # every call: our key header, the agent id, a fresh session, and the whole conversation in the message
    first, second = seen
    assert first["headers"]["x-api-key"] == KEY and first["body"]["agent_id"] == "agent123"
    assert first["url"].endswith("/v3/inference/chat/")
    assert first["body"]["session_id"] != second["body"]["session_id"]
    assert "search_parts" in first["body"]["message"] and "Plan the repair." in first["body"]["message"]
    assert '"price_inr": 1180' in second["body"]["message"] and "[tool result: search_parts]" in second["body"]["message"]
    assert p.tokens == 200


@pytest.mark.parametrize("raw", [
    '```json\n{"tool_calls": [{"name": "search_parts", "arguments": {"part_code": "X"}}]}\n```',
    'Sure! {"tool_calls": [{"name": "search_parts", "arguments": "{\\"part_code\\": \\"X\\"}"}]}',
])
def test_fences_prose_and_string_arguments_are_tolerated(raw):
    turn = provider([raw]).start("t", TOOLS, "u").next(None)
    assert turn.tool_calls[0].name == "search_parts" and turn.tool_calls[0].args == {"part_code": "X"}


def test_not_json_is_plain_text_and_bad_arguments_are_flagged():
    t1 = provider(["I cannot help with that."]).start("t", TOOLS, "u").next(None)
    assert t1.tool_calls == [] and "cannot" in t1.text
    t2 = provider(['{"tool_calls": [{"name": "search_parts", "arguments": "not json"}]}']).start("t", TOOLS, "u").next(None)
    assert t2.tool_calls[0].args is None  # the planner reports it to the model as bad arguments


def test_a_busy_lyzr_is_retried_once_then_falls_back():
    assert provider([503, '{"done": "ok"}']).start("t", TOOLS, "u").next(None).text == "ok"
    with pytest.raises(ProviderError) as e:
        provider([503, 503]).start("t", TOOLS, "u").next(None)
    assert "503" in str(e.value) and KEY not in str(e.value)


def test_out_of_credits_is_a_provider_error_not_a_crash():
    with pytest.raises(ProviderError) as e:
        provider([402]).start("t", TOOLS, "u").next(None)
    assert "402" in str(e.value) and KEY not in str(e.value)


def test_lyzr_is_first_when_configured(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "lyzr_api_key", KEY)
    monkeypatch.setattr(s, "lyzr_agent_id", "agent123")
    monkeypatch.setattr(s, "groq_api_key", "g")
    monkeypatch.setattr(s, "agent_providers", "lyzr,groq,gemini")
    names = [p.name for p in default_providers()]
    assert names[0].startswith("lyzr:") and any(n.startswith("groq:") for n in names)
    monkeypatch.setattr(s, "lyzr_agent_id", "")
    assert not any(p.name.startswith("lyzr:") for p in default_providers())  # no agent id → skipped
