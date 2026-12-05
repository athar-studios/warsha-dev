// The shell reports the daemon's two listeners as separate config keys. This pins that the client
// the provider builds dials the EVENTS listener for `/events` (P1: it used to dial the RPC base,
// which the daemon refuses, so push updates silently never arrived).
import { render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClientProvider, useClient } from './ClientContext';

const CONFIG: Record<string, string> = {
  daemon_url: 'http://127.0.0.1:36063/',
  daemon_ws_url: 'ws://127.0.0.1:37645/',
  daemon_token: 'shell-reported-token-123',
};

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (_cmd: string, args?: { key?: string }) => CONFIG[args?.key ?? ''] ?? ''),
}));

class RecordingSocket {
  static urls: string[] = [];
  onmessage: unknown = null;
  onerror: unknown = null;
  onclose: unknown = null;
  constructor(url: string) {
    RecordingSocket.urls.push(url);
  }
  send(): void {}
  close(): void {}
}

function Probe({
  onClient,
}: {
  onClient: (c: NonNullable<ReturnType<typeof useClient>>) => void;
}): null {
  const client = useClient();
  React.useEffect(() => {
    if (client) onClient(client);
  }, [client, onClient]);
  return null;
}

describe('ClientProvider event endpoint wiring', () => {
  beforeEach(() => {
    RecordingSocket.urls = [];
    vi.stubGlobal('WebSocket', RecordingSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds a client whose event stream dials daemon_ws_url, not daemon_url', async () => {
    const seen: Array<NonNullable<ReturnType<typeof useClient>>> = [];
    render(
      <ClientProvider>
        <Probe onClient={(c) => seen.push(c)} />
      </ClientProvider>
    );
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));

    seen[0].watchEvents({ onEvent: () => undefined }).close();

    expect(RecordingSocket.urls).toEqual(['ws://127.0.0.1:37645/events']);
    expect(RecordingSocket.urls.join(' ')).not.toContain('36063');
    expect(RecordingSocket.urls.join(' ')).not.toContain(CONFIG.daemon_token);
  });
});
