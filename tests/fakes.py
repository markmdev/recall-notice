import json

import httpx

from recall_notice.meko import MekoClient


class Ledger:
    def __init__(self, used: int = 0):
        self.used = used
        self.calls = []

    def searches_used(self, budget):
        return self.used

    def record_call(self, tool, status, ms, is_error, counts_search, budget, actor):
        self.calls.append(tool)
        if counts_search:
            self.used += 1


class ScriptedTransport:
    def __init__(self, handler):
        self.handler = handler
        self.bodies = []

    def post(self, body, headers):
        self.bodies.append(body)
        status, payload = self.handler(body)
        if isinstance(payload, str):
            return httpx.Response(status, text=payload, headers={"content-type": "text/html"})
        return httpx.Response(status, json=payload)


def tool_ok(result, rid=1):
    text = result if isinstance(result, str) else json.dumps(result)
    return {"jsonrpc": "2.0", "id": rid, "result": {"structuredContent": {"result": text}, "isError": False}}


def tool_err(text, rid=1):
    return {"jsonrpc": "2.0", "id": rid, "result": {"structuredContent": {"result": text}, "isError": True}}


def client(handler, ledger=None, cap=50):
    t = ScriptedTransport(handler)
    return MekoClient("sk-test-key-0000", t, "dp-1", ledger if ledger is not None else Ledger(), "test", cap,
                      sleep=lambda s: None), t
