import test from "node:test";
import assert from "node:assert/strict";
import { assessJettonMetadata, jettonAtomicToDecimal } from "./jetton-metadata.js";

const nowMs = Date.parse("2026-12-27T13:00:00.000Z");
const policy = {
  expectedMasterAddress: "0:token-master",
  trustedResolverIds: ["curated-ton-registry"],
  nowMs,
  maxAgeMs: 60_000,
};
const candidate = {
  masterAddress: "0:token-master",
  resolverId: "curated-ton-registry",
  name: "Example Token",
  symbol: "EXT",
  decimals: 9,
  observedAt: "2026-12-27T12:59:30.000Z",
};

test("accepts fresh metadata from the configured resolver for the exact master", () => {
  const result = assessJettonMetadata(candidate, policy);
  assert.equal(result.status, "ready");
  assert.equal(result.decimals, 9);
  assert.equal(result.masterAddress, candidate.masterAddress);
});

test("rejects wrong master, untrusted resolver, stale and future metadata", () => {
  assert.throws(() => assessJettonMetadata({ ...candidate, masterAddress: "0:other" }, policy), /does not match/);
  assert.throws(() => assessJettonMetadata({ ...candidate, resolverId: "arbitrary-url" }, policy), /not trusted/);
  assert.throws(() => assessJettonMetadata({ ...candidate, observedAt: "2026-12-27T12:00:00.000Z" }, policy), /stale/);
  assert.throws(() => assessJettonMetadata({ ...candidate, observedAt: "2026-12-27T13:00:01.000Z" }, policy), /future-dated/);
});

test("rejects malformed metadata fields, control characters, and unsupported decimals", () => {
  assert.throws(() => assessJettonMetadata({ ...candidate, symbol: "BAD\nSYMBOL" }, policy), /symbol/);
  assert.throws(() => assessJettonMetadata({ ...candidate, decimals: 31 }, policy), /decimals/);
  assert.throws(() => assessJettonMetadata({ ...candidate, name: " Example Token" }, policy), /name/);
  assert.throws(() => assessJettonMetadata({ ...candidate, observedAt: "2026-02-30T12:00:00Z" }, policy), /calendar date|timestamp/);
});

test("converts Jetton atomic amounts exactly without floating point", () => {
  assert.equal(jettonAtomicToDecimal("123456789", 9), "0.123456789");
  assert.equal(jettonAtomicToDecimal("1000000000", 9), "1");
  assert.equal(jettonAtomicToDecimal("1000000001", 9), "1.000000001");
  assert.equal(jettonAtomicToDecimal("42", 0), "42");
  assert.equal(jettonAtomicToDecimal("0", 9), "0");
});

test("rejects malformed or out-of-range atomic values", () => {
  assert.throws(() => jettonAtomicToDecimal("-1", 9), /integer string/);
  assert.throws(() => jettonAtomicToDecimal("01", 9), /integer string/);
  assert.throws(() => jettonAtomicToDecimal((1n << 256n).toString(), 9), /256-bit/);
  assert.throws(() => jettonAtomicToDecimal("1", 31), /decimals/);
});
