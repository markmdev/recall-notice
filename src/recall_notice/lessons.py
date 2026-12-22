import re
from dataclasses import dataclass, field

ROW_VALUE = r"\(\s*[\w.]+\s*(?:,\s*[\w.]+\s*)+\)\s*(?:<=|>=|<|>)\s*\("
KNOWN_ROW = r"\b(?:(?:JOB|TASK|MSG|MESSAGE|QUEUE|OUTBOX)_)?ID ?= ?(?:\$\d|\?|\d|:\w|%)"
# WHY: locking a known row, or several in id order, is the correct use of FOR UPDATE; only taking the next rows can double-claim.
QUEUE_CLAIM = (
    r"\b(?:FROM|JOIN) (?:\w+\.)?(?:\w*(?:OUTBOX|INBOX|QUEUE)\w*|\w*(?:JOB|TASK)S?)\b" rf"(?!.{{0,2000}}{KNOWN_ROW})"
    r"|\b(?:LIMIT|FETCH (?:FIRST|NEXT)) (?!1\b|ROW|ALL\b)"
    r"|\bORDER BY (?!(?:\w+\.)?\w*ID\b).{0,200}\bLIMIT 1\b"
)
SQL_INPUT = (
    r"(?:^|;)\s*(?:\(\s*)*(?:/\*\+.*?\*/\s*)?"
    r"(?:SELECT|INSERT|UPDATE|DELETE|MERGE|WITH|FROM|WHERE|FOR UPDATE|BEGIN|COMMIT|ROLLBACK|"
    r"CREATE|ALTER|DROP|TRUNCATE|EXPLAIN|LOCK|VALUES|CALL|TABLE|SET|SHOW|COPY|GRANT|REVOKE|"
    r"DO|PREPARE|EXECUTE|SAVEPOINT|START TRANSACTION|END|VACUUM|ANALYZE)\b"
    rf"|{ROW_VALUE}"
)
EXPANDED_SEEK = r"\b([\w.]+)\s*(?:<=|>=)\s*\$(\d+)\s+AND\s+\(\s*\1\s*(?:<|>)\s*\$\2\s+OR\b"
ADVISORY = r"\bPG_(?:TRY_)?ADVISORY(?:_XACT)?_LOCK"
ADVISORY_CALL = re.compile(rf"(?:{ADVISORY}|\bPG_ADVISORY_UNLOCK(?:_ALL)?)\s*\(", re.I)
TX_BOUNDARY = re.compile(r"^(?:BEGIN|START TRANSACTION|COMMIT|END|ROLLBACK|ABORT)\b")
LEASE_ARGS = re.compile(r"([^,]+),\s*\$1(?:\s*::\s*\w+)?\s*\)")
TOKEN = re.compile(
    r"--[^\r\n]*|/\*|;|(?<!\w)[eE]'(?:''|\\.|[^'\\])*(?:'|$)|'(?:''|[^'])*(?:'|$)"
    r'|"(?:""|[^"])*(?:"|$)|(?<!\w)\$(?:[^\W\d]\w*)?\$', re.S,
)
BLOCK_EDGE = re.compile(r"/\*|\*/")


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


@dataclass(frozen=True)
class Lease:
    sql: str
    expression: str | None


@dataclass(frozen=True)
class Statement:
    source: str
    normalized: str
    hints: str
    lease: Lease | None


def _block_end(sql: str, pos: int) -> int:
    depth = 1
    for edge in BLOCK_EDGE.finditer(sql, pos):
        depth += 1 if edge[0] == "/*" else -1
        if not depth:
            return edge.end()
    return len(sql)


def _split(sql: str):
    source, code, hints = [], [], []
    pos = 0
    while True:
        token = TOKEN.search(sql, pos)
        plain = sql[pos:token.start() if token else None]
        source.append(plain)
        code.append(plain)
        if not token or token[0] == ";":
            text = "".join(source)
            if text.strip():
                yield text, "".join(code), " ".join(hints)
            if not token:
                return
            source, code, hints = [], [], []
            pos = token.end()
            continue
        part, pos = token[0], token.end()
        if part == "/*":
            pos = _block_end(sql, pos)
            if sql.startswith("/*+", token.start()):
                hints.append(sql[token.start():pos])
            part = " "
        elif part.startswith("--"):
            part = " "
        elif part.startswith("$"):
            end = sql.find(part, pos)
            pos = len(sql) if end < 0 else end + len(part)
            part = sql[token.start():pos]
        source.append(part)
        # WHY: preserve offsets so a hashtext literal can be recovered without matching SQL inside it.
        if part == " ":
            code.append(part)
        elif part.startswith('"'):
            name = part[1:-1]
            simple = re.fullmatch(r"\w+", name) and not re.fullmatch(r"FOR|UPDATE|NOWAIT|SKIP|LOCKED", name, re.I)
            code.append(" " + name + " " if simple else "_" * len(part))
        else:
            code.append("?" * len(part))


def sql_statements(sql: str) -> list[Statement]:
    session = transaction = None
    statements = []
    for source, code, hints in _split(sql.removeprefix("\ufeff")):
        normalized = " ".join(code.upper().split()).replace(" .", ".").replace(". ", ".")
        normalized = re.sub(r"\bROW ?(?=\()", "", normalized)
        if TX_BOUNDARY.match(normalized):
            transaction = None
        for call in ADVISORY_CALL.finditer(code):
            function = call[0].upper()
            args = LEASE_ARGS.match(code, call.end())
            expr = source[args.start(1):args.end(1)].strip() if args else None
            if "_UNLOCK" in function:
                if "_ALL" in function or session and session.expression == expr:
                    session = None
            elif "_XACT_" in function:
                transaction = Lease(source.strip(), expr)
            else:
                session = Lease(source.strip(), expr)
        statements.append(Statement(source.strip(), normalized, " ".join(hints.upper().split()), transaction or session))
    return statements


def normalize_sql(sql: str) -> str:
    return "; ".join(f"{s.hints} {s.normalized}".strip() for s in sql_statements(sql))


def run_usage_test(test: UsageTest, sql: str | list[Statement] | None) -> UsageResult:
    if not sql:
        return UsageResult(False, test.name, (), (), "no SQL submitted")
    statements = sql_statements(sql) if isinstance(sql, str) else sql
    guarded = None
    for statement in statements:
        s = statement.normalized
        if test.name == "merge_hint":
            s += " " + statement.hints
        matched = tuple(p for p in test.requires if re.search(p, s, re.I))
        if len(matched) != len(test.requires):
            continue
        guards = s.partition("FOR UPDATE")[2] if ADVISORY in test.forbids else s
        blocked = tuple(p for p in test.forbids if (statement.lease if p == ADVISORY else re.search(p, guards, re.I)))
        if not blocked:
            return UsageResult(True, test.name, matched, (), test.explains)
        guarded = UsageResult(False, test.name, matched, blocked, "submitted SQL guards against the recalled premise")
    return guarded or UsageResult(False, test.name, (), (), "submitted SQL does not depend on the recalled premise")


CATALOG: dict[str, LessonSpec] = {s.key: s for s in [
    LessonSpec("HOOK-58", "Outbox claim: plain FOR UPDATE on a bounded seek", "webhooks",
               "Each tenant is drained by exactly one relay worker (relays are tenant-partitioned).",
               UsageTest("plain_claim_without_lease", (r"\bFOR UPDATE\b", QUEUE_CLAIM), (r"\bSKIP LOCKED\b", r"\bNOWAIT\b", ADVISORY),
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


def usage_test(lesson_key: str, sql: str | list[Statement] | None) -> UsageResult:
    return run_usage_test(CATALOG[lesson_key].usage, sql)
