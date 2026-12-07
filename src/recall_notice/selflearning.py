from dataclasses import dataclass

from .meko import MekoClient, MekoError


@dataclass
class VerifyResult:
    log_id: str | None
    test_prompt_id: str | None
    query: str
    band_before: str | None
    band_after: str | None
    score_before: float | None
    score_after: float | None
    outcome: str
    top_results: list
    raw: dict


def _json(client: MekoClient, tool: str, args: dict) -> dict:
    r = client.call(tool, args)
    if r.is_error:
        raise MekoError(f"{tool}: {r.text[:300]}")
    return r.json()


def status(client: MekoClient, last: str = "14d") -> dict:
    return _json(client, "selflearning_status", {"last": last})


def query_log(client: MekoClient, band: str = "all", last: str = "30d", page: int = 1) -> dict:
    return _json(client, "selflearning_query_log", {"band": band, "last": last, "page": page})


def logged_search_total(client: MekoClient, last: str = "30d") -> int:
    return int(query_log(client, "all", last)["total"])


def shortfalls(client: MekoClient, todo_id: str = "add_context", last: str = "14d", page: int = 1) -> dict:
    return _json(client, "selflearning_shortfalls", {"todo_id": todo_id, "last": last, "page": page})


def find_log_ids(client: MekoClient, needles: list[str], last: str = "30d", max_pages: int = 10) -> dict[str, dict]:
    found: dict[str, dict] = {}
    for page in range(1, max_pages + 1):
        log = query_log(client, "all", last, page)
        for row in log.get("rows", []):
            q = row.get("query", "")
            for n in needles:
                if n not in found and n.lower() in q.lower():
                    found[n] = row
        if not log.get("has_more") or len(found) == len(needles):
            break
    return found


def parse_verify(raw: dict, log_id: str | None) -> VerifyResult:
    before, after = raw.get("before") or {}, raw.get("after") or {}
    return VerifyResult(
        log_id=log_id, test_prompt_id=raw.get("test_prompt_id"), query=raw.get("query", ""),
        band_before=before.get("band"), band_after=after.get("band"),
        score_before=before.get("best_score"), score_after=after.get("best_score"),
        outcome=raw.get("outcome") or ("nothing_added" if raw.get("nothing_added_since_last_run") else "unknown"),
        top_results=raw.get("top_results") or [], raw=raw)


def verify(client: MekoClient, log_id: str | None = None, test_prompt_id: str | None = None) -> VerifyResult:
    if bool(log_id) == bool(test_prompt_id):
        raise ValueError("give exactly one of log_id or test_prompt_id")
    args = {"log_id": log_id} if log_id else {"test_prompt_id": test_prompt_id}
    return parse_verify(_json(client, "selflearning_verify", args), log_id)


def summarize_status(raw: dict) -> dict:
    q = raw.get("quality") or {}
    bands = (raw.get("breakdown") or {}).get("by_band") or {}
    return {"quality_pct": q.get("pct"), "searches": q.get("searches"), "high": bands.get("high"),
            "mid": bands.get("mid"), "low": bands.get("low"), "open_fixes": raw.get("open_fixes") or [],
            "window": raw.get("window")}
