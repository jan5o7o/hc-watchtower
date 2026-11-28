// Data access for the fleet tree.
//
// M1 is read-only and poll-based: `/api/fleet` every 10 s. M2 replaces the poll
// with a websocket invalidation signal, so nothing here should assume the data
// is fresh beyond the last fetch.
//
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { FleetMachine, FleetResult, Health } from '../types';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * Human delta for `last_seen`. `now` is passed in rather than read here so a
 * single tick refreshes every row at once and the render stays deterministic.
 */
export function formatAgo(timestamp: number | null, now: number): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return 'never seen';
  const delta = Math.max(0, now - timestamp);
  if (delta < 5_000) return 'just now';
  if (delta < MINUTE) return `${Math.floor(delta / 1_000)}s ago`;
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)}m ago`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)}h ago`;
  return `${Math.floor(delta / DAY)}d ago`;
}

/** Ticking clock for the "12s ago" labels. */
export function useNow(periodMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), periodMs);
    return () => window.clearInterval(timer);
  }, [periodMs]);
  return now;
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal,
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return (await res.json()) as T;
}

export async function fetchFleet(signal?: AbortSignal): Promise<FleetResult> {
  const machines = await getJson<FleetMachine[]>('/api/fleet', signal);
  if (!Array.isArray(machines)) throw new Error('/api/fleet did not return an array');
  return { machines };
}

export function useFleet() {
  return useQuery({
    queryKey: ['fleet'],
    queryFn: ({ signal }) => fetchFleet(signal),
    refetchInterval: 10_000,
  });
}

export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => getJson<Health>('/api/health', signal),
    refetchInterval: 15_000,
  });
}
