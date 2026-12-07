import psycopg

from .lessons import CATALOG, usage_test
from .verify import contention, cursor

WEBHOOK_CLASS = "7701"
EMAIL_CLASS = "7707"


def engine_version(dsn: str) -> str:
    with psycopg.connect(dsn) as c:
        return c.execute("SELECT version()").fetchone()[0].split(" on ")[0]


def run_verifier(name: str, sql: str | None, yb_dsn: str) -> tuple[str, dict, dict]:
    if name == "relay_contention":
        outcome, metrics, params = contention.verify_decision(yb_dsn, sql or "")
        design = contention.classify(sql or "")
        if outcome == "pass" and design is not None and design.kind == "lease":
            if design.table == "webhook_outbox":
                other, cross = EMAIL_CLASS, contention.cross_relay(yb_dsn, EMAIL_CLASS, design.lease_class)
            else:
                other, cross = WEBHOOK_CLASS, contention.cross_relay(yb_dsn, design.lease_class, WEBHOOK_CLASS)
            busy = sum(r["lease_busy_skips"] for r in cross["relays"])
            metrics = {**metrics, "cross_relay": {"other_relay_class": other, "lease_busy_skips": busy,
                                                  "distinct_rows_per_s_total": cross["distinct_rows_per_s_total"],
                                                  "wall_s": cross["wall_s"]}}
            params = {**params, "cross_relay_other_class": other}
            if busy:
                outcome = "fail"
        return outcome, metrics, params
    if name == "cursor_depth":
        with psycopg.connect(yb_dsn, autocommit=True) as c:
            return cursor.verify(c, "yugabytedb", sql or "")
    raise ValueError(f"unknown verifier {name}")


def summarize(verifier: str, outcome: str, metrics: dict) -> str:
    if outcome == "not_applicable":
        return metrics.get("reason", "not applicable")
    if verifier == "relay_contention":
        r2 = max((r["claim_ms_max"] or 0) for r in metrics["relays"])
        line = (f"2 relays on tenant 7: {metrics['duplicate_sends']} duplicate sends, "
                f"{metrics['rows_lost_behind_checkpoint']} lost, longest claim wait {r2 / 1000:.2f} s")
        if "cross_relay" in metrics:
            line += f"; webhook relay turned away {metrics['cross_relay']['lease_busy_skips']} times"
        return line
    deep = metrics.get("depth_50000", {}).get("candidate", {})
    n = deep.get("read_requests")
    return (f"YugabyteDB, cursor 50,000 rows deep: {deep.get('rows_scanned')} rows scanned in "
            f"{n} read request{'' if n == 1 else 's'} for a 500-row page")


def decide(original: str, relied: bool, outcome: str) -> str:
    if original != "approve":
        return original
    return "hold" if outcome == "fail" else "approve"


def sweep(store, recall_id: int, yb_dsn: str, only: set[str] | None = None) -> list[dict]:
    rc = store.recall(recall_id)
    key = rc["lesson_key"]
    lesson = store.lesson(key)
    spec = CATALOG[key]
    corrected = {r["corrected_memory_hash"] for r in store.rows(
        "SELECT corrected_memory_hash FROM recalls WHERE lesson_key = %s", (key,)) if r["corrected_memory_hash"]}
    version = engine_version(yb_dsn)
    out = []
    for d in store.decisions_retrieving(key, str(lesson["meko_memory_id"])):
        if only and d["decision_id"] not in only:
            continue
        usage = usage_test(key, d["candidate_sql"])
        seen = (d.get("memory_hash_seen") or {}).get(key) or {}
        read_corrected = seen.get("hash") in corrected
        outcome, metrics, params = run_verifier(spec.verifier, d["candidate_sql"], yb_dsn)
        vid = store.insert_verification({"recall_id": recall_id, "decision_id": d["decision_id"], "verifier": spec.verifier,
                                         "scenario": rc["premise_change"], "engine": "yugabytedb", "engine_version": version,
                                         "params": params, "metrics": metrics, "outcome": outcome})
        new = decide(d["original_verdict"], usage.relied, outcome)
        evidence = {"usage": {"relied": usage.relied, "test": usage.test, "reason": usage.reason,
                              "matched": list(usage.matched), "blocked_by": list(usage.blocked_by)},
                    "verifier": spec.verifier, "outcome": outcome, "summary": summarize(spec.verifier, outcome, metrics),
                    "best_rank": d.get("best_rank"), "via_text_only": bool(d.get("via_text")) and not seen,
                    "hash_seen": seen.get("hash"), "rank_seen": seen.get("rank")}
        store.record_rerun(recall_id, d["decision_id"], usage.relied, evidence, d["original_verdict"], new, vid,
                           read_corrected, key)
        out.append({"decision_id": d["decision_id"], "relied": usage.relied, "outcome": outcome, "old": d["original_verdict"],
                    "new": new, "read_corrected": read_corrected, "summary": evidence["summary"]})
    return out
