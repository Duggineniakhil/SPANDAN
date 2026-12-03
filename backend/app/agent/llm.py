"""Provider-neutral chat-with-tools wrapper for Lyzr, Groq and Gemini (order set by AGENT_PROVIDERS).

The planner only sees `ToolCall` / `Turn` / `ToolResult`; each provider keeps its own message
history in its native format. Any API/network failure is raised as `ProviderError` so the
planner can switch to the next provider.
"""
import json
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Protocol

from app.config import get_settings


@dataclass
class ToolCall:
    id: str
    name: str
    args: dict | None  # None when the model produced invalid JSON


@dataclass
class Turn:
    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    refused: bool = False


@dataclass
class ToolResult:
    call: ToolCall
    content: dict
    is_error: bool = False


@dataclass(frozen=True)
class ToolDef:
    name: str
    description: str
    schema: dict


class ProviderError(Exception):
    pass


class Session(Protocol):
    def next(self, results: list[ToolResult] | None, user_text: str | None = None) -> Turn: ...


class Provider(Protocol):
    name: str

    def start(self, system: str, tools: list[ToolDef], user: str) -> Session: ...


# ---------------- Gemini ----------------

class GeminiProvider:
    def __init__(self, api_key: str, model: str, timeout_s: float = 30):
        from google import genai
        from google.genai import types

        self.name = f"gemini:{model}"
        self.model = model
        # Without a timeout an overloaded model can hang and block the fallback.
        self.client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=int(timeout_s * 1000)))

    def start(self, system: str, tools: list[ToolDef], user: str) -> "GeminiSession":
        return GeminiSession(self, system, tools, user)


class GeminiSession:
    def __init__(self, provider: GeminiProvider, system: str, tools: list[ToolDef], user: str):
        from google.genai import types

        self.types = types
        self.p = provider
        self.config = types.GenerateContentConfig(
            system_instruction=system,
            tools=[types.Tool(function_declarations=[
                types.FunctionDeclaration(name=t.name, description=t.description, parameters_json_schema=t.schema)
                for t in tools
            ])],
            automatic_function_calling=types.AutomaticFunctionCallingConfig(disable=True),
            temperature=0.2,
        )
        self.contents: list[Any] = [types.Content(role="user", parts=[types.Part.from_text(text=user)])]

    def next(self, results: list[ToolResult] | None, user_text: str | None = None) -> Turn:
        from google.genai import errors

        types = self.types
        if results:
            self.contents.append(types.Content(role="user", parts=[
                types.Part(function_response=types.FunctionResponse(
                    id=r.call.id, name=r.call.name,
                    response={"error": r.content} if r.is_error else {"output": r.content},
                )) for r in results
            ]))
        if user_text:
            self.contents.append(types.Content(role="user", parts=[types.Part.from_text(text=user_text)]))
        try:
            resp = self.p.client.models.generate_content(model=self.p.model, contents=self.contents, config=self.config)
        except errors.APIError as e:
            raise ProviderError(f"Gemini API error: {e}") from e
        except Exception as e:  # network errors etc.
            raise ProviderError(f"Gemini request failed: {e}") from e

        if not resp.candidates:
            reason = getattr(resp.prompt_feedback, "block_reason", None)
            return Turn(refused=True, text=f"blocked: {reason}")
        cand = resp.candidates[0]
        if cand.content is not None:
            self.contents.append(cand.content)  # keeps thought signatures for the next turn
        finish = str(cand.finish_reason or "")
        if any(k in finish for k in ("SAFETY", "PROHIBITED", "BLOCKLIST", "SPII")):
            return Turn(refused=True, text=finish)
        calls = [ToolCall(id=fc.id or f"call_{uuid.uuid4().hex[:8]}", name=fc.name, args=dict(fc.args or {}))
                 for fc in (resp.function_calls or [])]
        text = "".join(p.text for p in (cand.content.parts if cand.content and cand.content.parts else []) if getattr(p, "text", None))
        return Turn(text=text, tool_calls=calls)


# ---------------- Groq (OpenAI-style chat completions) ----------------

class GroqProvider:
    def __init__(self, api_key: str, model: str, timeout_s: float = 30):
        from groq import Groq

        self.name = f"groq:{model}"
        self.model = model
        self.client = Groq(api_key=api_key, timeout=timeout_s, max_retries=1)

    def start(self, system: str, tools: list[ToolDef], user: str) -> "GroqSession":
        return GroqSession(self, system, tools, user)


class GroqSession:
    def __init__(self, provider: GroqProvider, system: str, tools: list[ToolDef], user: str):
        self.p = provider
        self.tools = [{"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.schema}}
                      for t in tools]
        self.messages: list[dict] = [{"role": "system", "content": system}, {"role": "user", "content": user}]

    def next(self, results: list[ToolResult] | None, user_text: str | None = None) -> Turn:
        import groq

        for r in results or []:
            self.messages.append({"role": "tool", "tool_call_id": r.call.id,
                                  "content": json.dumps({"error": r.content} if r.is_error else r.content, ensure_ascii=False)})
        if user_text:
            self.messages.append({"role": "user", "content": user_text})
        try:
            resp = self.p.client.chat.completions.create(
                model=self.p.model, messages=self.messages, tools=self.tools, tool_choice="auto", temperature=0.2,
            )
        except groq.APIError as e:
            raise ProviderError(f"Groq API error: {e}") from e
        except Exception as e:
            raise ProviderError(f"Groq request failed: {e}") from e

        msg = resp.choices[0].message
        assistant: dict[str, Any] = {"role": "assistant", "content": msg.content or ""}
        calls: list[ToolCall] = []
        if msg.tool_calls:
            assistant["tool_calls"] = [{"id": tc.id, "type": "function",
                                        "function": {"name": tc.function.name, "arguments": tc.function.arguments}}
                                       for tc in msg.tool_calls]
            for tc in msg.tool_calls:
                try:
                    args = json.loads(tc.function.arguments or "{}")
                except json.JSONDecodeError:
                    args = None
                calls.append(ToolCall(id=tc.id, name=tc.function.name, args=args if isinstance(args, dict) else None))
        self.messages.append(assistant)
        return Turn(text=msg.content or "", tool_calls=calls, refused=resp.choices[0].finish_reason == "content_filter")


# ---------------- Lyzr Agent Studio ----------------
#
# A Lyzr agent is the reasoning engine; the tools run here, behind the plan rules. Lyzr's chat API takes a
# message and returns text, and Lyzr's own tools are called by Lyzr's servers, so tool calling is a small JSON
# protocol instead: every call sends the task, the tool schemas and the conversation so far, and the agent
# (JSON mode) answers {"tool_calls": [...]} or {"done": "..."}. Each call uses a fresh Lyzr session, so the
# conversation lives here and runs don't depend on Lyzr-side memory. The agent is created by scripts/lyzr_setup.py.

_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.I)


def _parse_json_object(text: str) -> dict | None:
    t = _FENCE.sub("", (text or "").strip())
    try:
        obj = json.loads(t)
    except json.JSONDecodeError:
        a, b = t.find("{"), t.rfind("}")
        if a < 0 or b <= a:
            return None
        try:
            obj = json.loads(t[a:b + 1])
        except json.JSONDecodeError:
            return None
    return obj if isinstance(obj, dict) else None


class LyzrProvider:
    RETRY_STATUS = {429, 500, 502, 503, 504}
    used = 0  # tokens used by every LyzrProvider in this process (Lyzr credits are billed by tokens)

    def __init__(self, api_key: str, agent_id: str, base_url: str, timeout_s: float = 30):
        import httpx

        self.name = f"lyzr:{agent_id[:8]}"
        self.agent_id = agent_id
        self.url = base_url.rstrip("/") + "/inference/chat/"
        self.client = httpx.Client(headers={"x-api-key": api_key, "Content-Type": "application/json"}, timeout=timeout_s)
        self.tokens = 0  # total tokens used by this provider object (credits are billed by tokens)

    def start(self, system: str, tools: list[ToolDef], user: str) -> "LyzrSession":
        return LyzrSession(self, system, tools, user)

    def chat(self, message: str) -> str:
        import httpx

        body = {"user_id": "spandan-backend", "agent_id": self.agent_id,
                "session_id": f"{self.agent_id}-{uuid.uuid4().hex[:16]}", "message": message}
        for attempt in (0, 1):
            try:
                r = self.client.post(self.url, json=body)
            except httpx.HTTPError as e:
                if attempt == 0:
                    continue
                raise ProviderError(f"Lyzr request failed: {type(e).__name__}") from e
            if r.status_code in self.RETRY_STATUS and attempt == 0:
                time.sleep(2)
                continue
            if r.status_code != 200:
                raise ProviderError(f"Lyzr API error {r.status_code}: {r.text[:300]}")
            try:
                data = r.json()
            except ValueError as e:
                raise ProviderError("Lyzr returned non-JSON") from e
            n = int(data.get("total_tokens") or 0)
            self.tokens += n
            LyzrProvider.used += n
            return str(data.get("response") or "")
        raise ProviderError("Lyzr request failed")


class LyzrSession:
    def __init__(self, provider: LyzrProvider, system: str, tools: list[ToolDef], user: str):
        self.p = provider
        self.system = system
        self.tools = "\n".join(
            f"- {t.name}: {t.description}\n  arguments (JSON schema): {json.dumps(t.schema, ensure_ascii=False)}" for t in tools)
        self.log: list[str] = [f"[user] {user}"]

    def _message(self) -> str:
        return (f"# TASK AND RULES\n{self.system}\n\n# TOOLS\n{self.tools}\n\n# CONVERSATION SO FAR\n"
                + "\n".join(self.log)
                + '\n\n# YOUR NEXT REPLY\nOne JSON object: {"tool_calls": [{"name": ..., "arguments": {...}}]} '
                  'or {"done": "..."} when finished.\nIf the last tool result is an error (for example a plan rejected by '
                  'the rules), read why, fix it and call again: another option already listed (a cheaper mechanic, '
                  'another dealer, a later slot) often fits. Answer "done" only after the task is complete, or when no '
                  'option in the tool results can satisfy the rules.')

    def next(self, results: list[ToolResult] | None, user_text: str | None = None) -> Turn:
        for r in results or []:
            payload = {"error": r.content} if r.is_error else r.content
            self.log.append(f"[tool result: {r.call.name}] {json.dumps(payload, ensure_ascii=False, default=str)}")
        if user_text:
            self.log.append(f"[user] {user_text}")
        raw = self.p.chat(self._message())
        obj = _parse_json_object(raw)
        if obj is None:
            self.log.append(f"[you] {raw[:2000]}")
            return Turn(text=raw)
        calls: list[ToolCall] = []
        for c in obj.get("tool_calls") or []:
            if not isinstance(c, dict) or not isinstance(c.get("name"), str):
                continue
            args = c.get("arguments", c.get("args"))
            if isinstance(args, str):
                args = _parse_json_object(args)
            calls.append(ToolCall(id=f"call_{uuid.uuid4().hex[:8]}", name=c["name"], args=args if isinstance(args, dict) else None))
        self.log.append(f"[you] {json.dumps(obj, ensure_ascii=False)[:4000]}")
        return Turn(text=str(obj.get("done") or ""), tool_calls=calls)


def default_providers() -> list[Provider]:
    """Providers in the order set by AGENT_PROVIDERS (e.g. "lyzr,groq,gemini"); those without a key are skipped."""
    s = get_settings()
    available: dict[str, Provider] = {}
    if s.lyzr_api_key and s.lyzr_agent_id:
        available["lyzr"] = LyzrProvider(s.lyzr_api_key, s.lyzr_agent_id, s.lyzr_base_url, s.llm_request_timeout_s)
    if s.gemini_api_key:
        available["gemini"] = GeminiProvider(s.gemini_api_key, s.gemini_model, s.llm_request_timeout_s)
    if s.groq_api_key:
        available["groq"] = GroqProvider(s.groq_api_key, s.groq_model, s.llm_request_timeout_s)
    order = [p.strip().lower() for p in s.agent_providers.split(",") if p.strip()]
    return [available[p] for p in order if p in available]
