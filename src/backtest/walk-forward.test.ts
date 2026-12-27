import test from "node:test";
import assert from "node:assert/strict";
import { createWalkForwardFolds } from "./walk-forward.js";

const observations = (count: number) => Array.from({ length: count }, (_, i) => ({
  timestamp: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
  value: i,
}));

test("creates expanding training windows and strictly later test windows", () => {
  const folds = createWalkForwardFolds(observations(10), 4, 2);
  assert.equal(folds.length, 3);
  assert.deepEqual(folds.map((fold) => [fold.training.length, fold.testing.length]), [[4, 2], [6, 2], [8, 2]]);
  for (const fold of folds) assert.ok(Date.parse(fold.trainingEnd) < Date.parse(fold.testingStart));
});

test("supports a rolling step larger than the test window and caps fold count", () => {
  const folds = createWalkForwardFolds(observations(12), 4, 2, 3, 2);
  assert.equal(folds.length, 2);
  assert.equal(folds[1]!.training.length, 7);
  assert.equal(folds[1]!.testing[0]!.value, 7);
});

test("returns no folds when there is insufficient data", () => {
  assert.deepEqual(createWalkForwardFolds(observations(5), 4, 2), []);
});

test("rejects invalid window settings", () => {
  assert.throws(() => createWalkForwardFolds(observations(10), 0, 2), /minTrainBars/);
  assert.throws(() => createWalkForwardFolds(observations(10), 4, 0), /testBars/);
  assert.throws(() => createWalkForwardFolds(observations(10), 4, 2, 0), /stepBars/);
  assert.throws(() => createWalkForwardFolds(observations(10), 4, 2, 2, 0), /maxFolds/);
});

test("rejects duplicate, unordered, and invalid timestamps", () => {
  assert.throws(() => createWalkForwardFolds([
    { timestamp: "2026-01-01T00:00:00Z" },
    { timestamp: "2026-01-01T00:00:00Z" },
  ], 1, 1), /strictly increasing/);
  assert.throws(() => createWalkForwardFolds([
    { timestamp: "2026-01-01T01:00:00Z" },
    { timestamp: "2026-01-01T00:00:00Z" },
  ], 1, 1), /strictly increasing/);
  assert.throws(() => createWalkForwardFolds([{ timestamp: "invalid" }], 1, 1), /strictly increasing/);
});
