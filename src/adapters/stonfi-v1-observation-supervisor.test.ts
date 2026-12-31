import test from "node:test";
import assert from "node:assert/strict";
import { StonV1ObservationSupervisor } from "./stonfi-v1-observation-supervisor.js";
import type { StonV1ObservationHealth } from "./stonfi-v1-observation-health.js";
import type { StonV1ObservationResult } from "./stonfi-v1-observation-loop.js";

function health(status: StonV1ObservationHealth["status"] = "fresh_contiguous"): StonV1ObservationHealth {
  return {
    status, historySize: 1, latestSeqno: 10, latestObservedAt: "2026-12-27T13:00:00.000Z",
    ageMs: 0, maxAgeMs: 30_000, gapsDetected: 0, skippedMasterchainBlocks: 0,
    coverage: "retained_window_only",
  };
}

const accepted: StonV1ObservationResult = {
  accepted: true, transition: undefined, masterchainSeqno: 10,
  observedAt: "2026-12-27T13:00:00.000Z", sequenceGap: false,
  seqnoDelta: null, skippedMasterchainBlocks: null, elapsedMs: null,
  reserveDiagnostic: null,
  reserveDiagnosticPersistence: "not_requested",
};

test("coalesces concurrent manual cycles into one observation and health read", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let observations = 0;
  let healthReads = 0;
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000,
    now: () => 100,
    runObservation: async () => { observations += 1; await gate; return accepted; },
    readHealth: async () => { healthReads += 1; return health(); },
  });

  const first = supervisor.runCycle();
  const second = supervisor.runCycle();
  assert.equal(first, second);
  await Promise.resolve();
  assert.equal(observations, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(a.status, "healthy");
  assert.equal(healthReads, 1);
  assert.equal(supervisor.diagnostics.cyclesCompleted, 1);
});

test("fails closed when observation is rejected and never reports healthy", async () => {
  const rejected: StonV1ObservationResult = {
    accepted: false, stage: "read", code: "provider_read_failed",
  };
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000,
    now: () => 100,
    runObservation: async () => rejected,
    readHealth: async () => health("stale"),
  });
  const cycle = await supervisor.runCycle();
  assert.equal(cycle.status, "degraded");
  assert.equal(cycle.failureCode, "observation_rejected");
  assert.equal(supervisor.diagnostics.consecutiveFailures, 1);
});

test("fresh data with gaps is degraded, not silently treated as continuous", async () => {
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000,
    now: () => 100,
    runObservation: async () => accepted,
    readHealth: async () => health("fresh_with_gaps"),
  });
  const cycle = await supervisor.runCycle();
  assert.equal(cycle.status, "degraded");
  assert.equal(cycle.failureCode, "health_gaps");
});

test("maps retained-history health states to distinct sanitized failure codes", async () => {
  const cases: Array<[StonV1ObservationHealth["status"], string]> = [
    ["no_data", "health_no_data"],
    ["stale", "health_stale"],
    ["fresh_with_gaps", "health_gaps"],
    ["invalid_data", "health_invalid_data"],
    ["unavailable", "health_storage_unavailable"],
  ];
  for (const [status, expected] of cases) {
    const supervisor: StonV1ObservationSupervisor = new StonV1ObservationSupervisor({
      intervalMs: 1000,
      now: () => 100,
      runObservation: async (): Promise<StonV1ObservationResult> => accepted,
      readHealth: async () => health(status),
    });
    const cycle: Awaited<ReturnType<StonV1ObservationSupervisor["runCycle"]>> = await supervisor.runCycle();
    assert.equal(cycle.status, "degraded");
    assert.equal(cycle.failureCode, expected);
  }
});

test("health exceptions are sanitized and the next successful cycle clears failure streak", async () => {
  let fail = true;
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000,
    now: () => 100,
    runObservation: async () => accepted,
    readHealth: async () => {
      if (fail) throw new Error("https://user:secret@provider.invalid");
      return health();
    },
  });
  const first = await supervisor.runCycle();
  assert.equal(first.failureCode, "health_check_failed");
  assert.equal(JSON.stringify(first).includes("secret"), false);
  fail = false;
  const second = await supervisor.runCycle();
  assert.equal(second.status, "healthy");
  assert.equal(supervisor.diagnostics.consecutiveFailures, 0);
});

test("stop prevents rescheduling and waits for the in-flight cycle", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let observations = 0;
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 5,
    now: () => 100,
    runObservation: async () => { observations += 1; await gate; return accepted; },
    readHealth: async () => health(),
  });
  supervisor.start();
  supervisor.start();
  const stopped = supervisor.stop();
  assert.equal(supervisor.diagnostics.status, "stopping");
  release();
  await stopped;
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(supervisor.diagnostics.status, "stopped");
  assert.equal(observations, 1);
});

test("stop drains a manually started cycle even when the supervisor was never started", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let observations = 0;
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000,
    now: () => 100,
    runObservation: async () => { observations += 1; await gate; return accepted; },
    readHealth: async () => health(),
  });
  const cycle = supervisor.runCycle();
  await Promise.resolve();
  const stopped = supervisor.stop();
  assert.equal(supervisor.diagnostics.status, "stopping");
  await assert.rejects(supervisor.runCycle(), /supervisor is stopping/);
  release();
  const result = await cycle;
  await stopped;
  assert.equal(result.status, "healthy");
  assert.equal(supervisor.diagnostics.status, "stopped");
  assert.equal(observations, 1);
});

test("validates fixed-delay cadence", () => {
  assert.throws(() => new StonV1ObservationSupervisor({
    intervalMs: 0, runObservation: async () => accepted, readHealth: async () => health(),
  }), /intervalMs must be a positive safe integer/);
});

test("diagnostics return defensive nested copies", async () => {
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000, now: () => 100,
    runObservation: async () => accepted,
    readHealth: async () => health(),
  });
  await supervisor.runCycle();
  const exposed = supervisor.diagnostics;
  exposed.lastCycle!.health!.status = "invalid_data";
  assert.equal(supervisor.diagnostics.lastCycle!.health!.status, "fresh_contiguous");
});

test("invalid clock is represented without non-finite timestamps", async () => {
  const supervisor = new StonV1ObservationSupervisor({
    intervalMs: 1000, now: () => Number.NaN,
    runObservation: async () => accepted,
    readHealth: async () => health(),
  });
  const cycle = await supervisor.runCycle();
  assert.equal(cycle.failureCode, "clock_invalid");
  assert.equal(cycle.startedAtMs, null);
  assert.equal(cycle.completedAtMs, null);
  assert.equal(cycle.durationMs, null);
});
