import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";

const SCRIPT = fs.readFileSync(new URL("../packet/private-cleanup.sh", import.meta.url), "utf8");
const VARS = ["consumer", "feeder", "dbus"];

function runCleanup(registrations, opts = {}) {
  const env = { ...process.env, PATH: "/usr/bin:/bin" };
  for (const reg of registrations) {
    env[`PRIVATE_${reg.name.toUpperCase()}_PID`] = String(reg.pid);
  }
  env.PRIVATE_TERM_TENTHS = String(opts.termTenths ?? 20);
  env.PRIVATE_KILL_TENTHS = String(opts.killTenths ?? 10);
  const echoes = VARS.map((v) => {
    const varName = `PRIVATE_${v.toUpperCase()}_PID`;
    return `echo "${v}=\${${varName}:-}"`;
  }).join(";\n");
  const src = `${SCRIPT}\nprivate_cleanup_all\nrc=$?\n${echoes}\necho "RC=$rc"\n`;
  const res = spawnSync("sh", ["-c", src], { env, encoding: "utf8" });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, error: res.error };
}

function parseStdout(stdout) {
  const out = {};
  for (const line of String(stdout).split("\n")) {
    const m = line.match(/^(consumer|feeder|dbus)=(\d*)$/);
    if (m) out[m[1]] = m[2] === "" ? null : Number(m[2]);
    const rc = line.match(/^RC=(\d+)$/);
    if (rc) out.rc = Number(rc[1]);
  }
  return out;
}

function spawnMock(args = ["sleep", "30"]) {
  return spawn("sh", ["-c", `exec ${args.join(" ")}`], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

async function waitGone(pid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return !pidAlive(pid);
}

function killMock(child) {
  if (!child.killed && !child.exitCode) child.kill("SIGKILL");
}

async function withMocks(fn, mocks = 2) {
  const children = [];
  for (let i = 0; i < mocks; i += 1) {
    const child = spawnMock(["sleep", "30"]);
    children.push(child);
  }
  try {
    await fn(children);
  } finally {
    for (const child of children) killMock(child);
  }
}

test("1. consumer exits before feeder", async () => {
  const dead = spawnSync("sleep", ["0.5"]);
  assert.equal(dead.status, 0);
  const feeder = spawnMock(["sleep", "30"]);
  const result = runCleanup([
    { name: "consumer", pid: dead.pid },
    { name: "feeder", pid: feeder.pid },
  ]);
  killMock(feeder);
  const parsed = parseStdout(result.stdout);
  assert.equal(result.status, 0);
  assert.equal(parsed.rc, 0);
  assert.equal(parsed.consumer, null);
  assert.equal(parsed.feeder, null);
  assert.ok(await waitGone(feeder.pid), "feeder must be gone after cleanup");
});

test("2. nonexistent pids do not fail", () => {
  const result = runCleanup([
    { name: "consumer", pid: 999999 },
    { name: "feeder", pid: 999998 },
  ]);
  const parsed = parseStdout(result.stdout);
  assert.equal(result.status, 0);
  assert.equal(parsed.rc, 0);
  assert.equal(parsed.consumer, null);
  assert.equal(parsed.feeder, null);
});

test("3. normal EXIT cleanup", async () => {
  await withMocks(async (children) => {
    const [consumer, feeder] = children;
    const result = runCleanup([
      { name: "consumer", pid: consumer.pid },
      { name: "feeder", pid: feeder.pid },
    ]);
    const parsed = parseStdout(result.stdout);
    assert.equal(result.status, 0);
    assert.equal(parsed.rc, 0);
    assert.equal(parsed.consumer, null);
    assert.equal(parsed.feeder, null);
    assert.ok(await waitGone(consumer.pid));
    assert.ok(await waitGone(feeder.pid));
  });
});

test("4. TERM cleanup within bounded grace", async () => {
  await withMocks(async (children) => {
    const [consumer] = children;
    const start = Date.now();
    const result = runCleanup([{ name: "consumer", pid: consumer.pid }], {
      termTenths: 10,
      killTenths: 5,
    });
    const parsed = parseStdout(result.stdout);
    const elapsed = Date.now() - start;
    assert.equal(result.status, 0);
    assert.equal(parsed.rc, 0);
    assert.equal(parsed.consumer, null);
    assert.ok(await waitGone(consumer.pid));
    assert.ok(elapsed < 5000, `TERM cleanup bounded under 5s, took ${elapsed}ms`);
  });
});

test("5. repeated cleanup idempotence", async () => {
  await withMocks(async (children) => {
    const [consumer, feeder] = children;
    const first = runCleanup([
      { name: "consumer", pid: consumer.pid },
      { name: "feeder", pid: feeder.pid },
    ]);
    assert.equal(parseStdout(first.stdout).rc, 0);
    const second = runCleanup([]);
    assert.equal(parseStdout(second.stdout).rc, 0);
    assert.ok(await waitGone(consumer.pid));
    assert.ok(await waitGone(feeder.pid));
  });
});

test("6. stubborn child requiring bounded escalation", async () => {
  const stubborn = spawn("sh", ["-c", "trap '' TERM INT; exec sleep 30"], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  const start = Date.now();
  const result = runCleanup([{ name: "feeder", pid: stubborn.pid }], {
    termTenths: 5,
    killTenths: 5,
  });
  const parsed = parseStdout(result.stdout);
  const elapsed = Date.now() - start;
  assert.equal(result.status, 0);
  assert.equal(parsed.rc, 0);
  assert.equal(parsed.feeder, null);
  assert.ok(await waitGone(stubborn.pid), "stubborn feeder must be killed by escalation");
  assert.ok(elapsed < 5000, `escalation bounded under 5s, took ${elapsed}ms`);
});
