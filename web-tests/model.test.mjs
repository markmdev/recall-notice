import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker/index.js";
import { parseTime, utc } from "../web-data/js/fmt.js";
import { latestRecalls, partition, recallKey } from "../web-data/js/model.js";

const snapText = await readFile(new URL("../web-data/snapshot.json", import.meta.url), "utf8");
const snap = JSON.parse(snapText);
const env = { ASSETS: { fetch: async () => new Response(snapText) } };

test("ledger timestamps parse as UTC whether or not they carry an offset or microseconds", () => {
  assert.equal(parseTime("2026-12-07T13:00:04.123456").toISOString(), "2026-12-07T13:00:04.123Z");
  assert.equal(parseTime("2026-12-07T14:00:04+01:00").toISOString(), "2026-12-07T13:00:04.000Z");
  assert.equal(parseTime("not a time"), null);
  assert.equal(utc("2026-12-02T20:27:10.5", { seconds: true }), "2 Dec · 20:27:10 UTC");
});

for (const recall of latestRecalls(snap.results)) {
  test(`${recallKey(recall)}: the board holds exactly what the database sweep failed`, async () => {
    const res = await worker.fetch(new Request("https://demo.example/api/recalls", { method: "POST", body: JSON.stringify({ recall: recallKey(recall) }) }), env);
    const { sweep } = await res.json();
    const p = partition(snap.board, sweep);
    const failed = new Set(sweep.filter((s) => s.old_verdict === "approve" && s.new_verdict === "hold").map((s) => s.decision_id));
    assert.deepEqual(new Set(p.held.map((r) => r.decision_id)), failed);
    assert.ok(p.held.length > 0);
    assert.ok(p.held.every((r) => r.outcome === "fail"));
    assert.ok(p.spared.every((r) => r.new_verdict === "approve"));
    const ids = [...p.held, ...p.spared, ...p.heldAtApproval].map((r) => r.decision_id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, sweep.length, "every swept decision is on the board at once");
  });
}
