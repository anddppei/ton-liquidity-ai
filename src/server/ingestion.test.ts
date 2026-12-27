import test from "node:test";
import assert from "node:assert/strict";
import { isNewerSnapshot } from "./ingestion.js";

test("accepts the first observation for a pool only when its timestamp is valid", () => {
  assert.equal(isNewerSnapshot("2026-12-27T12:00:00Z", undefined), true);
  assert.equal(isNewerSnapshot("not-a-date", undefined), false);
});
test("accepts only strictly newer observations", () => {
  const current = "2026-12-27T12:00:00Z";
  assert.equal(isNewerSnapshot("2026-12-27T12:00:01Z", current), true);
  assert.equal(isNewerSnapshot(current, current), false);
  assert.equal(isNewerSnapshot("2026-12-27T11:59:59Z", current), false);
});
test("rejects invalid candidate and current timestamps", () => {
  assert.equal(isNewerSnapshot("not-a-date", "2026-12-27T12:00:00Z"), false);
  assert.equal(isNewerSnapshot("2026-12-27T12:00:00Z", "not-a-date"), false);
});

test("rejects normalized impossible calendar dates instead of ordering them", () => {
  assert.equal(isNewerSnapshot("2026-02-30T12:00:00Z", undefined), false);
  assert.equal(isNewerSnapshot("2026-12-27T12:00:00Z", "2026-02-30T12:00:00Z"), false);
  assert.equal(isNewerSnapshot("2026-12-27T12:00:00+24:00", undefined), false);
});
