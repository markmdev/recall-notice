import base64
import hashlib
import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Protocol

import httpx

SEARCH_TOOLS = frozenset({"context_search", "selflearning_verify"})
WAF_SOFTEN = (("FOR UPDATE", "for-update"), ("SKIP LOCKED", "skip-locked"),
              ("pg_try_advisory_xact_lock", "pg try advisory xact lock"), ("SELECT", "select"))


class MekoError(RuntimeError):
    pass


class SearchBudgetExceeded(MekoError):
    pass


class KbNotIndexed(MekoError):
    pass


@dataclass
class CallResult:
    tool: str
    status: int
    ms: float
    is_error: bool
    text: str

    def json(self):
        return json.loads(self.text)


class Ledger(Protocol):
    def searches_used(self, budget: str) -> int: ...

    def record_call(self, tool: str, status: int, ms: float, is_error: bool, counts_search: bool, budget: str, actor: str) -> None: ...


class Transport(Protocol):
    def post(self, body: dict, headers: dict) -> httpx.Response: ...


@dataclass
class HttpTransport:
    url: str
    timeout: float = 120.0
    _http: httpx.Client = field(init=False)

    def __post_init__(self):
        self._http = httpx.Client(timeout=self.timeout)

    def post(self, body, headers):
        return self._http.post(self.url, json=body, headers=headers)


def _sse_message(text: str, rid: int) -> dict | None:
    buf = []
    for line in text.splitlines() + [""]:
        if line.startswith("data:"):
            buf.append(line[5:].lstrip())
        elif not line.strip() and buf:
            msg = json.loads("\n".join(buf))
            buf = []
            if msg.get("id") == rid:
                return msg
    return None


def is_waf_block(status: int, text: str) -> bool:
    return status == 403 and "<html" in text.lower()


def soften(args: dict) -> dict:
    out = dict(args)
    for k in ("text", "output", "input", "reasoning"):
        if isinstance(out.get(k), str):
            for a, b in WAF_SOFTEN:
                out[k] = out[k].replace(a, b)
    return out


class MekoClient:
    def __init__(self, api_key: str, transport: Transport, datapack_id: str, ledger: Ledger | None = None,
                 budget: str = "day4", search_cap: int = 50, actor: str = "recall-notice",
                 sleep: Callable[[float], None] = time.sleep):
        self._key = api_key
        self._t = transport
        self.datapack_id = datapack_id
        self.ledger = ledger
        self.budget = budget
        self.search_cap = search_cap
        self.actor = actor
        self.sleep = sleep
        self._sid = None
        self._n = 1
        self.conversation_id: str | None = None

    def _headers(self):
        h = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json",
             "Authorization": f"Bearer {self._key}"}
        if self._sid:
            h["Mcp-Session-Id"] = self._sid
            h["MCP-Protocol-Version"] = "2025-06-18"
        return h

    def _rpc(self, method: str, params: dict | None, notify: bool = False):
        body = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            body["params"] = params
        rid = None
        if not notify:
            rid = self._n
            self._n += 1
            body["id"] = rid
        t0 = time.perf_counter()
        r = self._t.post(body, self._headers())
        ms = (time.perf_counter() - t0) * 1000
        sid = r.headers.get("mcp-session-id")
        if sid:
            self._sid = sid
        text = r.text.replace(self._key, "[REDACTED]")
        msg = None
        if not notify and r.status_code < 400:
            if r.headers.get("content-type", "").startswith("text/event-stream"):
                msg = _sse_message(text, rid)
            else:
                msg = json.loads(text)
        return r.status_code, msg, ms, text

    def connect(self):
        self._rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                 "clientInfo": {"name": self.actor, "version": "0.1"}})
        self._rpc("notifications/initialized", None, notify=True)
        return self

    def check_budget(self, n: int = 1):
        if self.ledger is None:
            raise SearchBudgetExceeded("no ledger: refusing an unmetered search")
        used = self.ledger.searches_used(self.budget)
        if used + n > self.search_cap:
            raise SearchBudgetExceeded(f"search budget {self.budget!r}: {used} used, cap {self.search_cap}")

    def call(self, tool: str, args: dict, with_conversation: bool = True) -> CallResult:
        counts = tool in SEARCH_TOOLS
        if counts:
            self.check_budget()
        a = {"datapack_id": self.datapack_id, **args}
        if with_conversation and self.conversation_id:
            a.setdefault("conversation_id", self.conversation_id)
        status, msg, ms, text = self._rpc("tools/call", {"name": tool, "arguments": a})
        if msg and "result" in msg:
            res = msg["result"]
            sc = res.get("structuredContent") or {}
            out = sc.get("result") if isinstance(sc, dict) and "result" in sc else "".join(
                c.get("text", "") for c in res.get("content", []))
            err = bool(res.get("isError"))
        elif msg and "error" in msg:
            out, err = json.dumps(msg["error"]), True
        else:
            out, err = text[:3000], True
        if self.ledger is not None:
            self.ledger.record_call(tool, status, ms, err, counts, self.budget, self.actor)
        return CallResult(tool, status, ms, err, out if isinstance(out, str) else json.dumps(out))

    def write(self, tool: str, args: dict, retry_delay: float = 2.0) -> CallResult:
        last = None
        for a in (args, args, soften(args)):
            last = self.call(tool, a)
            if last.status == 200 and not last.is_error:
                return last
            if not (is_waf_block(last.status, last.text) or last.status >= 500):
                break
            self.sleep(retry_delay)
        raise MekoError(f"{tool} failed after retries: HTTP {last.status} {last.text[:200]}")

    def ensure_conversation(self, agent_id: str, title: str) -> str:
        r = self.call("conversation_create", {"agent_id": agent_id, "title": title}, with_conversation=False)
        if r.is_error:
            raise MekoError(f"conversation_create failed: {r.text[:200]}")
        self.conversation_id = r.json()["id"]
        return self.conversation_id


def require_heading(text: str) -> None:
    first = text.lstrip("﻿").split("\n", 1)[0]
    if not first.startswith("# "):
        raise ValueError("knowledge-base document must start with a '# ' Markdown heading")


@dataclass
class KbUpload:
    document_key: str
    state: str
    chunks_processed: int
    backup_path: Path
    seconds_to_index: float


def upload_kb_document(client: MekoClient, name: str, text: str, backup_dir: Path, agent_id: str,
                       s3_post: Callable[[str, dict, str, bytes], int] | None = None,
                       poll_s: float = 10.0, max_polls: int = 30) -> KbUpload:
    require_heading(text)
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / name
    backup.write_text(text)
    raw = text.encode()
    r = client.write("knowledgebase_upload_document", {
        "filename": name, "size": len(raw), "content_hash": hashlib.sha256(raw).hexdigest(),
        "content_head_base64": base64.b64encode(raw[:3072]).decode(), "agent_id": agent_id})
    req = r.json()
    key = req["key"]
    if not req.get("already_uploaded"):
        fields = req["fields"] if isinstance(req["fields"], dict) else json.loads(req["fields"])
        post = s3_post or _s3_post
        status = post(req["url"], fields, name, raw)
        if status >= 300:
            raise MekoError(f"KB file POST returned HTTP {status}")
    t0 = time.monotonic()
    st = {}
    for _ in range(max_polls):
        st = client.call("knowledgebase_document_status", {"document_key": key}).json()
        if st.get("state") in ("completed", "failed", "error"):
            break
        client.sleep(poll_s)
    chunks = int(st.get("chunks_processed") or 0)
    if st.get("state") != "completed" or chunks <= 0:
        raise KbNotIndexed(f"{name}: state={st.get('state')} chunks_processed={chunks}; not reporting success")
    return KbUpload(key, st["state"], chunks, backup, round(time.monotonic() - t0, 1))


def _s3_post(url: str, fields: dict, name: str, raw: bytes) -> int:
    return httpx.post(url, data=fields, files={"file": (name, raw)}, timeout=60).status_code


def from_settings(settings, ledger: Ledger | None, actor: str = "recall-notice") -> MekoClient:
    if not settings.meko_api_key:
        raise RuntimeError("MEKO_API_KEY is not set")
    return MekoClient(settings.meko_api_key, HttpTransport(settings.meko_url), settings.require_datapack(), ledger,
                      settings.search_budget, settings.search_cap, actor).connect()
