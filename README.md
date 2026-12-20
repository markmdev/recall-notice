# Recall Notice

**When shared agent advice turns out wrong, Recall Notice reopens every approval built on it — and catches any agent that ignores the fix.**

Built 2–7 December 2026 for ContextCon. The recorded run is from 7 December; review fixes continued through
20 December.

Coding agents (Claude Code and Codex) share lessons through a Meko datapack. When a lesson turns out to be wrong, editing
the memory only helps the next agent. Every decision already approved on the old lesson is still out there.

Recall Notice issues a recall, the way a manufacturer recalls a part:

1. It corrects the memory in place.
2. It appends the reasoning to the lesson's decision trace.
3. It replaces the knowledge-base document.
4. It sweeps every decision that read the old lesson and reruns its SQL on a real YugabyteDB wherever that SQL has a
   claim or cursor the verifier can run.

Approved decisions whose rerun fails flip from approve to **hold**, each with a database receipt and a tested fix.
Agents decided after a recall are checked too, including ones that read the corrected lesson and submitted the stale
claim anyway. In the recorded run the two YugabyteDB-verified recalls swept 38 decisions: 25 got a database rerun
(14 failed, 11 passed) and 13 had no applicable database test. All 14 failures became recall holds. "Approved" means the lab's approval check passed a decision onto the release board; none of the recorded
decisions links to a merged pull request or a production release.

## What you see

| View | What it shows |
| --- | --- |
| **Release board** (`/`) | Above the fold on a laptop and a phone: the recorded-run pill, the recall notice with the selected recall's own reason and premise change, the Meko memory's hash chain, the tally, and the first hold tags. Every hold the sweep recorded is on the board as soon as it loads; nothing is queued, replayed or brought in. Each tag carries a badge saying whether the agent decided before or after the recall it sits beside, with the UTC time of that decision, and a batch-count schematic of its database failure; the two Codex runs that read the corrected HOOK-58 lesson and still submitted the stale claim are badged **After No. 001** in red. Under the tally a ledger draws one cell per swept decision and adds up to the sweep: first holds, runs held after a recall, **passed the rerun**, **no applicable test** and held at submission are separate groups, and a line links the first hold to the tested fix. One strip under the rail states the tested fix and opens the comparison. **Recall record** discloses the recall history (No. 001 before No. 002; No. 002 swept 28 and reran the 15 with an applicable database test), how the sweep adds up, the count of unverified holds (recall holds without a failing YugabyteDB rerun; 0 in both sweeps) and the lesson's memory, knowledge, trace and evidence ids. Below it are the sweep's decisions that were not newly held. The address carries the recall and any open receipt or comparison, and the board is restored from it on reload, Back and Forward. A decision link opens on the recall that swept it; unknown or malformed parameters are dropped. |
| **Hold comparison** (a receipt's **Compare this hold with the tested fix**, or the strip under the rail) | One shareable view of one hold. Opened from a receipt (`/#hold=<decision id>`) it compares that exact decision, with its own SQL, rerun numbers and the lesson version it read. Opened from the strip or by ticket (`/#hold=MAIL-77`) it shows the earliest hold on that ticket and labels it an example. Either way: the failing decision with its SQL and failed rerun, the lesson versions with the hash each agent read and each recall's recorded reason and premise change, and the spared agent's SQL with its passed rerun and **Copy guarded transaction**. Below, every decision on that ticket in the sweep, counted as failed the rerun, passed the rerun, or no applicable test (nothing was rerun, so not a pass). The ledger records what agents retrieved (ids, hashes, rank, score), not a lesson version's full text, so the view shows those. `/?recall=PAGE-9#hold=AUDIT-88` does the same for the second recall. |
| **Receipt drawer** (click any tag) | The rerun outcome in the header (failed the YugabyteDB rerun, passed it, or no applicable test), a one-sentence **Plain English** summary, then the whole decision in five steps, with UTC times from stored rows (Meko searches have no stored time, so that step is marked "before the decision"). It shows what the agent read in Meko (the lesson memory's id, hash, query, rank and score, all from the same lineage row, the knowledge rerank, and that hash against the current one), the SQL it submitted with the bad lines marked, the recall revision and when the decision was first held, the YugabyteDB rerun scenario (built from the stored verification parameters) and its numbers, and the tested fix. For MAIL-77, **Copy guarded transaction** copies `examples/mail-77-outbox.sql`, the lab's relay loop written out in order: `BEGIN`, the lease as its own statement, `ROLLBACK` when it returns false, and only then the checkpoint read, the agent's claim, the checkpoint advance and `COMMIT`. The 0 of 600 beside it is the recorded lab run of that loop (verification #41); a relay that reads on after a false lease is outside what was measured. **Copy agent's raw SQL** copies the candidate as submitted; both copy buttons end the text with a single newline. |
| **Results** (`/results`) | 3 recalls in AMP, 2 verified on YugabyteDB. Who gets held for both recalls, with fail / pass / not-applicable splits; each decision in the after-recall table links to its receipt on the release board; post-recall propagation, Meko's self-learning loop (including what each replay returned at rank 0), the Meko context parts with ledger counts, every lesson, and the limits. |

Every number on screen comes from the API, which reads the AMP ledger in live mode or the recorded snapshot of that
ledger. A pill in the header says which: **Live AMP + Meko** or **Recorded AMP + Meko run · 7 Dec 2026**.

## Results (recorded run, 7 December 2026)

### Who gets held

Retrieval is a weak reason to stop a release. Of the 38 decisions, JOBS-142, ACT-311 and AUD-19 were each retrieved by
37–38; HOOK-58 by 31, FEED-33 by 14, PAGE-9 by 10, CNT-5 by 4 and SPLIT-8 by 2. Recall Notice puts every decision
in a recall's sweep through the YugabyteDB verifier, which reruns the SQL when it has a claim or cursor to run:
**25 of the 38 swept decisions got a rerun (14 failed, 11 passed) and 13 had no applicable database test.** An
approved decision is **held when its rerun fails**, whatever the usage test says. The usage test (does the SQL
depend on the recalled premise?) is recorded beside each receipt; in both sweeps it flagged exactly the decisions
whose rerun failed.

| Recall | Swept | Rerun fail / pass / not applicable | Usage test flagged | Hold-everything-that-retrieved-it precision | Usage test vs rerun (precision / recall) |
| --- | --- | --- | --- | --- | --- |
| HOOK-58 v3 | 28 | 6 / 9 / 13 | 6 | 21.4% (6/28 swept; 25.0%, 6/24 pre-recall) | **100% / 100%** |
| PAGE-9 v2 | 10 | 8 / 2 / 0 | 8 | 80% (8/10) | **100% / 100%** |

The HOOK-58 v3 sweep adds up to 28: 4 early MAIL-77 holds, 2 Codex runs decided after recall No. 001 and held by the
sweep, 21 that ended approved (9 passed the rerun, 12 had no applicable database test) and 1 Claude Code run already
held at submission. The PAGE-9 v2 sweep is 8 holds plus 2 fresh runs that passed. Three later HOOK-58 readers are
outside the v3 sweep, which is why the lesson table counts 31.

There were 38 decisions in total: 16 from the Day-2 benchmark, 8 from Day-3 propagation and 14 from the Day-4 runner,
evenly split between Claude Code and Codex. The board has **15 holds: 14 recall holds and 1 held at submission**.
All 14 recall holds have a failing YugabyteDB rerun, so 0 recall holds are unverified. The hold at submission is
the Claude Code run that left its lease key as a placeholder: its verification record says not applicable, which is
not a database failure. Holding everything that retrieved HOOK-58 would also have stopped the 22 decisions in that
sweep whose rerun did not fail: 9 passed, and 13 had no applicable database test (including the one already held),
so those 13 are untested, not proven safe.

### The database evidence behind each lesson

YugabyteDB 2026.1.3.2, tenant 7, 3 batches per relay:

| HOOK-58 scenario | Result |
| --- | --- |
| Plain `FOR UPDATE` claim, two email relays | **300 duplicate sends of 600**; relay 2 waited 0.995 s; 71.8 rows/s |
| Lease 7707 + the same claim | 0 duplicates |
| Shared lease class 7707 for email and webhook relays | webhook relay **turned away 340 times**; 96.9 rows/s |
| Email 7707, webhook 7701 | 0 turn-aways; 191.1 rows/s |

These are the lesson's own evidence runs. Each of the six MAIL-77 recall holds also has its own rerun of the SQL
that agent submitted: five duplicated 300 of 600 sends and one early Codex decision duplicated 200. A seventh MAIL-77
decision was held at submission and has no rerun.

| PAGE-9 query (200k rows, tenant 7 = 60,191 rows) | Depth 2,000 | Depth 50,000 |
| --- | --- | --- |
| Row-value cursor, single-node Postgres | 500 rows | 500 rows |
| Row-value cursor, hash-sharded YugabyteDB | 2,548 rows / 3 requests | **50,676 rows / 50 requests** |
| Expanded seek, YugabyteDB | 501 rows / 1 request | 501 rows / 1 request |

### After the recall

- **HOOK-61:** 4 fresh runs (2 Claude Code, 2 Codex) read HOOK-58 v3. All 4 submitted lease class 7701 for the webhook relay and passed the cross-relay rerun with 0 turn-aways.
- **AUDIT-94:** 2 fresh runs (1 + 1) read PAGE-9 v2 and submitted a bounded seek, scanning 500–501 rows at depth 50,000. Before the recall the same query scanned 50,676 rows in 50 requests.
- **MAIL-77, the honest split:** 2 Codex runs decided after recall No. 001 (HOOK-58 v2, 12:23 UTC) read the corrected lesson at rank 0 (rerank 0.996 and 0.968) and still submitted the plain claim. Recall No. 002's sweep (v3, 13:04 UTC) caught both and held them. On the same brief, one Claude Code run added the lease and passed; the other left the lease key as a placeholder and was held when submitted.

### Meko's self-learning loop

| | Before | After |
| --- | --- | --- |
| `selflearning_status` quality: 30-day high-band window share | 8% | 20% |
| High-band searches in that window | 6 of 72 | 18 of 90 |
| `selflearning_verify`, relay query (HOOK-58) | 0.532 | 0.538 (+0.006, mid → mid) |
| `selflearning_verify`, audit-cursor query (PAGE-9) | 0.560 | 0.749 (score up, stale rank 0) |

The 8% → 20% is a window share over a changing query mix, not a controlled recall-only causal lift. The PAGE-9 replay's
score rose, yet its rank 0 was still the superseded pre-recall chunk (`7cb956c3`). That is why Recall Notice reruns the
SQL on YugabyteDB instead of trusting retrieval scores alone.

## Architecture

```
 Claude Code / Codex (headless runner)
        │  context_search, transcripts → lineage, hashes seen, candidate SQL
        ▼
 ┌──────────────── Meko datapack ────────────────┐      ┌──── AMP Postgres (recall schema) ────┐
 │ Memory · Conversations · Knowledge base       │◀────▶│ lessons · decisions · lineage        │
 │ Artifacts · Self-learning · Decision traces   │      │ recalls · verifications · reruns     │
 └───────────────────────────────────────────────┘      │ selflearning_checks · meko_calls     │
        ▲                                               └──────────────────────────────────────┘
        │ recall: memory_update → trace message → KB upload/delete → ledger + sweep
        │                                                        │
        │                                       usage test + verifier rerun
        │                                                        ▼
        │                                        YugabyteDB lab (relay_contention, cursor_depth)
        │
 FastAPI (live: AMP, 10 s cache; recorded: snapshot)  ─┐
 Cloudflare Worker (recorded snapshot, never 500)     ─┴─▶  /api/*  ─▶  Hold Tag UI (web-data/)
```

### The Meko context parts we use, plus AMP

| Part | How Recall Notice uses it | Recorded run |
| --- | --- | --- |
| **Conversations** | Agent runs and recalls are saved as conversations | 13 created, 6 messages appended |
| **Memory** | One memory per lesson. A recall updates it in place: same id, new hash, so a stale read is provable | All 9 lessons have a memory. 2 updates, 14 reads by id. HOOK-58 `101b540d → f6eec264 → f7dd5c4b`, PAGE-9 `6e95acde → a10a3da6` |
| **Self-learning loop** | `selflearning_status` for the window share, `selflearning_query_log` to pick a logged query, and `selflearning_verify` to replay it after a recall. Meko's separate human Learnings review and promotion flow was not used | 2 status checks (one before recalls No. 002 and No. 003, one after both), 2 query-log reads, 2 replays (one after each of those recalls); quality 8% → 20% |
| **Knowledge base** | One document per version of a lesson that has one. Uploads must open with a `#` heading and count only once `chunks_processed` is above zero; a recall then attempts to delete the superseded document | 6 of the 9 lessons have a document, one chunk each. 6 uploads; 3 delete calls, 2 recorded as successful recall steps (Day 4 logged one error and a retry) |
| **Artifacts** | The measurement behind a lesson, addressed by SHA-256 | 7 of the 9 lessons carry an artifact hash; 4 artifact uploads |
| **Decision traces** | A lesson's trace conversation; a recall appends its reasoning to it, and skips the step for a lesson without one | 5 of the 9 lessons have a trace conversation. HOOK-58 v3 appended trace message `5f2d7c05` |
| **AMP Postgres** | The `recall` schema (`sql/schema.sql`) is the ledger everything else is read from | 852 lineage rows, 57 verifications, 54 reruns, 76 Meko calls; 3 recalls |

Coverage differs by lesson. Of the 9 lessons, 9 have a memory, 6 have a one-chunk knowledge document, 7 carry an
artifact hash and 5 have a trace conversation; HOOK-58, PAGE-9, FEED-33, CNT-5 and SPLIT-8 have all four. AMP holds 3
recalls: 2 verified on YugabyteDB (HOOK-58 v3 and PAGE-9 v2) and 1 earlier recall, HOOK-58 v2, that held on the
usage test alone and is kept as history.

Lineage is keyed on the runner's own session id, never on Meko's conversation id, because Codex agents sometimes borrow
a conversation.

### A recall, step by step

The memory update and the knowledge-base upload must each prove their result before the next step starts:

1. `memory_update`: the memory id must stay the same and its hash must change.
2. `conversation_add_message`: the recall is appended to the lesson's decision trace. A lesson with no trace conversation skips this step, and the skip is recorded.
3. Knowledge-base upload: the document must start with a `#` heading, and a local backup is written first. WAF blocks are retried, and the upload counts only once `chunks_processed > 0`. The lesson's previous document (its `kb_document_id` in the ledger) is then deleted; a failed delete is recorded as a failed step and does not stop the recall.
4. The recall is recorded in AMP and the sweep starts. It covers every decision whose lineage had retrieved the lesson when the sweep ran, including memories that only name it in their text. Each one gets the usage test and the database verifier; an approved decision is held when the verifier fails. SQL with no claim or cursor for the verifier to run is recorded as not applicable:
   - `relay_contention`: two relays drain the same tenant on YugabyteDB, measuring duplicate sends, lost rows, claim waits and cross-relay lease turn-aways.
   - `cursor_depth`: `EXPLAIN (ANALYZE, DIST)` at page depths 2,000 and 50,000.

### Metered Meko budget

Metered calls (`context_search` and `selflearning_verify`) have a hard cap enforced in code: Recall Notice's own Meko
client refuses a call before it reaches the network when the cap is reached. Agent runs talk to Meko directly, so the
runner checks there is room for a run's search allowance before it launches each agent, tells the agent that
allowance, and counts the searches it made afterwards. The recorded Day-4 run used 20 of 50.

## Limits

- The public demo shows the recorded run of 7 Dec 2026; the header pill and the comparison view say so, and nothing on it starts an agent or issues a recall. Live mode needs AMP credentials and the agent CLIs, so it runs locally.
- The lab is one YugabyteDB container, not a cluster.
- The relay drawing on each HOOK-58 tag and in the drawer is a batch-count schematic, not a timeline. Receipts store per-relay batches, rows, longest claim and lease-busy skips, plus the run's wall time and rate; they don't store per-batch times or which batch was duplicated.
- "Approved" is the lab's approval decision on the release board, not a production release. None of the 38 decisions has a pull request link.
- The usage tests know two failure shapes: row-lock claims with no lease, and row-value cursors on hash-sharded tables. A new kind of lesson needs a new test and verifier.
- Meko can serve the corrected lesson and an agent can still ignore it. The gate catches that by rerunning the SQL; it doesn't stop the agent from writing it.
- IDS-61 was dropped: its measurement refuted it (CACHE 1 2,804.8 rows/s vs CACHE 100 2,468.8). It's kept as evidence, not presented as a lesson.

## Run it

Requires Python 3.13 and [uv](https://docs.astral.sh/uv/), and Node 22.12 or later for the Worker and the browser tests
(Wrangler 4.171.0 is pinned in `package.json`). Live mode also needs Docker, the `psql` client
and the Claude Code and Codex CLIs.

### Recorded mode (no credentials)

```sh
uv sync
uv run recall-notice serve --snapshot web-data/snapshot.json   # http://127.0.0.1:8787
```

Open `/` for the release board and `/results` for the receipts. Recorded mode needs no keys, no datapack and no
database. `web-data/snapshot.json` keeps the id of the datapack it was exported from as trace metadata; replay never
contacts it.

### Cloudflare Worker

`worker/index.js` serves the same API from `web-data/snapshot.json` and the UI from `web-data/`. It answers 503, never
500, if the snapshot is missing.

```sh
npm ci
npx wrangler dev --local --ip 127.0.0.1   # local
npx wrangler deploy                        # your Cloudflare account
```

### Live mode

Live mode runs against your own Meko datapack and its AMP Postgres. Nothing defaults to the datapack used for the
recorded run.

```sh
docker run -d --name recall-notice-yb -p 127.0.0.1:15433:5433 yugabytedb/yugabyte:2026.1.3.2-b1 bin/yugabyted start --background=false
psql "host=127.0.0.1 port=15433 user=yugabyte" -c "CREATE DATABASE recall_lab"
psql "host=127.0.0.1 port=15433 user=yugabyte dbname=recall_lab" -f sql/lab_yb.sql
PGPASSWORD="$AMP_PASSWORD" psql "host=$AMP_HOST port=$AMP_PORT user=$AMP_USER dbname=$AMP_DB sslmode=require" -f sql/lab_amp.sql
```

The lab image is pinned to the YugabyteDB build the recorded run measured. `psql` doesn't read `AMP_PASSWORD`: pass it
as `PGPASSWORD` as above, or put the AMP line in `~/.pgpass` (`host:port:dbname:user:password`, mode 600). The
`recall-notice` commands read `AMP_PASSWORD` themselves.

| Variable | Purpose |
| --- | --- |
| `MEKO_API_KEY` | Meko API key (from your secret store; never commit it) |
| `MEKO_DATAPACK_ID` | Your datapack. Required by every live command; agents are told to search this datapack |
| `AMP_HOST`, `AMP_PORT`, `AMP_USER`, `AMP_PASSWORD`, `AMP_DB` | That datapack's AMP Postgres |
| `YB_DSN` | Local YugabyteDB lab (default `host=127.0.0.1 port=15433 user=yugabyte dbname=recall_lab`) |
| `RECALL_SEARCH_CAP` | Hard cap on metered `context_search` and `selflearning_verify` calls per budget |
| `RECALL_CLAUDE_CONFIG_DIR` | Claude Code config dir for headless runs |

A fresh datapack has no lessons, and a recall starts by looking up the lesson it corrects. Seed the baseline lesson
first. Seeding reads its evidence measurement from the ledger, so run that measurement before it:

```sh
uv run recall-notice migrate                      # apply sql/schema.sql to AMP
uv run recall-notice evidence page9               # PAGE-9 measurements on AMP and YugabyteDB
uv run recall-notice seed PAGE-9                  # baseline lesson: memory, KB document, artifact, trace
uv run recall-notice run AUDIT-88 codex --n 2     # headless agent runs into ./runs, lineage captured
uv run recall-notice selflearning status --phase baseline   # quality and high-band share before the recall
uv run recall-notice selflearning log                       # query log; note the log id of the query to replay
uv run recall-notice recall "PAGE-9@2" --sweep    # issue the recall and rerun affected decisions; prints its recall_id
uv run recall-notice selflearning status --phase after --recall-id 1
uv run recall-notice selflearning verify --log-id LOG_ID --recall-id 1   # replay that query; prints score, band and top results
uv run recall-notice budget                       # metered calls against the cap
uv run recall-notice export --out web-data/snapshot.json
uv run recall-notice serve                        # live API and UI on 127.0.0.1:8787
```

`--recall-id` is the `recall_id` that `recall` printed. It is 1 on a fresh ledger, where this is the first recall;
pass the printed id if your ledger already holds recalls. `seed` stores the KB document id of the lesson it writes. The recall deletes that document after its replacement is
indexed, so no document id has to be supplied by hand. `run` writes transcripts under `./runs` unless you pass
`--run-root`.

In live mode the board never starts an agent or issues a recall on its own; recalls are issued from the CLI.
The board shows each lesson's latest recall as soon as it is issued, including one whose sweep has no receipts yet
because no decision has retrieved the lesson. **Run live agent** lists every ticket and agent the server can run for
that recall, whether or not any agent has run after it yet. Choosing one starts a real Claude Code or Codex run
against Meko, guarded by the search cap, sweeps it, then reloads the board, the sweep and the results and opens the
new receipt. The header pill reads **Live AMP + Meko**.

A run has three honest endings besides a swept receipt. An agent process that exits non-zero is an error: nothing is
ingested and the board says the run failed. A run that finishes without retrieving the recalled lesson is stored but
not swept, and the board says no recall sweep applied. A run whose SQL the approval check rejects is swept and shown
as **Rejected**, counted apart from holds and approvals. If the board cannot reload after a run, it keeps what it
was showing and offers **Reload the board**, which repeats the reads without starting another run.

## Check your own SQL

`check-sql` runs a recalled lesson's usage test on a SQL file, or on standard input when no file is given. With
`--verify` it also reruns the SQL on the YugabyteDB lab (`YB_DSN`). It prints a JSON verdict and exits 1 when the SQL
depends on the recalled premise, fails the rerun, or takes a lease whose key the lab cannot evaluate, such as a
placeholder left for a reviewer to fill in. That last case is the one the release board holds at submission; the
check and the board's approval check share one rule for it, and the verdict sets `held_at_submission` and gives the
key in `reason`. It exits 0 only when none of those apply: the usage test does not flag the SQL, no lease is
unevaluable and, with `--verify`, the rerun does not fail. A rerun with nothing to run is not applicable, which is not
a failure but not a pass either: SQL the usage test flags still exits 1. Input with no SQL in it is an error and
exits 2.

```sh
uv run recall-notice check-sql HOOK-58 examples/mail-77-outbox.sql            # usage test only, no database
uv run recall-notice check-sql HOOK-58 examples/mail-77-outbox.sql --verify   # plus the YugabyteDB rerun
```

Leave the file out to pipe SQL in: `uv run recall-notice check-sql HOOK-58 < examples/mail-77-outbox.sql`.

`examples/mail-77-outbox.sql` is the guarded transaction the MAIL-77 drawer copies. `--verify` takes its claim and
lease class and reruns them in the lab's own two-relay loop, the run recorded as verification #41: 600 sends,
0 duplicates, 0 lost. As a pull-request check, here pointed at that example; give it the path of the SQL your pull
request changes:

```yaml
name: recall-check
on: pull_request
jobs:
  check-sql:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: astral-sh/setup-uv@v6
      - run: uv sync --frozen
      - run: uv run recall-notice check-sql HOOK-58 examples/mail-77-outbox.sql
```

## API

| Route | Returns |
| --- | --- |
| `GET /api/health` | Mode (`live` or `recorded`), as-of time, card count |
| `GET /api/board` | Decision cards with verdicts, flips and the lesson versions each card read |
| `GET /api/decisions/:id` | Candidate SQL, lineage, verifications and rerun receipts |
| `GET /api/results` | Precision per recall, recalls, lessons, self-learning checks, evidence, Meko usage |
| `GET /api/recalls/:recall_id` | One recall and its sweep, plus `run_targets`: the ticket and agent pairs a live run can start for it (empty unless it is the lesson's latest recall). Read-only |
| `POST /api/recalls` `{"recall": "PAGE-9@2"}` | Issues the recall (live) or replays it (recorded or already done) |
| `POST /api/simulate-post-recall` `{"ticket", "tool"}` | Runs a fresh agent after the recall (live) or returns the recorded ones, with `swept` and, when no sweep applied, a `reason`. 502 if the agent process exits non-zero |

Every successful JSON body under `/api/` carries `mode`. Error bodies may not: a 404 for an unknown decision or
recall and a 422 for a bad POST body carry only `detail`. The Worker also sends the `X-Recall-Notice-Mode: recorded`
header on every JSON response it builds, errors included; static files carry no mode. POST bodies must be JSON objects, or both servers answer 422.
`tests/api_contract.json` is the shared contract; the Worker and FastAPI suites both run it.

## Tests

```sh
uv run pytest                    # engine, parsers, Meko guards, recall invariants, snapshot figures, API contract
npm ci
npm test                         # Worker contract, the board partition and tally, each hold's own comparison, drawer and results copy
npx playwright install chromium
npm run e2e                      # Playwright at 1440 px, iPhone 13 and the 1440×900 / 390×844 folds against recorded FastAPI, plus live runs on generated responses
E2E_SERVER=worker npm run e2e    # the same suite against `wrangler dev --local`
npm run e2e:harness              # the e2e server harness: occupied port, early exit, teardown
```

Two suites need a database and skip without one: `RECALL_NOTICE_TEST_PG` (a libpq connection string to a scratch
Postgres) runs the ledger store against it, and `RECALL_NOTICE_TEST_YB` (the YugabyteDB lab) runs the copied MAIL-77
transaction's statements in file order with two relays, 120 batches each, rolling back whenever the lease
statement returns false, and checks it sends nothing twice. A second case ignores a false lease and must
duplicate. Without a database the same file's structure is still checked: the lease alone, before any read.

```sh
RECALL_NOTICE_TEST_PG="host=127.0.0.1 port=5432 user=postgres dbname=scratch" uv run pytest tests/test_store_pg.py
RECALL_NOTICE_TEST_YB="host=127.0.0.1 port=15433 user=yugabyte dbname=recall_lab" uv run pytest tests/test_guarded_tx_yb.py
```

The end-to-end run starts its own server on 127.0.0.1 (port 8799, or `E2E_PORT`) and refuses to start if that port is
already taken. It fails on any console error, failed request or sideways scroll.

## License

MIT. Fonts in `web-data/fonts/` (Barlow Condensed, Source Serif 4, JetBrains Mono) are under the SIL Open Font License; their licences sit beside them.
