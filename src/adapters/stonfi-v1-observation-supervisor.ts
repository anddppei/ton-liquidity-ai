import type { StonV1ObservationHealth } from "./stonfi-v1-observation-health.js";
import type { StonV1ObservationResult } from "./stonfi-v1-observation-loop.js";

export type StonV1SupervisorStatus = "stopped" | "running" | "stopping";

export interface StonV1ObservationCycle {
  startedAtMs: number | null;
  completedAtMs: number | null;
  durationMs: number | null;
  observation: StonV1ObservationResult | null;
  health: StonV1ObservationHealth | null;
  status: "healthy" | "degraded";
  failureCode: "observation_rejected" | "health_check_failed" | "health_no_data" | "health_stale" | "health_gaps" | "health_invalid_data" | "health_storage_unavailable" | "clock_invalid" | null;
}

export interface StonV1ObservationSupervisorDiagnostics {
  status: StonV1SupervisorStatus;
  cycleInFlight: boolean;
  cyclesCompleted: number;
  consecutiveFailures: number;
  lastCycle: StonV1ObservationCycle | null;
}

/**
 * Serial supervisor for a single configured STON.fi V1 observation pipeline.
 *
 * Scheduling is fixed-delay (the next cycle starts only after the prior cycle
 * and health assessment finish), so slow RPC/storage work never overlaps.
 * A concurrent manual tick joins the active cycle instead of duplicating it.
 * This is process-local orchestration: it is not a distributed lease, durable
 * scheduler, provider watchdog, TON proof verifier, or trading authorization.
 */
export class StonV1ObservationSupervisor {
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly runObservation: () => Promise<StonV1ObservationResult>;
  private readonly readHealth: (nowMs: number) => Promise<StonV1ObservationHealth>;
  private status: StonV1SupervisorStatus = "stopped";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<StonV1ObservationCycle> | undefined;
  private stopPromise: Promise<void> | undefined;
  private cyclesCompleted = 0;
  private consecutiveFailures = 0;
  private lastCycle: StonV1ObservationCycle | null = null;

  constructor(input: {
    intervalMs: number;
    now?: () => number;
    runObservation: () => Promise<StonV1ObservationResult>;
    readHealth: (nowMs: number) => Promise<StonV1ObservationHealth>;
  }) {
    if (!Number.isSafeInteger(input.intervalMs) || input.intervalMs < 1) {
      throw new RangeError("intervalMs must be a positive safe integer");
    }
    this.intervalMs = input.intervalMs;
    this.now = input.now ?? Date.now;
    this.runObservation = input.runObservation;
    this.readHealth = input.readHealth;
  }

  get diagnostics(): StonV1ObservationSupervisorDiagnostics {
    return {
      status: this.status,
      cycleInFlight: this.inFlight !== undefined,
      cyclesCompleted: this.cyclesCompleted,
      consecutiveFailures: this.consecutiveFailures,
      lastCycle: this.lastCycle ? structuredClone(this.lastCycle) : null,
    };
  }

  /** Starts immediately; repeated calls while running are harmless. */
  start(): void {
    if (this.status === "running") return;
    if (this.status === "stopping") {
      throw new Error("STON.fi observation supervisor is stopping");
    }
    this.status = "running";
    void this.runCycle().finally(() => this.scheduleNext());
  }

  /**
   * Runs one cycle. Concurrent callers receive the same promise/result.
   * A rejected observation or failed health read is represented as degraded;
   * provider/storage exception text is deliberately never retained.
   */
  runCycle(): Promise<StonV1ObservationCycle> {
    if (this.status === "stopping") {
      return Promise.reject(new Error("STON.fi observation supervisor is stopping"));
    }
    if (this.inFlight) return this.inFlight;

    const operation = this.executeCycle();
    this.inFlight = operation;
    void operation.finally(() => {
      if (this.inFlight === operation) this.inFlight = undefined;
    }).catch(() => undefined);
    return operation;
  }

  /** Stops future scheduling and waits for the current read/persist cycle. */
  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    if (this.status === "stopped" && !this.inFlight) return Promise.resolve();
    this.status = "stopping";
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.stopPromise = (async () => {
      if (this.inFlight) await this.inFlight;
      this.status = "stopped";
      this.stopPromise = undefined;
    })();
    return this.stopPromise;
  }

  private readClock(): number | null {
    try {
      const value = this.now();
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  private async executeCycle(): Promise<StonV1ObservationCycle> {
    const startedAtMs = this.readClock();
    let observation: StonV1ObservationResult | null = null;
    let health: StonV1ObservationHealth | null = null;
    let failureCode: StonV1ObservationCycle["failureCode"] = null;

    if (startedAtMs === null) {
      failureCode = "clock_invalid";
    } else {
      try {
        observation = await this.runObservation();
        if (!observation.accepted) failureCode = "observation_rejected";
      } catch {
        failureCode = "observation_rejected";
      }
      try {
        const healthNow = this.readClock();
        if (healthNow === null) {
          failureCode ??= "clock_invalid";
        } else {
          health = await this.readHealth(healthNow);
          const healthFailure: Partial<Record<StonV1ObservationHealth["status"], StonV1ObservationCycle["failureCode"]>> = {
            no_data: "health_no_data",
            fresh_with_gaps: "health_gaps",
            stale: "health_stale",
            invalid_data: "health_invalid_data",
            unavailable: "health_storage_unavailable",
          };
          failureCode ??= healthFailure[health.status] ?? null;
        }
      } catch {
        failureCode ??= "health_check_failed";
      }
    }

    const completedAtMs = this.readClock();
    const cycle: StonV1ObservationCycle = {
      startedAtMs,
      completedAtMs,
      durationMs: startedAtMs !== null && completedAtMs !== null
        ? Math.max(0, completedAtMs - startedAtMs)
        : null,
      observation,
      health,
      status: failureCode === null ? "healthy" : "degraded",
      failureCode,
    };
    this.cyclesCompleted += 1;
    this.consecutiveFailures = failureCode === null ? 0 : this.consecutiveFailures + 1;
    this.lastCycle = cycle;
    return cycle;
  }

  private scheduleNext(): void {
    if (this.status !== "running") return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.runCycle().finally(() => this.scheduleNext());
    }, this.intervalMs);
  }
}
