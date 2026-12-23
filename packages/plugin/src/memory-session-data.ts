import type {
  HostReadonlySessionData,
  HostSessionData,
  HostSessionDataService,
  HostSessionEvent,
  HostSessionHeader,
} from "./host-types.ts";

class ReadonlyMemorySessionView implements HostReadonlySessionData {
  constructor(private readonly source: MemorySessionData) {}

  get header(): HostSessionHeader {
    return this.source.header;
  }

  get inheritedEventCount(): number {
    return this.source.inheritedEventCount;
  }

  get seq(): number {
    return this.source.seq;
  }

  get isEmpty(): boolean {
    return this.source.isEmpty;
  }

  readEvents(fromSeq?: number, toSeqExclusive?: number): Promise<readonly HostSessionEvent[]> {
    return this.source.readEvents(fromSeq, toSeqExclusive);
  }

  eventAt(seq: number): HostSessionEvent | undefined {
    return this.source.eventAt(seq);
  }

  snapshotEvents(fromSeq?: number, toSeqExclusive?: number): readonly HostSessionEvent[] {
    return this.source.snapshotEvents(fromSeq, toSeqExclusive);
  }

  readonlyView(): HostReadonlySessionData {
    return this;
  }

  getState(key: string): unknown {
    return this.source.getState(key);
  }

  getStates(keys?: readonly string[] | ReadonlySet<string>): unknown {
    return this.source.getStates(keys);
  }

  fork(childId: string, options: unknown): Promise<HostSessionData> {
    return this.source.fork(childId, options);
  }
}

/**
 * Pure in-memory array-backed SessionData matching BSH's structural ArraySessionData contract.
 * Used with `ctx.agents.createFromData()` to run ephemeral swarm agents with zero disk I/O,
 * zero native flock overhead, and zero desktop sidebar pollution.
 */
export class MemorySessionData implements HostSessionData {
  readonly header: HostSessionHeader;
  readonly inheritedEventCount = 0;
  readonly #service: HostSessionDataService;
  private readonly events: HostSessionEvent[] = [];
  private snapshot: readonly HostSessionEvent[] | undefined;
  private view: HostReadonlySessionData | undefined;

  constructor(
    sessionId: string,
    service: HostSessionDataService,
    options: { readonly cwd?: string; readonly origin?: "subagent" | "side" | "rewind" } = {},
  ) {
    this.header = Object.freeze({
      version: 4,
      id: sessionId,
      createdAt: Date.now(),
      isSeeded: false,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
    });
    this.#service = service;
  }

  get seq(): number {
    return this.events.length;
  }

  get isEmpty(): boolean {
    return this.events.length === 0;
  }

  eventAt(seq: number): HostSessionEvent | undefined {
    return this.events[seq];
  }

  snapshotEvents(fromSeq = 0, toSeqExclusive = this.events.length): readonly HostSessionEvent[] {
    if (fromSeq === 0 && toSeqExclusive === this.events.length) {
      this.snapshot ??= Object.freeze([...this.events]);
      return this.snapshot;
    }
    return Object.freeze(this.events.slice(fromSeq, toSeqExclusive));
  }

  readEvents(fromSeq = 0, toSeqExclusive = this.events.length): Promise<readonly HostSessionEvent[]> {
    return Promise.resolve(this.snapshotEvents(fromSeq, toSeqExclusive));
  }

  readonlyView(): HostReadonlySessionData {
    this.view ??= new ReadonlyMemorySessionView(this);
    return this.view;
  }

  getState(key: string): unknown {
    return this.#service.getState(this, key);
  }

  getStates(keys?: readonly string[] | ReadonlySet<string>): unknown {
    return this.#service.getStates(this, keys);
  }

  append(events: readonly HostSessionEvent[]): void {
    for (const event of events) {
      this.events.push(event);
    }
    this.snapshot = undefined;
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    // Deterministically release ephemeral in-memory events on dispose.
    this.events.length = 0;
    this.snapshot = undefined;
    return Promise.resolve();
  }

  fork(_childId: string, _options: unknown): Promise<HostSessionData> {
    return Promise.reject(new Error(`MemorySessionData "${this.header.id}" does not support fork.`));
  }
}
