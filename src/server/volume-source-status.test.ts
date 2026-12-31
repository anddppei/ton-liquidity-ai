import assert from "node:assert/strict";
import test from "node:test";
import { assessVolumeSourceStatus } from "./volume-source-status.js";

test("volume source status fails closed when no operator registry is configured", () => {
  assert.deepEqual(assessVolumeSourceStatus(null), {
    configured: false,
    configuredSourceCount: 0,
    independentProviderGroupCount: 0,
    pipelineActive: false,
    status: "unconfigured",
  });
});

test("volume source status never claims ingestion is active from configuration alone", () => {
  assert.deepEqual(assessVolumeSourceStatus([
    { sourceId: "indexer-a", providerGroup: "operator-a" },
    { sourceId: "indexer-b", providerGroup: "operator-b" },
    { sourceId: "indexer-c", providerGroup: "operator-b" },
  ]), {
    configured: true,
    configuredSourceCount: 3,
    independentProviderGroupCount: 2,
    pipelineActive: false,
    status: "configuration_only",
  });
});
