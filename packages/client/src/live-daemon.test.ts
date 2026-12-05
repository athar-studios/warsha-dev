// @warsha/client — the event stream against a REAL `warshad` process (P1).
//
// Every other client test stubs the transport. This one spawns the actual daemon binary and drives
// the shipped `WarshaClient` over real sockets, because the one defect that stubs cannot see is a
// client dialling the wrong listener: the daemon serves JSON-RPC and `/events` on two different
// ports (`warshad.endpoint` publishes `rpc_url` and `ws_url` separately), and `watchEvents` used to
// dial the RPC base, so a push-first screen got a refused handshake and silently fell back to polling.
//
// It needs a built daemon, so it runs only when `WARSHA_LIVE_DAEMON_BIN` names one:
//   cargo build -p warshad && WARSHA_LIVE_DAEMON_BIN=target/debug/warshad pnpm --filter @warsha/client test:live
// Without the variable the suite is reported as skipped — it is never a silent pass.

import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createClient, type RunId, type WarshaEvent } from './index';

const BIN = process.env.WARSHA_LIVE_DAEMON_BIN ?? '';
const TOKEN = 'live-daemon-owner-token-7d41';

interface Endpoint {
  rpcUrl: string;
  wsUrl: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `predicate` until it holds or `ms` elapse; the failure names what was awaited. */
async function until(what: string, predicate: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe.skipIf(BIN === '')('the event stream against a real warshad', () => {
  let dir = '';
  let child: ChildProcess | null = null;
  let endpoint: Endpoint = { rpcUrl: '', wsUrl: '' };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'warsha-live-'));
    const data = join(dir, 'data');
    const config = join(dir, 'config.toml');
    writeFileSync(
      config,
      [
        `data_dir = "${data}"`,
        `socket_path = "${join(dir, 'warshad.sock')}"`,
        'http_port = 0',
        'ws_port = 0',
        'bind_host = "127.0.0.1"',
        `auth_token = "${TOKEN}"`,
        'allowed_origins = ["http://localhost:5173"]',
      ].join('\n')
    );
    // The CLI ports win over the file, so both are pinned to 0 (OS-chosen) explicitly.
    child = spawn(BIN, ['--config', config, '--foreground', '--http-port', '0', '--ws-port', '0'], {
      env: { ...process.env, WARSHA_LLM_PROVIDER: 'fake' },
      stdio: 'ignore',
    });
    const file = join(data, 'warshad.endpoint');
    let parsed: { rpc_url?: string; ws_url?: string } = {};
    await until(
      'the daemon to publish warshad.endpoint',
      () => {
        try {
          parsed = JSON.parse(readFileSync(file, 'utf8')) as typeof parsed;
          return typeof parsed.rpc_url === 'string' && typeof parsed.ws_url === 'string';
        } catch {
          return false;
        }
      },
      20000
    );
    endpoint = { rpcUrl: parsed.rpc_url ?? '', wsUrl: parsed.ws_url ?? '' };
  }, 30000);

  afterAll(() => {
    child?.kill('SIGTERM');
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  });

  it('serves RPC and /events on different listeners', () => {
    expect(new URL(endpoint.rpcUrl).port).not.toBe(new URL(endpoint.wsUrl).port);
  });

  it('pushes a run start and a gate decision to watchEvents, the same events runs.events holds', async () => {
    const client = createClient(endpoint.rpcUrl, TOKEN, endpoint.wsUrl);
    const received: WarshaEvent[] = [];
    const errors: string[] = [];
    const stream = client.watchEvents({
      onEvent: (event) => received.push(event),
      onError: (error) => errors.push(error.message),
    });
    try {
      const project = await client.createProject('Live Stream Shop', 'a stream to watch', 'en');
      const run = await client.startRun(project.id, 'build the live shop');
      const runId: RunId = run.id;
      const forRun = (): WarshaEvent[] => received.filter((event) => event.runId === runId);

      await until('the pipeline to reach gate A over the socket', () =>
        forRun().some((event) => event.stage === 'gate_a' && event.kind === 'stage_started')
      );
      await client.approveGate(runId, 'gate_a');
      await until('the gate decision over the socket', () =>
        forRun().some((event) => event.kind === 'gate_decision')
      );

      // Delivery, not bus internals: every pushed frame is an event the store also holds.
      const stored = await client.getRunEvents(runId);
      const storedIds = new Set(stored.map((event) => event.id));
      expect(forRun().length).toBeGreaterThanOrEqual(3);
      for (const event of forRun()) expect(storedIds.has(event.id)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      stream.close();
    }
  }, 30000);

  it('a client given only the RPC base cannot reach /events (the defect this fixes)', async () => {
    const client = createClient(endpoint.rpcUrl, TOKEN);
    const errors: string[] = [];
    const stream = client.watchEvents({
      onEvent: () => undefined,
      onError: (e) => errors.push(e.message),
    });
    try {
      await until('the refused handshake', () => errors.length > 0, 5000);
      expect(errors.join(' ')).toContain('Event stream');
    } finally {
      stream.close();
    }
  });
});
