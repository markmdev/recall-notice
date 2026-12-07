import { spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

export const COMMANDS = {
  fastapi: (port) => ["uv", ["run", "--frozen", "recall-notice", "serve", "--snapshot", "web-data/snapshot.json", "--port", String(port)]],
  worker: (port) => ["npx", ["wrangler", "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--show-interactive-dev-session=false"]],
};

export function portInUse(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => resolve(false));
  });
}

export async function startServer({ port, kind = "fastapi", command = COMMANDS[kind](port), timeoutMs = 60000 }) {
  if (await portInUse(port)) throw new Error(`E2E_PORT ${port} is already in use on 127.0.0.1; stop that process or pick another port`);
  const [cmd, args] = command;
  const child = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let log = "";
  child.stdout.on("data", (b) => (log = (log + b).slice(-4000)));
  child.stderr.on("data", (b) => (log = (log + b).slice(-4000)));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch (err) {
      if (err.code !== "ESRCH") throw err;
    }
    const t = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (err) {
        if (err.code !== "ESRCH") throw err;
      }
    }, 5000);
    await exited;
    clearTimeout(t);
  };
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const done = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 200))]);
      if (done) throw new Error(`${kind} server exited before it was ready (code ${done.code}, signal ${done.signal}):\n${log}`);
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok && child.exitCode === null) return { base, child, stop, log: () => log };
      } catch (err) {
        if (err.cause?.code !== "ECONNREFUSED" && err.cause?.code !== "ECONNRESET") throw err;
      }
    }
    throw new Error(`${kind} server did not answer on ${base} within ${timeoutMs} ms:\n${log}`);
  } catch (err) {
    await stop();
    throw err;
  }
}
