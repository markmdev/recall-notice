import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { ROOT, portInUse, startServer } from "./server.mjs";

function healthyImpostor() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ mode: "recorded", cards: 38 }));
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

test("startServer refuses a port another healthy server already holds", async () => {
  const srv = await healthyImpostor();
  const port = srv.address().port;
  await assert.rejects(startServer({ port }), /already in use/);
  srv.close();
});

test("startServer fails with the child's output when the child exits early", async () => {
  const srv = await healthyImpostor();
  const port = srv.address().port;
  srv.close();
  await assert.rejects(startServer({ port, kind: "broken", command: ["node", ["-e", "console.error('boom: cannot bind'); process.exit(3)"]] }), /exited before it was ready \(code 3[\s\S]*boom: cannot bind/);
  assert.equal(await portInUse(port), false);
});

test("the full e2e suite fails before any browser test when a healthy recorded server already holds E2E_PORT", async () => {
  const probe = await healthyImpostor();
  const port = probe.address().port;
  probe.close();
  const occupant = await startServer({ port });
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const t0 = Date.now();
  const run = spawnSync("node", ["--test", "--test-concurrency=1", "e2e/ui.test.mjs"], { cwd: ROOT, env: { ...env, E2E_PORT: String(port) }, encoding: "utf8", timeout: 120000 });
  const stillServing = (await fetch(`${occupant.base}/api/health`)).ok;
  await occupant.stop();
  assert.notEqual(run.status, 0);
  assert.match(run.stdout + run.stderr, /already in use/);
  assert.match(run.stdout, /ℹ pass 0/);
  assert.ok(stillServing);
  assert.ok(Date.now() - t0 < 30000);
});

test("startServer starts the recorded FastAPI server and reaps it", async () => {
  const srv = await healthyImpostor();
  const port = srv.address().port;
  srv.close();
  const s = await startServer({ port });
  assert.equal((await (await fetch(`${s.base}/api/health`)).json()).mode, "recorded");
  await s.stop();
  assert.equal(await portInUse(port), false);
});
