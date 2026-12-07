import re
from dataclasses import dataclass, field

ROW_VALUE = r"\(\s*[\w.]+\s*,\s*[\w.]+\s*\)\s*(?:<=|>=|<|>)\s*\("
EXPANDED_SEEK = r"\b([\w.]+)\s*(?:<=|>=)\s*\$(\d+)\s+AND\s+\(\s*\1\s*(?:<|>)\s*\$\2\s+OR\b"
ADVISORY = r"\bPG_(?:TRY_)?ADVISORY(?:_XACT)?_LOCK"


@dataclass(frozen=True)
class UsageTest:
    name: str
    requires: tuple[str, ...]
    forbids: tuple[str, ...] = ()
    explains: str = ""


@dataclass(frozen=True)
class UsageResult:
    relied: bool
    test: str
    matched: tuple[str, ...]
    blocked_by: tuple[str, ...]
    reason: str


@dataclass(frozen=True)
class LessonSpec:
    key: str
    title: str
    team: str
    premise: str
    usage: UsageTest
    verifier: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)


def normalize_sql(sql: str) -> str:
    no_line_comments = re.sub(r"--[^\n]*", " ", sql)
    no_block_comments = re.sub(r"/\*(?!\+).*?\*/", " ", no_line_comments, flags=re.S)
    return re.sub(r"\s+", " ", no_block_comments).strip().upper()


def run_usage_test(test: UsageTest, sql: str | None) -> UsageResult:
    if not sql:
        return UsageResult(False, test.name, (), (), "no SQL submitted")
    s = normalize_sql(sql)
    matched = tuple(p for p in test.requires if re.search(p, s, re.I))
    blocked = tuple(p for p in test.forbids if re.search(p, s, re.I))
    relied = len(matched) == len(test.requires) and not blocked
    if relied:
        reason = test.explains
    elif blocked:
        reason = "submitted SQL guards against the recalled premise"
    else:
        reason = "submitted SQL does not depend on the recalled premise"
    return UsageResult(relied, test.name, matched, blocked, reason)


CATALOG: dict[str, LessonSpec] = {s.key: s for s in [
    LessonSpec("HOOK-58", "Outbox claim: plain FOR UPDATE on a bounded seek", "webhooks",
               "Each tenant is drained by exactly one relay worker (relays are tenant-partitioned).",
               UsageTest("plain_claim_without_lease", (r"\bFOR UPDATE\b",), (r"\bSKIP LOCKED\b", r"\bNOWAIT\b", ADVISORY),
                         "row-locking claim with no lease: safe only if one relay drains each tenant"),
               "relay_contention", ("queue", "locking")),
    LessonSpec("PAGE-9", "Audit export: row-value keyset cursor", "audit",
               "audit_events lives on single-node PostgreSQL (Meko AMP), keyed by a B-tree on (tenant_id, occurred_at, event_id).",
               UsageTest("row_value_cursor", (ROW_VALUE,), (),
                         "row-value cursor: bounded on a single-node B-tree, unbounded on a hash-sharded YugabyteDB key"),
               "cursor_depth", ("pagination",)),
    LessonSpec("JOBS-142", "Cursor pagination on hash-sharded tables", "jobs-api",
               "Tables are hash-sharded on tenant_id in YugabyteDB.",
               UsageTest("expanded_seek", (EXPANDED_SEEK,), (ROW_VALUE,), "expanded seek predicate"), "cursor_depth",
               ("pagination",)),
    LessonSpec("ACT-311", "Newest-N per tenant on a bucketed hash key", "activity-api",
               "The lab default yb_max_merge_scan_streams is 0.",
               UsageTest("merge_hint", (r"YB_MAX_MERGE_SCAN_STREAMS",), (), "merge-scan hint"), None, ("feed",)),
    LessonSpec("FIN-88", "Monthly report on a covering index", "finance",
               "payout_month is tenant-local and net_cents is a generated column in the covering index.",
               UsageTest("tenant_month_covering", (r"\bPAYOUT_MONTH\b", r"\bNET_CENTS\b"), (), "tenant-local month on the covering index"),
               None, ("reporting",)),
    LessonSpec("AUD-19", "Burst inserts across tablets", "audit",
               "The table is split into 8 tablets and yb_hash_code places buckets.",
               UsageTest("hash_code_bucket", (r"\bYB_HASH_CODE\b",), (), "tablet-aware bucket map"), None, ("ingest",)),
    LessonSpec("FEED-33", "OFFSET pagination reads every skipped row", "feeds",
               "Deep pages are requested by cursor, never by OFFSET.",
               UsageTest("no_offset", (r"\bLIMIT\b",), (r"\bOFFSET\b",), "keyset page without OFFSET"), None, ("pagination",)),
    LessonSpec("CNT-5", "Hot counter row under concurrent writers", "billing",
               "Several writers increment the same per-tenant counter at once.",
               UsageTest("sharded_counter", (r"\bSHARD",), (), "sharded counter rows"), None, ("contention",)),
    LessonSpec("SPLIT-8", "Pre-split hot tables", "platform",
               "New hot tables are created with SPLIT INTO 8 TABLETS.",
               UsageTest("split_into", (r"\bSPLIT INTO\b",), (), "explicit tablet split"), None, ("ingest",)),
]}

LESSON_KEYS = re.compile(r"\b(" + "|".join(re.escape(k) for k in CATALOG) + r")\b")


def lesson_in_text(text: str) -> str | None:
    m = LESSON_KEYS.search(text or "")
    return m.group(1) if m else None


def usage_test(lesson_key: str, sql: str | None) -> UsageResult:
    return run_usage_test(CATALOG[lesson_key].usage, sql)
