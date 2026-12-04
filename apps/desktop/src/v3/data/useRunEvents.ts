import type { RunId, RunStreamSync, WarshaClient, WarshaEvent } from '@warsha/client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useClient } from '../app/ClientContext';

import type { HookResult, HookStatus } from './types';

export interface UseRunEventsOptions {
  sinceSeq?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
}

export function useRunEvents(
  runId?: RunId | string | null,
  options?: UseRunEventsOptions,
  overrideClient?: WarshaClient | null
): HookResult<WarshaEvent[]> {
  const contextClient = useClient();
  const client = overrideClient !== undefined ? overrideClient : contextClient;

  const [status, setStatus] = useState<HookStatus>('loading');
  const [data, setData] = useState<WarshaEvent[] | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [nonce, setNonce] = useState(0);

  const initialBackoff = options?.initialBackoffMs ?? 100;
  const maxBackoff = options?.maxBackoffMs ?? 2000;

  const reload = useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  const cursorRef = useRef<number | undefined>(options?.sinceSeq);
  const backoffRef = useRef<number>(initialBackoff);
  const eventsRef = useRef<WarshaEvent[]>([]);

  useEffect(() => {
    cursorRef.current = options?.sinceSeq;
  }, [options?.sinceSeq]);

  useEffect(() => {
    if (!client || !runId) {
      setStatus('empty');
      setData([]);
      return undefined;
    }

    let active = true;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    setStatus('loading');
    setError(null);
    backoffRef.current = initialBackoff;
    eventsRef.current = [];
    cursorRef.current = options?.sinceSeq;

    const pollOrSubscribe = async () => {
      try {
        const [sync, persisted]: [RunStreamSync, WarshaEvent[]] = await Promise.all([
          client.subscribeRun(runId as RunId, cursorRef.current),
          // Full history is read on mount/resync only, not on every safety poll.
          eventsRef.current.length === 0
            ? Promise.resolve().then(() => client.getRunEvents(runId as RunId)).catch(() => [])
            : Promise.resolve([]),
        ]);

        if (!active) return;

        cursorRef.current = sync.seq;
        backoffRef.current = initialBackoff;

        if (sync.resync_required || sync.gap_detected) {
          // Resync: replace events on resync_required or gap
          eventsRef.current = sync.events;
        } else if (sync.events.length > 0) {
          eventsRef.current = [...eventsRef.current, ...sync.events];
        }

        const byId = new Map<string, WarshaEvent>();
        for (const event of persisted) byId.set(event.id, event);
        for (const event of eventsRef.current) byId.set(event.id, event);
        const currentEvents = [...byId.values()];
        eventsRef.current = currentEvents;
        setError(null);
        setData(currentEvents);
        setStatus(currentEvents.length === 0 ? 'empty' : 'ready');
        // subscribeRun returns a snapshot, not a persistent stream. Continue from
        // its cursor so asynchronous intake pauses and gate entry stay visible.
        timerId = setTimeout(() => {
          if (active) void pollOrSubscribe();
        }, 30_000);
      } catch (err) {
        if (!active) return;
        const errObj = err instanceof Error ? err : new Error(String(err));
        setError(errObj);
        setStatus('error');

        // Reconnect with backoff
        const nextBackoff = Math.min(backoffRef.current * 2, maxBackoff);
        backoffRef.current = nextBackoff;
        timerId = setTimeout(() => {
          if (active) {
            void pollOrSubscribe();
          }
        }, nextBackoff);
      }
    };

    const stream = typeof client.watchEvents === 'function' ? client.watchEvents({
      runId: runId as RunId,
      sinceSeq: cursorRef.current,
      onEvent: (event) => {
        if (!active) return;
        const rows = new Map(eventsRef.current.map((row) => [row.id, row]));
        rows.set(event.id, event);
        eventsRef.current = [...rows.values()];
        if (event.seq !== undefined) cursorRef.current = Math.max(cursorRef.current ?? 0, event.seq);
        setData(eventsRef.current);
        setStatus('ready');
        setError(null);
      },
      onResyncRequired: () => { eventsRef.current = []; void pollOrSubscribe(); },
      onGap: () => { eventsRef.current = []; void pollOrSubscribe(); },
    }) : null;
    void pollOrSubscribe();

    return () => {
      stream?.close();
      active = false;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
      // Unsubscribe on unmount
      const clientWithUnsub = client as unknown as { unsubscribeRun?: (id: RunId) => void };
      if (typeof clientWithUnsub.unsubscribeRun === 'function') {
        clientWithUnsub.unsubscribeRun(runId as RunId);
      }
    };
  }, [client, runId, initialBackoff, maxBackoff, nonce]);

  return { status, data, error, reload };
}
