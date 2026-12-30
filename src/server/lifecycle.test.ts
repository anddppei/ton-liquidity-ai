import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { listenWithCleanup } from "./lifecycle.js";

test("listener startup waits until the port is bound", async () => {
  const server = createServer((_req, res) => res.end("ok"));
  await listenWithCleanup(server, 0, async () => {
    assert.fail("persistence must remain open after successful bind");
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  assert.ok(address.port > 0);
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test("port conflict closes persistence exactly once and preserves the bind failure", async () => {
  const occupied = createServer();
  await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  const address = occupied.address();
  assert.ok(address && typeof address !== "string");
  const contender = createServer();
  let closeCount = 0;
  await assert.rejects(
    listenWithCleanup(contender, address.port, async () => { closeCount += 1; }),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "EADDRINUSE",
  );
  assert.equal(closeCount, 1);
  await new Promise<void>((resolve, reject) => occupied.close((error) => error ? reject(error) : resolve()));
});

test("a released listener port can be bound again", async () => {
  const first = createServer();
  await listenWithCleanup(first, 0, async () => undefined);
  const address = first.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => first.close((error) => error ? reject(error) : resolve()));
  const second = createServer();
  await listenWithCleanup(second, address.port, async () => undefined);
  await new Promise<void>((resolve, reject) => second.close((error) => error ? reject(error) : resolve()));
});