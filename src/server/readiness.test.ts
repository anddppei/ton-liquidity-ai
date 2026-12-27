import test from "node:test";
import assert from "node:assert/strict";
import { assessServerReadiness } from "./readiness.js";

test("production is not ready with process-local storage", () => {
  assert.deepEqual(
    assessServerReadiness("production", { kind: "process_memory", durable: false, restartSafe: false }),
    { ready: false, status: "degraded", reason: "durable_persistence_required" },
  );
});

test("production requires both durability and restart safety", () => {
  assert.equal(
    assessServerReadiness("production", { kind: "postgres", durable: true, restartSafe: false }).ready,
    false,
  );
  assert.equal(
    assessServerReadiness("production", { kind: "postgres", durable: false, restartSafe: true }).ready,
    false,
  );
});

test("verified durable storage can be ready in production", () => {
  assert.deepEqual(
    assessServerReadiness("production", { kind: "postgres", durable: true, restartSafe: true }),
    { ready: true, status: "ready" },
  );
});

test("local research mode remains available with memory storage", () => {
  assert.deepEqual(
    assessServerReadiness("development", { kind: "process_memory", durable: false, restartSafe: false }),
    { ready: true, status: "ready" },
  );
});
