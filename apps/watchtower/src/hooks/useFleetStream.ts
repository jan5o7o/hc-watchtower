// Live invalidation from the gateway's websocket.
//
// The gateway sends `{type:'fleet-changed', machineId, kind, at}` whenever a
// herdr event lands. This hook turns that into a TanStack Query invalidation so
// the tree refetches through the normal, authoritative path — the socket
// carries the *signal*, never the state, which keeps one source of truth.
//
// The 10 s poll in `useFleet` stays on as a safety net: if the socket drops
// mid-session the UI still refreshes, just more slowly. The returned status is
// shown in the UI so a dead stream is visible rather than silent.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type StreamStatus = 'connecting' | 'open' | 'closed';

/** Reconnect backoff, capped; it resets on a successful open. */
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

export function useFleetStream(): StreamStatus {
  const client = useQueryClient();
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const attempt = useRef(0);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    let disposed = false;

    const url = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`;

    const connect = () => {
      if (disposed) return;
      setStatus('connecting');
      socket = new WebSocket(url);

      socket.onopen = () => {
        attempt.current = 0;
        setStatus('open');
      };

      socket.onmessage = (message) => {
        try {
          const data = JSON.parse(String(message.data)) as { type?: string };
          if (data.type === 'fleet-changed') void client.invalidateQueries({ queryKey: ['fleet'] });
        } catch {
          /* a malformed frame must not break the stream */
        }
      };

      socket.onclose = () => {
        if (disposed) return;
        setStatus('closed');
        const delay = BACKOFF_MS[Math.min(attempt.current, BACKOFF_MS.length - 1)];
        attempt.current += 1;
        timer = window.setTimeout(connect, delay);
      };

      socket.onerror = () => {
        // onclose follows; let it own the retry so there is one retry path.
        socket?.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      socket?.close();
    };
  }, [client]);

  return status;
}
