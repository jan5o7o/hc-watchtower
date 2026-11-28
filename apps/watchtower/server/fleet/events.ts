// Layer 2c — the subscription manager.
//
// hc has one stream for the whole fleet: `hc events --json` prints a snapshot
// line, then one line per change on any machine. So this hub is one process,
// not one socket per machine, and it has no per-pane bookkeeping: every event
// is an invalidation signal, and the response to it is one `hc ls` read of all
// machines. The read is authoritative, so coalescing loses nothing.
//
// What the old per-socket design did (a subscription set per machine, reconnects
// with backoff, pane-scoped subscribe gymnastics) is now FleetStream's job in
// `hc.ts`, where the transport lives.
import { FleetStream, type HcEvent } from './hc';
import { refreshAll } from './snapshot';

export interface HubEvent {
  machineId: string;
  kind: string;
  at: number;
}

export interface EventHubOptions {
  /** Called for every accepted event, before the coalesced fleet re-read. */
  onEvent?: (event: HubEvent) => void;
  /** Backoff for reconnects, in ms. */
  backoffMs?: number[];
  /** How long to coalesce a burst of events before re-reading the fleet. */
  refreshDebounceMs?: number;
}

export class EventHub {
  private stream: FleetStream | null = null;
  private readonly backoff?: number[];
  private readonly debounceMs: number;
  private readonly onEvent?: (event: HubEvent) => void;
  private refreshTimer?: ReturnType<typeof setTimeout>;

  constructor(opts: EventHubOptions = {}) {
    this.backoff = opts.backoffMs;
    this.debounceMs = opts.refreshDebounceMs ?? 250;
    this.onEvent = opts.onEvent;
  }

  /**
   * Starts the fleet stream. One hc stream covers every machine, including ones
   * added to the core after boot — there is nothing per-machine to subscribe to.
   */
  start(): void {
    if (this.stream) return;
    this.stream = new FleetStream({
      onEvent: (event) => this.handle(event),
      backoffMs: this.backoff,
      onState: (state, detail) => {
        if (state === 'down') console.error(`  hc stream down: ${detail ?? 'unknown'}`);
      },
    });
    this.stream.start();
  }

  private handle(event: HcEvent): void {
    // Attribution for the browser's sake only: the address prefix is the machine
    // (`machine-a-hc/t7`, or nothing on the core's own host), and the refresh below
    // is fleet-wide regardless. Nothing is written down — the table that used to
    // record events was append-only and never read.
    const slash = event.terminal.indexOf('/');
    const machineId = slash > 0 ? event.terminal.slice(0, slash) : 'local';
    this.onEvent?.({ machineId, kind: event.type, at: Date.now() });
    this.scheduleRefresh();
  }

  /**
   * A burst of events (a terminal start emits several) becomes one fleet read.
   * The read is authoritative, so coalescing loses nothing.
   */
  private scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      // Failures keep the previous cache: refreshAll never throws.
      void refreshAll().catch(() => undefined);
    }, this.debounceMs);
    this.refreshTimer.unref?.();
  }

  stop(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.stream?.stop();
    this.stream = null;
  }
}
