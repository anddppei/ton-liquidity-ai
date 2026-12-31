import assert from "node:assert/strict";
import test from "node:test";
import { readTrustedPoolVolumeSources } from "./trusted-volume-sources.js";

const valid = JSON.stringify([
  { sourceId: "stonfi-api", providerGroup: "stonfi-indexer" },
  { sourceId: "tonapi", providerGroup: "tonapi-indexer" },
  { sourceId: "toncenter", providerGroup: "toncenter-node" },
]);

test("trusted volume registry is absent by default and parses operator mappings", () => {
  assert.equal(readTrustedPoolVolumeSources({}), null);
  const registry = readTrustedPoolVolumeSources({ POOL_VOLUME_TRUSTED_SOURCES_JSON: valid });
  assert.deepEqual(registry, [
    { sourceId: "stonfi-api", providerGroup: "stonfi-indexer" },
    { sourceId: "tonapi", providerGroup: "tonapi-indexer" },
    { sourceId: "toncenter", providerGroup: "toncenter-node" },
  ]);
  assert.ok(Object.isFrozen(registry));
  assert.ok(Object.isFrozen(registry?.[0]));
});

test("trusted volume registry rejects malformed, oversized and structurally invalid JSON", () => {
  for (const raw of ["", "{", "{}", "[]", "null", " ".repeat(16_385)]) {
    assert.throws(() => readTrustedPoolVolumeSources({ POOL_VOLUME_TRUSTED_SOURCES_JSON: raw }));
  }
  assert.throws(() => readTrustedPoolVolumeSources({
    POOL_VOLUME_TRUSTED_SOURCES_JSON: JSON.stringify([{ sourceId: "a", providerGroup: "a" }]),
  }), /between 2 and 50/);
  assert.throws(() => readTrustedPoolVolumeSources({
    POOL_VOLUME_TRUSTED_SOURCES_JSON: JSON.stringify(Array.from({ length: 51 }, (_, i) => ({
      sourceId: `source-${i}`, providerGroup: `group-${i}`,
    }))),
  }), /between 2 and 50/);
});

test("trusted volume registry rejects duplicate IDs, unsafe identifiers and unknown fields", () => {
  const cases = [
    [{ sourceId: "a", providerGroup: "one" }, { sourceId: "a", providerGroup: "two" }],
    [{ sourceId: " bad", providerGroup: "one" }, { sourceId: "b", providerGroup: "two" }],
    [{ sourceId: "a", providerGroup: "one\n" }, { sourceId: "b", providerGroup: "two" }],
    [{ sourceId: "a", providerGroup: "one", url: "https://a.example" }, { sourceId: "b", providerGroup: "two" }],
  ];
  for (const entries of cases) {
    assert.throws(() => readTrustedPoolVolumeSources({
      POOL_VOLUME_TRUSTED_SOURCES_JSON: JSON.stringify(entries),
    }));
  }
});

test("trusted volume registry requires at least two distinct provider groups", () => {
  assert.throws(() => readTrustedPoolVolumeSources({
    POOL_VOLUME_TRUSTED_SOURCES_JSON: JSON.stringify([
      { sourceId: "endpoint-a", providerGroup: "same-indexer" },
      { sourceId: "endpoint-b", providerGroup: "same-indexer" },
    ]),
  }), /at least two independent provider groups/);
});
