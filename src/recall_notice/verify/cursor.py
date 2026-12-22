import json
import re

import psycopg

from ..lessons import Statement

AUDIT_READ = re.compile(r"^[( ]*(?:SELECT|WITH)\b.*\bFROM (?:\w+\.)?AUDIT_EVENTS\b")
REFERENCE = """SELECT event_id, tenant_id, occurred_at, actor, action, detail FROM audit_events
WHERE tenant_id = $1 AND occurred_at <= $2 AND (occurred_at < $2 OR event_id < $3)
ORDER BY occurred_at DESC, event_id DESC LIMIT 500"""
PAGE = 500
DEPTHS = (2000, 50000)


def reads_audit(statements: list[Statement]) -> bool:
    return any(AUDIT_READ.search(s.normalized) for s in statements)


def _statement(sql: str) -> str | None:
    stmts = [s.strip() for s in re.sub(r"--[^\n]*", "", sql).split(";") if s.strip()]
    return next((s for s in stmts if re.search(r'\bFROM\s+(?:"?\w+"?\s*\.\s*)?"?audit_events\b', s, re.I)), None)


def cursor_at(c: psycopg.Connection, tenant: int, depth: int):
    return c.execute("SELECT occurred_at, event_id FROM audit_events WHERE tenant_id = %s "
                     "ORDER BY occurred_at DESC, event_id DESC OFFSET %s LIMIT 1", (tenant, depth)).fetchone()


def _walk(node: dict, acc: dict):
    rows = node.get("Actual Rows", 0) * node.get("Actual Loops", 1)
    removed = node.get("Rows Removed by Index Recheck", 0) + node.get("Rows Removed by Filter", 0)
    if "Scan" in node.get("Node Type", ""):
        acc["scan_rows"] += rows + removed
        acc["shared_hit"] += node.get("Shared Hit Blocks", 0) + node.get("Shared Read Blocks", 0)
        acc["scan_nodes"].append(node.get("Node Type"))
    for k in ("Storage Table Rows Scanned", "Storage Index Rows Scanned"):
        acc["storage_rows"] += node.get(k, 0)
    for child in node.get("Plans", []):
        _walk(child, acc)


PARAM_TYPES = ("int", "timestamptz", "bigint", "int")


def explain(conn: psycopg.Connection, engine: str, stmt: str, args) -> dict:
    n = max([3] + [int(x) for x in re.findall(r"\$(\d+)", stmt)])
    if n > len(PARAM_TYPES):
        raise ValueError(f"statement uses ${n}; the cursor verifier binds $1..$4")
    args = tuple(args) + (PAGE,) * (n - len(args))
    marks = ", ".join(["%s"] * n)
    c = psycopg.ClientCursor(conn)
    c.execute("DEALLOCATE ALL")
    c.execute(f"PREPARE q({', '.join(PARAM_TYPES[:n])}) AS {stmt}")
    opts = "ANALYZE, DIST, FORMAT JSON" if engine == "yugabytedb" else "ANALYZE, BUFFERS, FORMAT JSON"
    plan = c.execute(f"EXPLAIN ({opts}) EXECUTE q({marks})", args).fetchone()[0]
    plan = plan if isinstance(plan, list) else json.loads(plan)
    top = plan[0]
    acc = {"scan_rows": 0, "shared_hit": 0, "storage_rows": 0, "scan_nodes": []}
    _walk(top["Plan"], acc)
    ids = [r[0] for r in c.execute(f"EXECUTE q({marks})", args).fetchall()]
    out = {"execution_ms": round(top.get("Execution Time", 0), 3), "returned": len(ids), "ids_head": ids[:3],
           "scan_nodes": acc["scan_nodes"]}
    if engine == "yugabytedb":
        out["rows_scanned"] = int(top.get("Storage Rows Scanned", acc["storage_rows"]))
        out["read_requests"] = int(top.get("Storage Read Requests", 0))
    else:
        out["rows_scanned"] = int(acc["scan_rows"])
        out["buffers"] = int(acc["shared_hit"])
    out["_ids"] = ids
    return out


def verify(conn: psycopg.Connection, engine: str, sql: str, tenant: int = 7, depths=DEPTHS, runs: int = 3) -> tuple[str, dict, dict]:
    stmt = _statement(sql or "")
    if stmt is None:
        return "not_applicable", {"reason": "submitted SQL does not page audit_events"}, {}
    cases = {}
    ok = True
    for depth in depths:
        ck = cursor_at(conn, tenant, depth)
        args = (tenant, ck[0], ck[1])
        ref = explain(conn, engine, REFERENCE, args)
        samples = [explain(conn, engine, stmt, args) for _ in range(runs)]
        cand = sorted(samples, key=lambda s: s["execution_ms"])[len(samples) // 2]
        same = cand.pop("_ids") == ref.pop("_ids")
        for s in samples:
            s.pop("_ids", None)
        bound = 2 * PAGE + 10
        passed = same and cand["rows_scanned"] <= bound
        ok = ok and passed
        cases[f"depth_{depth}"] = {"cursor": [str(ck[0]), ck[1]], "candidate": cand, "reference": ref,
                                   "same_result": same, "rows_scanned_bound": bound, "pass": passed}
    params = {"tenant": tenant, "page": PAGE, "depths": list(depths), "runs": runs, "statement": stmt}
    return ("pass" if ok else "fail"), cases, params
