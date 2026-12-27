import test from "node:test";
import assert from "node:assert/strict";
import { readJsonBody, RequestBodyError, isJsonMediaType } from "./request-body.js";

function request(body: Uint8Array, headers: Record<string, string> = { "content-type": "application/json" }) {
  return {
    headers,
    async *[Symbol.asyncIterator]() { yield body; },
  };
}

test("accepts JSON and structured +json media types", async () => {
  assert.equal(isJsonMediaType("application/json; charset=utf-8"), true);
  assert.equal(isJsonMediaType("application/vnd.api+json"), true);
  assert.equal(isJsonMediaType("text/json"), false);
  assert.deepEqual(await readJsonBody(request(Buffer.from('{"ok":true}'))), { ok: true });
});

test("rejects missing and non-JSON content types", async () => {
  await assert.rejects(readJsonBody(request(Buffer.from("{}"), {})), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 415);
  await assert.rejects(readJsonBody(request(Buffer.from("{}"), { "content-type": "text/plain" })), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 415);
});

test("rejects oversized declared and streamed bodies", async () => {
  await assert.rejects(readJsonBody(request(Buffer.from("{}"), {
    "content-type": "application/json", "content-length": "20",
  }), 10), (error: unknown) => error instanceof RequestBodyError && error.status === 413);
  await assert.rejects(readJsonBody(request(Buffer.alloc(11)), 10), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 413);
});

test("rejects empty, malformed JSON, and invalid UTF-8 bodies", async () => {
  await assert.rejects(readJsonBody(request(Buffer.alloc(0))), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 400);
  await assert.rejects(readJsonBody(request(Buffer.from("{"))), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 400);
  await assert.rejects(readJsonBody(request(Uint8Array.from([0xc3, 0x28]))), (error: unknown) =>
    error instanceof RequestBodyError && error.status === 400);
});
