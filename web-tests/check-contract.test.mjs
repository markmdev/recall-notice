import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import worker from "../worker/index.js";

const snapshot = await readFile(new URL("../web-data/snapshot.json", import.meta.url));
const env = { ASSETS: { fetch: async () => new Response(snapshot) } };
const cases = (flag) => JSON.parse(execFileSync("uv", ["run", "--frozen", "python", "tests/test_check_sql_parity.py", flag], {
  cwd: new URL("../", import.meta.url), encoding: "utf8", maxBuffer: 10 * 1024 * 1024,
}));

async function post(body, media) {
  const headers = media ? { "content-type": media } : {};
  const request = new Request("https://demo.example/api/check-sql", { method: "POST", headers, body: Buffer.from(body) });
  return worker.fetch(request, env);
}

for (const { media, body, status, expected } of cases("--http")) {
  test("Worker and FastAPI agree on " + media + " with body " + body, async () => {
    const res = await post(body, media);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), expected);
  });
}

for (const { name, body, expected } of cases("--raw")) {
  test("Worker and CLI agree on " + name + " input", async () => {
    const res = await post(JSON.stringify(body), "application/json");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), expected);
  });
}
