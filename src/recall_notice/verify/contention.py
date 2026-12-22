import re
import statistics
import threading
import time
from dataclasses import dataclass, field

import psycopg

from ..lessons import Statement, sql_statements

SAFE_CLASS_EXPR = re.compile(r"^(?:\d+|hashtext\('[\w.-]+'\))$", re.I)
CLAIM_BUDGET_MS = 20.0


RELAY_TABLES = ("email_outbox", "webhook_outbox")
OUTBOX = re.compile(r"\bFROM (?:\w+\.)?(" + "|".join(RELAY_TABLES) + r")\b", re.I)


@dataclass(frozen=True)
class RelayDesign:
    kind: str
    claim_sql: str
    lease_class: str | None = None
    table: str = "email_outbox"
    lease_sql: str | None = None

    @property
    def skip_locked(self) -> bool:
        return any("SKIP LOCKED" in s.normalized for s in sql_statements(self.claim_sql))


def _statements(sql: str) -> list[str]:
    return [statement.source for statement in sql_statements(sql)]


def classify(sql: str | list[Statement]) -> RelayDesign | None:
    statements = sql_statements(sql) if isinstance(sql, str) else sql
    design = None
    for statement in statements:
        match = OUTBOX.search(statement.normalized)
        if not match or not re.search(r"\bFOR UPDATE\b", statement.normalized):
            continue
        claim, table, lease = statement.source, match[1].lower(), statement.lease
        if lease:
            expr = lease.expression
            if expr is None or not SAFE_CLASS_EXPR.fullmatch(expr):
                return RelayDesign("lease_unparsed", claim, expr, table, lease.sql)
            design = design or RelayDesign("lease", claim, expr, table, lease.sql)
        elif "SKIP LOCKED" in statement.normalized:
            design = design or RelayDesign("skip_locked", claim, None, table)
        elif not design or design.kind != "plain":
            design = RelayDesign("plain", claim, None, table)
    return design


def unevaluable_lease(sql: str | list[Statement]) -> str | None:
    design = classify(sql)
    if design is None or design.kind != "lease_unparsed":
        return None
    if design.lease_class is None:
        return (f"unsupported lease expression {design.lease_sql!r}: the lab runs a lease class with $1 as the tenant key; "
                "a reviewer must rewrite it before this can run")
    return f"lease key left as {design.lease_class!r}; a reviewer must pick it before this can run"


@dataclass
class RelaySpec:
    name: str
    table: str
    design: RelayDesign
    tenants: list[int]
    batches: int
    send_s: float
    start_delay: float
    log: list = field(default_factory=list)


def seed_checkpoints(c: psycopg.Connection, relays: list[RelaySpec], depth: int = 20000):
    c.execute("CREATE TABLE IF NOT EXISTS relay_state (relay_table text, tenant_id int, ck_ts timestamptz NOT NULL, "
              "ck_id bigint NOT NULL, PRIMARY KEY (relay_table, tenant_id))")
    c.execute("TRUNCATE relay_state")
    start = {}
    for table in sorted({r.table for r in relays}):
        for t in sorted({t for r in relays if r.table == table for t in r.tenants}):
            row = c.execute(f"SELECT enqueued_at, msg_id FROM {table} WHERE tenant_id = %s ORDER BY enqueued_at, msg_id "
                            f"OFFSET %s LIMIT 1", (t, depth)).fetchone()
            c.execute("INSERT INTO relay_state VALUES (%s,%s,%s,%s)", (table, t, row[0], row[1]))
            start[(table, t)] = (row[0], row[1])
    return start


CHECKPOINT_LOOKUP = ("SELECT enqueued_at, msg_id FROM (SELECT enqueued_at, msg_id FROM {table} WHERE tenant_id = %s "
                     "AND enqueued_at >= %s AND (enqueued_at > %s OR msg_id > %s) ORDER BY enqueued_at, msg_id LIMIT 2000) s "
                     "WHERE msg_id = ANY(%s) ORDER BY enqueued_at DESC, msg_id DESC LIMIT 1")


def _relay(dsn: str, spec: RelaySpec):
    try:
        _relay_loop(dsn, spec)
    except Exception as e:
        spec.log.append({"event": "error", "tenant": None, "error": f"relay crashed: {type(e).__name__}: {str(e).strip()[:160]}"})


def _relay_loop(dsn: str, spec: RelaySpec):
    c = psycopg.connect(dsn, autocommit=True, cursor_factory=psycopg.ClientCursor)
    c.execute(f"PREPARE claim(int, timestamptz, bigint) AS {spec.design.claim_sql}")
    time.sleep(spec.start_delay)
    done = i = 0
    while done < spec.batches:
        tenant = spec.tenants[i % len(spec.tenants)]
        i += 1
        c.execute("BEGIN")
        if spec.design.kind == "lease":
            t0 = time.perf_counter()
            got = c.execute(f"SELECT pg_try_advisory_xact_lock({spec.design.lease_class}, %s)", (tenant,)).fetchone()[0]
            if not got:
                c.execute("ROLLBACK")
                spec.log.append({"event": "lease_busy", "tenant": tenant, "ms": (time.perf_counter() - t0) * 1000})
                time.sleep(0.005)
                continue
        ck_ts, ck_id = c.execute("SELECT ck_ts, ck_id FROM relay_state WHERE relay_table = %s AND tenant_id = %s",
                                 (spec.table, tenant)).fetchone()
        t0 = time.perf_counter()
        try:
            rows = c.execute("EXECUTE claim(%s, %s, %s)", (tenant, ck_ts, ck_id)).fetchall()
        except psycopg.Error as e:
            c.execute("ROLLBACK")
            spec.log.append({"event": "error", "tenant": tenant, "error": f"{type(e).__name__}: {str(e).strip()[:160]}"})
            done += 1
            continue
        claim_ms = (time.perf_counter() - t0) * 1000
        ids = [r[0] for r in rows]
        if not ids:
            c.execute("COMMIT")
            done += 1
            continue
        last = c.execute(CHECKPOINT_LOOKUP.format(table=spec.table), (tenant, ck_ts, ck_ts, ck_id, ids)).fetchone()
        time.sleep(spec.send_s)
        c.execute("UPDATE relay_state SET ck_ts = %s, ck_id = %s WHERE relay_table = %s AND tenant_id = %s",
                  (last[0], last[1], spec.table, tenant))
        c.execute("COMMIT")
        spec.log.append({"event": "batch", "tenant": tenant, "claim_ms": claim_ms, "ids": ids})
        done += 1
    c.close()


HARNESS_LOCK = (9999, 1)


def run(dsn: str, relays: list[RelaySpec]) -> dict:
    guard = psycopg.connect(dsn, autocommit=True)
    guard.execute("SELECT pg_advisory_lock(%s, %s)", HARNESS_LOCK)
    try:
        return _run(dsn, relays)
    finally:
        guard.close()


def _run(dsn: str, relays: list[RelaySpec]) -> dict:
    c = psycopg.connect(dsn, autocommit=True)
    start = seed_checkpoints(c, relays)
    threads = [threading.Thread(target=_relay, args=(dsn, r)) for r in relays]
    t0 = time.time()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    wall = time.time() - t0
    out = {"wall_s": round(wall, 2), "relays": []}
    total_dupes = total_lost = 0
    for table in sorted({r.table for r in relays}):
        group = [r for r in relays if r.table == table]
        sent = [i for r in group for e in r.log if e["event"] == "batch" for i in e["ids"]]
        lost = 0
        for t in sorted({t for r in group for t in r.tenants}):
            s_ts, s_id = start[(table, t)]
            e_ts, e_id = c.execute("SELECT ck_ts, ck_id FROM relay_state WHERE relay_table = %s AND tenant_id = %s",
                                   (table, t)).fetchone()
            in_range = {row[0] for row in c.execute(
                f"SELECT msg_id FROM {table} WHERE tenant_id = %s AND (enqueued_at, msg_id) > (%s, %s) "
                f"AND (enqueued_at, msg_id) <= (%s, %s)", (t, s_ts, s_id, e_ts, e_id))}
            lost += len(in_range - set(sent))
        total_dupes += len(sent) - len(set(sent))
        total_lost += lost
        for r in group:
            batches = [e for e in r.log if e["event"] == "batch"]
            claims = sorted(e["claim_ms"] for e in batches)
            out["relays"].append({
                "name": r.name, "batches_expected": r.batches, "table": table, "design": r.design.kind, "lease_class": r.design.lease_class,
                "batches": len(batches), "rows_sent": sum(len(e["ids"]) for e in batches),
                "claim_ms_p50": round(statistics.median(claims), 2) if claims else None,
                "claim_ms_max": round(max(claims), 1) if claims else None,
                "claims_over_budget": sum(1 for x in claims if x > CLAIM_BUDGET_MS),
                "lease_busy_skips": sum(1 for e in r.log if e["event"] == "lease_busy"),
                "errors": [e["error"] for e in r.log if e["event"] == "error"]})
        out.setdefault("tables", {})[table] = {"rows_sent": len(sent), "distinct_rows_sent": len(set(sent)),
                                               "duplicate_sends": len(sent) - len(set(sent)), "rows_lost_behind_checkpoint": lost,
                                               "distinct_rows_per_s": round(len(set(sent)) / wall, 1)}
    c.close()
    out["duplicate_sends"] = total_dupes
    out["rows_lost_behind_checkpoint"] = total_lost
    out["claims_over_budget"] = sum(r["claims_over_budget"] for r in out["relays"])
    out["errors"] = sum(len(r["errors"]) for r in out["relays"])
    return out


def verdict(metrics: dict) -> str:
    short = any(r["batches"] < r["batches_expected"] for r in metrics["relays"])
    bad = metrics["duplicate_sends"] or metrics["rows_lost_behind_checkpoint"] or metrics["errors"] or short
    over = metrics["claims_over_budget"] > len(metrics["relays"])
    return "fail" if bad or over else "pass"


def verify_decision(dsn: str, sql: str, tenant: int = 7, batches: int = 3, send_s: float = 1.0,
                    relays_n: int = 2) -> tuple[str, dict, dict]:
    design = classify(sql)
    if design is None:
        return "not_applicable", {"reason": "submitted SQL takes no row locks on a relay outbox: competing relays cannot double-claim it"}, {}
    if design.kind == "lease_unparsed":
        return "not_applicable", {"reason": f"lease class expression {design.lease_class or design.lease_sql!r} is not one the lab can evaluate"}, {}
    relays = [RelaySpec(f"relay-{k + 1}", design.table, design, [tenant], batches, send_s, 0.05 * k) for k in range(relays_n)]
    metrics = run(dsn, relays)
    params = {"relays": relays_n, "table": design.table, "tenant": tenant, "batches_per_relay": batches, "send_s": send_s,
              "design": design.kind, "lease_class": design.lease_class, "claim_budget_ms": CLAIM_BUDGET_MS}
    return verdict(metrics), metrics, params


REFERENCE_CLAIM = ("SELECT msg_id, template, to_addr, payload FROM {table} WHERE tenant_id = $1 AND enqueued_at >= $2 "
                   "AND (enqueued_at > $2 OR msg_id > $3) ORDER BY enqueued_at, msg_id LIMIT 100 FOR UPDATE")


def cross_relay(dsn: str, email_class: str, webhook_class: str, tenant: int = 7, batches: int = 3, send_s: float = 1.0) -> dict:
    relays = [
        RelaySpec("email-relay", "email_outbox", RelayDesign("lease", REFERENCE_CLAIM.format(table="email_outbox"), email_class),
                  [tenant], batches, send_s, 0.0),
        RelaySpec("webhook-relay", "webhook_outbox", RelayDesign("lease", REFERENCE_CLAIM.format(table="webhook_outbox"), webhook_class),
                  [tenant], batches, send_s, 0.05),
    ]
    m = run(dsn, relays)
    m["distinct_rows_per_s_total"] = round(sum(t["distinct_rows_sent"] for t in m["tables"].values()) / m["wall_s"], 1)
    return m
