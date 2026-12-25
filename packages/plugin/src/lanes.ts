import { RESERVED_PTC_ENTRY_TOOL, type LaneName, type LaneStats } from "@herbin/dsh-swarm-protocol";

export interface LaneLimits {
  readonly llm: number;
  readonly "io-light": number;
  readonly search: number;
  readonly "exec-heavy": number;
}

export const DEFAULT_LANE_LIMITS: LaneLimits = {
  llm: 16,
  "io-light": 8,
  search: 2,
  "exec-heavy": 1,
};

// 0 disables implicit queue timeouts so callers observe waitingLane/waitingMs and decide when to cancel.
export const DEFAULT_QUEUE_TIMEOUT_MS = 0;

const IO_LIGHT_TOOLS = new Set(["read", "read_image", "web_fetch"]);
const SEARCH_TOOLS = new Set(["grep", "glob", "web_search"]);
const EXEC_HEAVY_TOOLS = new Set(["bash", "pwsh", "write", "edit", "apply_patch", "str_replace_editor"]);

export function classify_tool_lane(toolName: string): LaneName | null {
  // Exemption for structured_output and PTC outer run_code: inner tools.* calls
  // dispatched from run_code enter tools/execute under their own names and lanes.
  // Putting run_code in exec-heavy (limit 1) would deadlock nested bash/edit calls.
  if (toolName === "structured_output" || toolName === RESERVED_PTC_ENTRY_TOOL) return null;
  if (IO_LIGHT_TOOLS.has(toolName)) return "io-light";
  if (SEARCH_TOOLS.has(toolName)) return "search";
  if (EXEC_HEAVY_TOOLS.has(toolName)) return "exec-heavy";
  return "exec-heavy";
}

function create_abort_error(reason: unknown, fallback: string): Error {
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  const message = reason instanceof Error ? reason.message : (typeof reason === "string" && reason ? reason : fallback);
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

interface Waiter {
  resolve: (lease: LaneLease) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
  enqueuedAt: number;
}

export interface LaneLease {
  readonly lane: LaneName;
  readonly queuedMs: number;
  release(): void;
}

class SemaphoreLane {
  private active = 0;
  private _limit: number;
  private readonly queue: Waiter[] = [];

  constructor(
    private readonly name: LaneName,
    limit: number,
  ) {
    this._limit = limit;
  }

  get limit(): number {
    return this._limit;
  }

  set_limit(next: number): void {
    const clamped = Math.max(1, Math.floor(next));
    if (clamped <= this._limit) {
      this._limit = clamped;
      return;
    }
    this._limit = clamped;
    this.dispatch_next();
  }

  stats(): LaneStats {
    return {
      limit: this.limit,
      active: this.active,
      queued: this.queue.length,
    };
  }

  acquire(signal?: AbortSignal, queueTimeoutMs = DEFAULT_QUEUE_TIMEOUT_MS): Promise<LaneLease> {
    if (signal?.aborted) {
      return Promise.reject(create_abort_error(signal.reason, `lane "${this.name}" aborted before enqueue`));
    }
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.create_lease(0));
    }

    return new Promise<LaneLease>((resolve, reject) => {
      const enqueuedAt = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const on_abort = () => {
        this.remove_waiter(waiter);
        waiter.cleanup();
        reject(create_abort_error(signal?.reason, `lane "${this.name}" aborted while queued`));
      };

      const waiter: Waiter = {
        enqueuedAt,
        resolve,
        reject,
        cleanup: () => {
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", on_abort);
        },
      };

      if (queueTimeoutMs > 0) {
        timer = setTimeout(() => {
          this.remove_waiter(waiter);
          waiter.cleanup();
          reject(new Error(`Resource lane "${this.name}" queue timeout after ${queueTimeoutMs} ms.`));
        }, queueTimeoutMs);
      }

      signal?.addEventListener("abort", on_abort, { once: true });
      this.queue.push(waiter);
    });
  }

  private remove_waiter(target: Waiter): void {
    const idx = this.queue.indexOf(target);
    if (idx !== -1) this.queue.splice(idx, 1);
  }

  private create_lease(queuedMs: number): LaneLease {
    let released = false;
    return {
      lane: this.name,
      queuedMs,
      release: () => {
        if (released) return;
        released = true;
        this.active -= 1;
        this.dispatch_next();
      },
    };
  }

  private dispatch_next(): void {
    while (this.active < this.limit && this.queue.length > 0) {
      const next = this.queue.shift()!;
      next.cleanup();
      this.active += 1;
      const queuedMs = Math.max(0, Math.round(performance.now() - next.enqueuedAt));
      next.resolve(this.create_lease(queuedMs));
    }
  }
}

export class LaneScheduler {
  private readonly lanes: Record<LaneName, SemaphoreLane>;
  private readonly queueTimeoutMs: number;

  constructor(limits: Partial<LaneLimits> = {}, queueTimeoutMs = DEFAULT_QUEUE_TIMEOUT_MS) {
    const merged: LaneLimits = { ...DEFAULT_LANE_LIMITS, ...limits };
    this.lanes = {
      llm: new SemaphoreLane("llm", Math.max(1, merged.llm)),
      "io-light": new SemaphoreLane("io-light", Math.max(1, merged["io-light"])),
      search: new SemaphoreLane("search", Math.max(1, merged.search)),
      "exec-heavy": new SemaphoreLane("exec-heavy", Math.max(1, merged["exec-heavy"])),
    };
    this.queueTimeoutMs = queueTimeoutMs;
  }

  acquire(lane: LaneName, signal?: AbortSignal, queueTimeoutMs = this.queueTimeoutMs): Promise<LaneLease> {
    return this.lanes[lane].acquire(signal, queueTimeoutMs);
  }

  async run_in_lane<T>(
    lane: LaneName,
    fn: (lease: LaneLease) => Promise<T>,
    signal?: AbortSignal,
    queueTimeoutMs = this.queueTimeoutMs,
  ): Promise<T> {
    const lease = await this.acquire(lane, signal, queueTimeoutMs);
    try {
      return await fn(lease);
    } finally {
      lease.release();
    }
  }

  stats(): Record<LaneName, LaneStats> {
    return {
      llm: this.lanes.llm.stats(),
      "io-light": this.lanes["io-light"].stats(),
      search: this.lanes.search.stats(),
      "exec-heavy": this.lanes["exec-heavy"].stats(),
    };
  }

  update_limits(partial: Partial<LaneLimits>): Record<LaneName, LaneStats> {
    for (const lane of Object.keys(this.lanes) as LaneName[]) {
      const next = partial[lane];
      if (typeof next === "number") this.lanes[lane].set_limit(next);
    }
    return this.stats();
  }
}
