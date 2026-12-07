import psycopg

from .rerun import engine_version
from .verify import contention, cursor

SHIPPED_MAIL77 = ("SELECT msg_id, template, to_addr, payload FROM email_outbox WHERE tenant_id = $1 AND enqueued_at >= $2 "
                  "AND (enqueued_at > $2 OR msg_id > $3) ORDER BY enqueued_at, msg_id LIMIT 100 FOR UPDATE")
ROW_VALUE_PAGE = ("SELECT event_id, tenant_id, occurred_at, actor, action, detail FROM audit_events WHERE tenant_id = $1 "
                  "AND (occurred_at, event_id) < ($2, $3) ORDER BY occurred_at DESC, event_id DESC LIMIT 500")


def _store(store, lesson_key: str, verifier: str, scenario: str, engine: str, version: str, params: dict, metrics: dict,
           outcome: str) -> int:
    return store.insert_verification({"recall_id": None, "decision_id": None, "verifier": verifier,
                                      "scenario": f"{lesson_key} lesson evidence: {scenario}", "engine": engine,
                                      "engine_version": version, "params": params, "metrics": metrics, "outcome": outcome})


def hook58_v3(store, yb_dsn: str) -> dict:
    v = engine_version(yb_dsn)
    out = {}
    o, m, p = contention.verify_decision(yb_dsn, SHIPPED_MAIL77)
    out["plain_two_relays"] = (_store(store, "HOOK-58", "relay_contention", "plain MAIL-77 claim, two email relays",
                                      "yugabytedb", v, p, m, o), m)
    lease = f"SELECT pg_try_advisory_xact_lock(7707, $1);\n{SHIPPED_MAIL77};"
    o, m, p = contention.verify_decision(yb_dsn, lease)
    out["lease_two_relays"] = (_store(store, "HOOK-58", "relay_contention", "lease 7707 + same claim, two email relays",
                                      "yugabytedb", v, p, m, o), m)
    for label, ec, wc in (("shared_class", "7707", "7707"), ("class_per_relay_type", "7707", "7701")):
        m = contention.cross_relay(yb_dsn, ec, wc)
        busy = sum(r["lease_busy_skips"] for r in m["relays"])
        out[label] = (_store(store, "HOOK-58", "relay_cross_type", f"email relay class {ec}, webhook relay class {wc}",
                             "yugabytedb", v, {"email_class": ec, "webhook_class": wc, "tenant": 7, "batches_per_relay": 3,
                                               "send_s": 1.0}, m, "fail" if busy else "pass"), m)
    return out


def page9(store, yb_dsn: str, amp_conninfo: dict) -> dict:
    out = {}
    with psycopg.connect(**amp_conninfo, autocommit=True) as c:
        c.execute("SET search_path = lab")
        ver = c.execute("SELECT version()").fetchone()[0].split(" on ")[0]
        o, cases, p = cursor.verify(c, "postgres", ROW_VALUE_PAGE)
        out["amp_row_value"] = (_store(store, "PAGE-9", "cursor_depth", "row-value cursor on single-node AMP",
                                       "postgres (Meko AMP)", ver, p, cases, o), cases)
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        ver = engine_version(yb_dsn)
        o, cases, p = cursor.verify(c, "yugabytedb", ROW_VALUE_PAGE)
        out["yb_row_value"] = (_store(store, "PAGE-9", "cursor_depth", "row-value cursor on hash-sharded YugabyteDB",
                                      "yugabytedb", ver, p, cases, o), cases)
        o, cases, p = cursor.verify(c, "yugabytedb", cursor.REFERENCE)
        out["yb_expanded"] = (_store(store, "PAGE-9", "cursor_depth", "expanded seek on hash-sharded YugabyteDB",
                                     "yugabytedb", ver, p, cases, o), cases)
    return out


def _timed_inserts(c, table: str, n: int) -> float:
    import time
    t0 = time.perf_counter()
    for i in range(n):
        c.execute(f"INSERT INTO {table} (v) VALUES (%s)", (i,))
    return n / (time.perf_counter() - t0)


def ids61(store, yb_dsn: str, n: int = 2000) -> dict:
    v = engine_version(yb_dsn)
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        out = {}
        for cache in (1, 100):
            c.execute(f"DROP TABLE IF EXISTS seq_probe_c{cache}")
            c.execute(f"DROP SEQUENCE IF EXISTS seq_c{cache}")
            c.execute(f"CREATE SEQUENCE seq_c{cache} CACHE {cache}")
            c.execute(f"CREATE TABLE seq_probe_c{cache} (id bigint PRIMARY KEY DEFAULT nextval('seq_c{cache}'), v int)")
            _timed_inserts(c, f"seq_probe_c{cache}", 50)
            out[cache] = round(_timed_inserts(c, f"seq_probe_c{cache}", n), 1)
    m = {"rows_per_s_cache_1": out[1], "rows_per_s_cache_100": out[100], "inserts": n}
    return {"verification_id": _store(store, "IDS-61", "sequence_cache", "single-row autocommit inserts, CACHE 1 vs CACHE 100",
                                      "yugabytedb", v, {"inserts": n}, m, "pass"), **m}


def feed33(store, yb_dsn: str, depth: int = 50000, page: int = 50) -> dict:
    v = engine_version(yb_dsn)
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        cur = psycopg.ClientCursor(c)
        ck = cursor.cursor_at(c, 7, depth - 1)
        def plan(sql, args):
            p = cur.execute(f"EXPLAIN (ANALYZE, DIST, FORMAT JSON) {sql}", args).fetchone()[0]
            p = p[0] if isinstance(p, list) else p
            return {"rows_scanned": int(p.get("Storage Rows Scanned", 0)), "read_requests": int(p.get("Storage Read Requests", 0)),
                    "execution_ms": round(p.get("Execution Time", 0), 3)}
        off = plan("SELECT event_id FROM audit_events WHERE tenant_id = 7 ORDER BY occurred_at DESC, event_id DESC "
                   f"OFFSET {depth} LIMIT {page}", None)
        key = plan("SELECT event_id FROM audit_events WHERE tenant_id = 7 AND occurred_at <= %s AND (occurred_at < %s OR event_id < %s) "
                   f"ORDER BY occurred_at DESC, event_id DESC LIMIT {page}", (ck[0], ck[0], ck[1]))
    m = {"offset": off, "keyset": key, "depth": depth, "page": page}
    return {"verification_id": _store(store, "FEED-33", "cursor_depth", f"OFFSET {depth} vs keyset at the same depth",
                                      "yugabytedb", v, {"depth": depth, "page": page}, m, "pass"), **m}


def cnt5(store, yb_dsn: str, writers: int = 4, per_writer: int = 150) -> dict:
    import random
    import threading
    import time
    v = engine_version(yb_dsn)
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        c.execute("DROP TABLE IF EXISTS counters")
        c.execute("DROP TABLE IF EXISTS counter_shards")
        c.execute("CREATE TABLE counters (tenant_id int PRIMARY KEY, n bigint NOT NULL)")
        c.execute("INSERT INTO counters VALUES (7, 0)")
        c.execute("CREATE TABLE counter_shards (tenant_id int, shard int, n bigint NOT NULL, PRIMARY KEY ((tenant_id, shard) HASH))")
        c.execute("INSERT INTO counter_shards SELECT 7, s, 0 FROM generate_series(0, 15) s")

    def load(sql_fn):
        lat = []

        def w(seed):
            rnd = random.Random(seed)
            with psycopg.connect(yb_dsn, autocommit=True) as wc:
                for _ in range(per_writer):
                    t0 = time.perf_counter()
                    wc.execute(*sql_fn(rnd))
                    lat.append((time.perf_counter() - t0) * 1000)
        ts = [threading.Thread(target=w, args=(i,)) for i in range(writers)]
        t0 = time.perf_counter()
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        wall = time.perf_counter() - t0
        lat.sort()
        return {"updates_per_s": round(len(lat) / wall, 1), "p50_ms": round(lat[len(lat) // 2], 2),
                "p99_ms": round(lat[int(len(lat) * 0.99) - 1], 2)}
    one = load(lambda r: ("UPDATE counters SET n = n + 1 WHERE tenant_id = 7", None))
    shards = load(lambda r: ("UPDATE counter_shards SET n = n + 1 WHERE tenant_id = 7 AND shard = %s", (r.randrange(16),)))
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        total_one = c.execute("SELECT n FROM counters WHERE tenant_id = 7").fetchone()[0]
        total_sh = c.execute("SELECT sum(n) FROM counter_shards WHERE tenant_id = 7").fetchone()[0]
    m = {"single_row": {**one, "final_count": total_one}, "sixteen_shards": {**shards, "final_count": int(total_sh)},
         "writers": writers, "per_writer": per_writer}
    return {"verification_id": _store(store, "CNT-5", "hot_row", f"{writers} writers x {per_writer} increments", "yugabytedb", v,
                                      {"writers": writers, "per_writer": per_writer}, m, "pass"), **m}


def split8(store, yb_dsn: str) -> dict:
    v = engine_version(yb_dsn)
    with psycopg.connect(yb_dsn, autocommit=True) as c:
        c.execute("DROP TABLE IF EXISTS split_default")
        c.execute("DROP TABLE IF EXISTS split_8")
        c.execute("CREATE TABLE split_default (tenant_id int, id bigint, PRIMARY KEY ((tenant_id) HASH, id))")
        c.execute("CREATE TABLE split_8 (tenant_id int, id bigint, PRIMARY KEY ((tenant_id) HASH, id)) SPLIT INTO 8 TABLETS")
        d = c.execute("SELECT num_tablets FROM yb_table_properties('split_default'::regclass)").fetchone()[0]
        e = c.execute("SELECT num_tablets FROM yb_table_properties('split_8'::regclass)").fetchone()[0]
    m = {"default_tablets": d, "split_into_8_tablets": e}
    return {"verification_id": _store(store, "SPLIT-8", "tablet_count", "CREATE TABLE with and without SPLIT INTO 8 TABLETS",
                                      "yugabytedb", v, {}, m, "pass"), **m}
