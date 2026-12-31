import assert from "node:assert/strict";
import test from "node:test";
import { readStonV1RuntimeConfig } from "./stonfi-v1-runtime.js";

test("STON.fi observation runtime is disabled by default", () => {
  assert.equal(readStonV1RuntimeConfig({}), null);
  assert.equal(readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "false" }), null);
});

test("STON.fi observation runtime parses explicit bounded configuration", () => {
  const config = readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true",
    STONFI_V1_POOL_ADDRESS: " pool ",
    STONFI_V1_TOKEN0_MASTER: "token0",
    STONFI_V1_TOKEN1_MASTER: "token1",
    STONFI_V1_POLL_INTERVAL_MS: "15000",
    STONFI_V1_MAX_AGE_MS: "60000",
    STONFI_V1_HISTORY_LIMIT: "500",
    STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS: "250",
    TONCENTER_API_KEY: "test-key",
  });
  assert.deepEqual(config, {
    enabled: true, poolAddress: "pool", token0Master: "token0", token1Master: "token1",
    intervalMs: 15000, maxAgeMs: 60000, historyLimit: 500,
    reserveChangeThresholdBps: 250, tonCenterApiKey: "test-key",
  });
});

test("STON.fi observation runtime rejects partial and malformed configuration", () => {
  assert.throws(() => readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "yes" }), /must be true or false/);
  assert.throws(() => readStonV1RuntimeConfig({ STONFI_V1_ENABLED: "true" }), /requires pool address/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "same", STONFI_V1_TOKEN1_MASTER: "same",
  }), /must be distinct/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "a", STONFI_V1_TOKEN1_MASTER: "b",
    STONFI_V1_POLL_INTERVAL_MS: "0",
  }), /positive integer/);
  assert.throws(() => readStonV1RuntimeConfig({
    STONFI_V1_ENABLED: "true", STONFI_V1_POOL_ADDRESS: "pool",
    STONFI_V1_TOKEN0_MASTER: "a", STONFI_V1_TOKEN1_MASTER: "b",
    STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS: "",
  }), /must not be empty/);
});
