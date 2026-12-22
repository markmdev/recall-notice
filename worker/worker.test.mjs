import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import worker, { reconcile } from "./index.js";

const snapText = await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8");
const snap = JSON.parse(snapText);

function env(available = true) {
  return {
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === "/snapshot.json" && available) return new Response(snapText, { headers: { "content-type": "application/json" } });
        return new Response("missing", { status: 404 });
      },
    },
  };
}

const get = (p, e = env()) => worker.fetch(new Request(`https://demo.example${p}`), e);
const post = (p, body, e = env()) =>
  worker.fetch(new Request(`https://demo.example${p}`, { method: "POST", body: JSON.stringify(body) }), e);

test("board, results and decisions are served from the recorded snapshot", async () => {
  const board = await get("/api/board");
  assert.equal(board.status, 200);
  assert.equal(board.headers.get("x-recall-notice-mode"), "recorded");
  const b = await board.json();
  assert.equal(b.mode, "recorded");
  assert.equal(b.cards.length, snap.board.cards.length);
  const id = b.cards[0].decision_id;
  assert.equal((await (await get(`/api/decisions/${encodeURIComponent(id)}`)).json()).card.decision_id, id);
  assert.equal((await get("/api/decisions/nope")).status, 404);
  assert.deepEqual((await (await get("/api/results")).json()).precision, snap.results.precision);
});

test("recall and simulation are replays labelled recorded", async () => {
  const r = await (await post("/api/recalls", { recall: "HOOK-58@3" })).json();
  assert.equal(r.mode, "recorded");
  assert.equal(r.replayed, true);
  assert.ok(r.sweep.length > 0 && r.sweep.every((x) => x.recall_id === r.recall.recall_id));
  assert.equal((await post("/api/recalls", { recall: "NOPE@9" })).status, 404);
  const s = await (await post("/api/simulate-post-recall", { ticket: "HOOK-61", tool: "codex" })).json();
  assert.ok(s.decisions.length > 0 && s.decisions.every((d) => d.card.after_recall));
  assert.equal((await post("/api/simulate-post-recall", { ticket: "X", tool: "codex" })).status, 422);
});

test("never answers 500, even with a missing snapshot or a broken body", async (t) => {
  const bad = await worker.fetch(new Request("https://demo.example/api/recalls", { method: "POST", body: "{not json" }), env());
  assert.equal(bad.status, 422);
  const fresh = await import(`./index.js?fresh=${Date.now()}`);
  const gone = await fresh.default.fetch(new Request("https://demo.example/api/board"), env(false));
  assert.equal(gone.status, 503);
  const logged = t.mock.method(console, "error", () => {});
  const broken = await worker.fetch(new Request("https://demo.example/"), { ASSETS: { fetch: async () => { throw new Error("x"); } } });
  assert.equal(broken.status, 503);
  assert.equal(logged.mock.callCount(), 1);
});

test("/ and /results both serve the single-page shell", async () => {
  const shell = { ASSETS: { fetch: async (req) => new Response(new URL(req.url).pathname === "/" ? "<!doctype html>shell" : "missing", { status: new URL(req.url).pathname === "/" ? 200 : 404 }) } };
  for (const p of ["/", "/results", "/results/"]) {
    const r = await get(p, shell);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), "<!doctype html>shell");
  }
});

test("run targets come from the ticket catalog for a lesson's latest recall, not from the runs already recorded", async () => {
  const fresh = JSON.parse(snapText);
  fresh.board.cards = fresh.board.cards.filter((c) => !c.after_recall);
  fresh.decisions = Object.fromEntries(Object.entries(fresh.decisions).filter(([, d]) => !d.card.after_recall));
  const { handleApi } = await import(`./index.js?fresh-setup=${Date.now()}`);
  const read = async (id) => (await handleApi(new Request(`https://demo.example/api/recalls/${id}`), { ASSETS: { fetch: async () => new Response(JSON.stringify(fresh)) } })).json();
  const hook = await read(2);
  assert.ok(hook.sweep.length > 0 && hook.sweep.every((s) => fresh.decisions[s.decision_id]));
  const pairs = (tickets) => tickets.flatMap((ticket) => ["claude_code", "codex"].map((tool) => ({ ticket, tool })));
  assert.deepEqual(hook.run_targets, pairs(["MAIL-77", "HOOK-61"]));
  assert.deepEqual((await read(3)).run_targets, pairs(["AUDIT-88", "AUDIT-94"]));
  assert.deepEqual((await read(1)).run_targets, [], "a superseded recall sweeps no new run");
  for (const t of [...hook.run_targets, ...(await read(3)).run_targets]) assert.equal((await post("/api/simulate-post-recall", t)).status, 200, JSON.stringify(t));
});

const contract = JSON.parse(await readFile(new URL("../tests/api_contract.json", import.meta.url), "utf8"));

test("check-sql agrees with the CLI and FastAPI on every shared case", async () => {
  const cases = JSON.parse(execFileSync("uv", ["run", "--frozen", "python", "tests/test_check_sql_parity.py"], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  }));
  assert.ok(cases.length);
  for (const { name, body, expected } of cases) {
    const res = await post("/api/check-sql", body);
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get("cache-control"), "no-store", name);
    assert.deepEqual(await res.json(), expected, name);
  }
});

test("a lock on one known row clears, a cursor of any width holds, and only lab tables offer a rerun", async () => {
  const check = async (sql) => {
    const r = await (await post("/api/check-sql", { sql })).json();
    return [r.verdict, r.lesson, r.can_verify];
  };
  assert.deepEqual(await check("BEGIN; SELECT balance_cents FROM bank_accounts WHERE account_id = $1 FOR UPDATE; UPDATE bank_accounts SET balance_cents = balance_cents - $2 WHERE account_id = $1; COMMIT;"), ["clear", null, false]);
  for (const cursor of ["(issued_at, invoice_id) < ($2, $3)", "(org_id, issued_at, invoice_id) < ($1, $2, $3)", '("org_id", "issued_at", "invoice_id") < ($1, $2, $3)', "ROW(org_id, issued_at, invoice_id) < ROW($1, $2, $3)"]) {
    assert.deepEqual(await check(`SELECT * FROM invoices WHERE ${cursor} LIMIT 100`), ["hold", "PAGE-9", false], cursor);
  }
  assert.deepEqual(await check("SELECT msg_id FROM email_outbox WHERE tenant_id = $1 LIMIT 100 FOR UPDATE"), ["hold", "HOOK-58", true]);
  assert.deepEqual(await check("SELECT * FROM audit_events WHERE (occurred_at, event_id) < ($2, $3)"), ["hold", "PAGE-9", true]);
});

test("the Worker follows the exported usage rule, including a newly recalled lesson", async () => {
  const updated = JSON.parse(snapText);
  updated.results.recalls.push({ lesson_key: "FIN-88" });
  const finance = updated.results.lessons.find((l) => l.lesson_key === "FIN-88");
  finance.usage.requires = ["CUSTOM_COLUMN", "BILLABLE"];
  finance.usage.forbids = ["ARCHIVED"];
  const { handleApi } = await import("./index.js?custom-rule");
  const check = async (sql) => {
    const req = new Request("https://demo.example/api/check-sql", { method: "POST", body: JSON.stringify({ sql }) });
    const res = await handleApi(req, { ASSETS: { fetch: async () => Response.json(updated) } });
    return res.json();
  };
  assert.equal((await check("select custom_column, billable from t")).lesson, "FIN-88");
  assert.equal((await check("select custom_column from t")).verdict, "clear");
  assert.equal((await check("select custom_column, billable from archived")).verdict, "clear");
});

test("the Worker honours the shared API contract", async () => {
  const shellAndSnap = {
    ASSETS: {
      fetch: async (req) => {
        const p = new URL(req.url).pathname;
        if (p === "/snapshot.json") return new Response(snapText, { headers: { "content-type": "application/json" } });
        if (p === "/") return new Response('<!doctype html><script type="module" src="/js/app.js"></script>', { headers: { "content-type": "text/html" } });
        return new Response("missing", { status: 404 });
      },
    },
  };
  for (const c of contract) {
    const init = { method: c.method };
    if ("raw" in c) init.body = c.raw;
    else if ("body" in c) init.body = JSON.stringify(c.body);
    const res = await worker.fetch(new Request(`https://demo.example${c.path}`, init), shellAndSnap);
    const label = `${c.method} ${c.path} ${"raw" in c ? c.raw : JSON.stringify(c.body ?? "")}`;
    assert.equal(res.status, c.status, label);
    if (c.page) assert.match(await res.text(), /src="\/js\/app\.js"/, label);
    else if (c.mode) {
      const body = await res.json();
      assert.equal(body.mode, c.mode, label);
      for (const [path, want] of Object.entries(c.json || {})) assert.deepEqual(path.split(".").reduce((o, k) => o[k], body), want, `${label} ${path}`);
    }
  }
});

test("the Worker's sweep note matches FastAPI's word for word", async () => {
  const r = await (await get("/api/recalls/2")).json();
  for (const x of ["summary kept (20)", "19 approve → approve, 1 hold → hold", "21 ended approved", "reject → approve", "d3_pre_codex, d3_presilent_codex"]) assert.ok(r.reconciliation.note.includes(x), x);
});

test("the Worker's reconciliation counts a rejection once and its total is every receipt, as FastAPI's does", () => {
  const sweep = [
    { decision_id: "a", old_verdict: "approve", new_verdict: "hold" },
    { decision_id: "b", old_verdict: "reject", new_verdict: "reject" },
    { decision_id: "c", old_verdict: "hold", new_verdict: "hold" },
  ];
  const cards = [["a", "approve"], ["b", "reject"], ["c", "hold"]].map(([decision_id, original_verdict]) => ({ decision_id, original_verdict }));
  assert.deepEqual(reconcile(sweep, cards).board, { recall_holds: 1, ended_approved: 0, held_at_submission: 1, rejected_at_submission: 1, total: 3 });
});
