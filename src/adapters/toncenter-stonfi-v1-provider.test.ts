import test from "node:test";
import assert from "node:assert/strict";
import { Address, beginCell } from "@ton/core";
import { readStonV1Redemption } from "./stonfi-v1-read-provider.js";
import { createTonCenterStonV1ReadProvider } from "./toncenter-stonfi-v1-provider.js";
import { readStonV1PoolState } from "./stonfi-v1-pool-state.js";

const owner = Address.parse(`0:${"11".repeat(32)}`).toRawString();
const pool = Address.parse(`0:${"22".repeat(32)}`).toRawString();
const lpWallet = Address.parse(`0:${"33".repeat(32)}`).toRawString();
const token0 = Address.parse(`0:${"44".repeat(32)}`).toRawString();
const token1 = Address.parse(`0:${"55".repeat(32)}`).toRawString();
const rootHash = Buffer.alloc(32, 0x66).toString("base64");
const fileHash = Buffer.alloc(32, 0x77).toString("base64");
const emptyCell = beginCell().endCell().toBoc().toString("base64");

function addressSlice(address: string): ["slice", string] {
  return ["slice", beginCell().storeAddress(Address.parse(address)).endCell().toBoc().toString("base64")];
}

function response(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: status >= 200 && status < 300, result }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(calls: Array<{ url: string; init?: RequestInit }> = []): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push(init ? { url, init } : { url });
    if (url.endsWith("/getMasterchainInfo")) {
      return response({
        last: {
          workchain: -1,
          shard: "-9223372036854775808",
          seqno: 123456,
          root_hash: rootHash,
          file_hash: fileHash,
        },
      });
    }
    const body = JSON.parse(String(init?.body)) as {
      address: string;
      method: string;
      stack: string[][];
      seqno: number;
    };
    assert.equal(body.seqno, 123456);
    assert.equal(body.address.includes(":"), true);
    const block_id = {
      workchain: 0,
      shard: "0",
      seqno: 987,
      root_hash: rootHash,
      file_hash: fileHash,
    };
    switch (body.method) {
      case "get_pool_data":
        return response({
          exit_code: 0,
          stack: [
            ["num", "9000000000"], ["num", "12000000000"],
            addressSlice(token0), addressSlice(token1),
            ["num", "20"], ["num", "5"], ["num", "3"],
            addressSlice(owner), ["num", "100"], ["num", "200"],
          ],
          block_id,
        });
      case "get_wallet_address":
        assert.deepEqual(body.stack[0]?.[0], "slice");
        return response({
          exit_code: 0,
          stack: [addressSlice(lpWallet)],
          block_id,
        });
      case "get_jetton_data":
        return response({
          exit_code: 0,
          stack: [
            ["num", "10000000000"],
            ["num", "1"],
            addressSlice(owner),
            ["cell", emptyCell],
            ["cell", emptyCell],
          ],
          block_id,
        });
      case "get_expected_liquidity":
        assert.deepEqual(body.stack, [["num", "2500000000"]]);
        return response({
          exit_code: 0,
          stack: [["num", "1234500000"], ["num", "987654"]],
          block_id,
        });
      case "get_wallet_data":
        return response({
          exit_code: 0,
          stack: [
            ["num", "5000000000"],
            addressSlice(owner),
            addressSlice(pool),
            ["cell", emptyCell],
          ],
          block_id,
        });
      default:
        throw new Error(`Unexpected method ${body.method}`);
    }
  };
}

test("TON Center provider reads STON.fi V1 redemption at one historical masterchain seqno", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = createTonCenterStonV1ReadProvider({
    apiKey: "test-secret-key",
    fetchImpl: mockFetch(calls),
  });
  const result = await readStonV1Redemption({
    provider,
    poolAddress: pool,
    ownerAddress: owner,
    token0Address: token0,
    token1Address: token1,
    token0Decimals: 9,
    token1Decimals: 6,
    lpTokenDecimals: 9,
    lpTokenAmountRaw: "2500000000",
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });

  assert.equal(result.lpTokenAmount, 2.5);
  assert.equal(result.totalLpSupply, 10);
  assert.equal(result.redeemedToken0Amount, 1.2345);
  assert.equal(result.redeemedToken1Amount, 0.987654);
  assert.equal(result.blockContext?.masterchainSeqno, 123456);
  assert.equal(result.blockContext?.executionBlocks.length, 4);
  assert.deepEqual(
    result.blockContext?.executionBlocks.map((block) => block.method).sort(),
    ["get_expected_liquidity", "get_jetton_data", "get_wallet_address", "get_wallet_data"].sort(),
  );
  assert.equal(result.blockContext?.executionBlocks[0]?.workchain, 0);
  assert.equal(calls.length, 5);
  const getterCalls = calls.filter((call) => call.url.endsWith("/runGetMethod"));
  assert.equal(getterCalls.length, 4);
  for (const call of getterCalls) {
    assert.equal(call.init?.method, "POST");
    assert.equal((call.init?.headers as Record<string, string>)["X-API-Key"], "test-secret-key");
    const body = JSON.parse(String(call.init?.body)) as { seqno: number };
    assert.equal(body.seqno, 123456);
    assert.equal(new URL(call.url).search, "");
  }
});

test("TON Center provider redacts upstream error text that may contain credentials", async () => {
  const secret = "sensitive-api-key-should-never-escape";
  const fetchImpl: typeof fetch = async () => response({
    ok: false,
    code: 401,
    error: `Unauthorized request https://provider.example/api?key=${secret}`,
  }, 401);
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await assert.rejects(
    provider.getMasterchainAnchor(),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 401, code 401/);
      assert.equal(error.message.includes(secret), false);
      assert.equal(error.message.includes("provider.example"), false);
      return true;
    },
  );
});

test("TON Center provider fails closed on non-zero getter exit code", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/getMasterchainInfo")) {
      return response({ last: { seqno: 123456, root_hash: rootHash } });
    }
    return response({
      exit_code: 11,
      stack: [],
      block_id: {
        workchain: 0,
        shard: "0",
        seqno: 987,
        root_hash: rootHash,
        file_hash: fileHash,
      },
    });
  };
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await assert.rejects(
    provider.getLpMinterData(pool, 123456),
    /exited with code 11/,
  );
});

test("TON Center provider rejects malformed stack entries and invalid configuration", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    if (String(input).endsWith("/getMasterchainInfo")) {
      return response({ last: { seqno: 123456, root_hash: rootHash } });
    }
    return response({
      exit_code: 0,
      stack: [["slice", "not-a-boc"]],
      block_id: {
        workchain: 0,
        shard: "0",
        seqno: 987,
        root_hash: rootHash,
        file_hash: fileHash,
      },
    });
  };
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await assert.rejects(provider.getLpWalletAddress(pool, owner, 123456));
  assert.throws(() => createTonCenterStonV1ReadProvider({
    baseUrl: "http://toncenter.com/api/v2",
  }), /HTTPS/);
  for (const baseUrl of [
    "https://user:password@toncenter.com/api/v2",
    "https://toncenter.com/api/v2?api_key=secret",
    "https://toncenter.com/api/v2#credential-fragment",
  ]) {
    assert.throws(
      () => createTonCenterStonV1ReadProvider({ baseUrl }),
      /without credentials, query, or fragment/,
      `unsafe TON Center base URL must be rejected: ${baseUrl}`,
    );
  }
  assert.throws(() => createTonCenterStonV1ReadProvider({ timeoutMs: 99 }), /timeoutMs/);
});


test("TON Center provider sends requests to the canonicalized validated base URL", async () => {
  const requestedUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    requestedUrls.push(String(input));
    return response({ last: { seqno: 123456, root_hash: rootHash } });
  };
  const provider = createTonCenterStonV1ReadProvider({
    baseUrl: "https://toncenter.com/api/v2/../api/v2/",
    fetchImpl,
  });
  await provider.getMasterchainAnchor();
  assert.deepEqual(requestedUrls, ["https://toncenter.com/api/api/v2/getMasterchainInfo"]);
});


test("TON Center provider reads pinned STON.fi V1 reserves and separates LP fee from protocol fees", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl: mockFetch(calls) });
  const state = await readStonV1PoolState({
    provider,
    poolAddress: pool,
    now: () => Date.parse("2026-12-27T13:00:00.000Z"),
  });
  assert.equal(state.reserve0Raw, "9000000000");
  assert.equal(state.reserve1Raw, "12000000000");
  assert.equal(state.lpFeeRaw, "20");
  assert.equal(state.protocolFeeRaw, "5");
  assert.equal(state.referralFeeRaw, "3");
  assert.equal(state.lpFeeRate, 0.002);
  assert.equal(state.masterchainAnchor.seqno, 123456);
  assert.ok(state.executionBlock);
  const getter = calls.find((call) => call.url.endsWith("/runGetMethod"));
  assert.ok(getter);
  const body = JSON.parse(String(getter.init?.body)) as { method: string; seqno: number };
  assert.equal(body.method, "get_pool_data");
  assert.equal(body.seqno, 123456);
});


test("TON Center provider rejects non-JSON media types before parsing the body", async () => {
  const fetchImpl: typeof fetch = async () => new Response("<html>not json</html>", {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await assert.rejects(
    provider.getMasterchainAnchor(),
    /content-type must be application\/json or application\/\*\+json/,
  );
});

test("TON Center provider accepts JSON media types with parameters", async () => {
  const body = JSON.stringify({
    ok: true,
    result: { last: { seqno: 123456, root_hash: rootHash } },
  });
  const fetchImpl: typeof fetch = async () => new Response(body, {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  assert.equal((await provider.getMasterchainAnchor()).seqno, 123456);
});

test("TON Center provider rejects declared response bodies above the configured limit", async () => {
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({
    ok: true,
    result: { last: { seqno: 123456, root_hash: rootHash } },
  }), {
    headers: {
      "content-type": "application/json",
      "content-length": "2048",
    },
  });
  const provider = createTonCenterStonV1ReadProvider({
    maxResponseBytes: 1024,
    fetchImpl,
  });
  await assert.rejects(provider.getMasterchainAnchor(), /exceeds the 1024-byte limit/);
});

test("TON Center provider enforces the response limit while streaming", async () => {
  const fetchImpl: typeof fetch = async () => new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1025));
        controller.close();
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
  const provider = createTonCenterStonV1ReadProvider({
    maxResponseBytes: 1024,
    fetchImpl,
  });
  await assert.rejects(provider.getMasterchainAnchor(), /exceeds the 1024-byte limit/);
});

test("TON Center provider rejects invalid UTF-8 and invalid response-size configuration", async () => {
  const fetchImpl: typeof fetch = async () => new Response(
    new Uint8Array([0xc3, 0x28]),
    { headers: { "content-type": "application/json" } },
  );
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await assert.rejects(provider.getMasterchainAnchor(), /invalid UTF-8 JSON/);
  assert.throws(() => createTonCenterStonV1ReadProvider({ maxResponseBytes: 512 }), /maxResponseBytes/);
  assert.throws(() => createTonCenterStonV1ReadProvider({ apiKey: "bad\nkey" }), /control characters/);
  assert.throws(() => createTonCenterStonV1ReadProvider({ apiKey: "bad\u007fkey" }), /control characters/);
});


test("TON Center provider accepts a valid numeric Content-Length header", async () => {
  const body = JSON.stringify({
    ok: true,
    result: { last: { seqno: 123456, root_hash: rootHash } },
  });
  const fetchImpl: typeof fetch = async () => new Response(body, {
    headers: {
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(body).byteLength),
    },
  });
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  const anchor = await provider.getMasterchainAnchor();
  assert.equal(anchor.seqno, 123456);
});


test("TON Center provider bounds getter integers to non-negative TVM 257-bit values", async () => {
  const makeProvider = (totalSupply: string) => {
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).endsWith("/getMasterchainInfo")) {
        return response({ last: { seqno: 123456, root_hash: rootHash } });
      }
      return response({
        exit_code: 0,
        stack: [
          ["num", totalSupply],
          ["num", "0"],
          addressSlice(owner),
          ["cell", emptyCell],
          ["cell", emptyCell],
        ],
        block_id: {
          workchain: 0,
          shard: "0",
          seqno: 987,
          root_hash: rootHash,
          file_hash: fileHash,
        },
      });
    };
    return createTonCenterStonV1ReadProvider({ fetchImpl });
  };

  const maximum = ((1n << 256n) - 1n).toString();
  const validProvider = makeProvider(maximum);
  const anchor = await validProvider.getMasterchainAnchor();
  const valid = await validProvider.getLpMinterData(pool, anchor.seqno);
  assert.equal(valid.value.totalSupplyRaw, maximum);

  const oversizedTextProvider = makeProvider("9".repeat(79));
  const oversizedAnchor = await oversizedTextProvider.getMasterchainAnchor();
  await assert.rejects(
    oversizedTextProvider.getLpMinterData(pool, oversizedAnchor.seqno),
    /exceeds the TVM integer range/,
  );

  const outOfRangeProvider = makeProvider((1n << 256n).toString());
  const outOfRangeAnchor = await outOfRangeProvider.getMasterchainAnchor();
  await assert.rejects(
    outOfRangeProvider.getLpMinterData(pool, outOfRangeAnchor.seqno),
    /exceeds the non-negative TVM integer range/,
  );
});

test("TON Center provider bounds direct expected-liquidity inputs before RPC", async () => {
  let getterCalls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    if (String(input).endsWith("/getMasterchainInfo")) {
      return response({ last: { seqno: 123456, root_hash: rootHash } });
    }
    getterCalls += 1;
    return response({
      exit_code: 0,
      stack: [[ "num", "1" ], [ "num", "1" ]],
      block_id: {
        workchain: 0, shard: "0", seqno: 987,
        root_hash: rootHash, file_hash: fileHash,
      },
    });
  };
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  await provider.getMasterchainAnchor();
  const above256Bits = (1n << 256n).toString();
  await assert.rejects(
    provider.getExpectedLiquidity(pool, above256Bits, 123456),
    /256-bit raw amount limit/,
  );
  await assert.rejects(
    provider.getExpectedLiquidity(pool, "9".repeat(10_000), 123456),
    /bounded non-negative atomic integer/,
  );
  assert.equal(getterCalls, 0);
});

test("TON Center provider rejects conflicting roots for a previously seen masterchain seqno", async () => {
  let anchorReads = 0;
  const conflictingRoot = Buffer.alloc(32, 0x88).toString("base64");
  const fetchImpl: typeof fetch = async () => {
    anchorReads += 1;
    return response({
      last: {
        seqno: 123456,
        root_hash: anchorReads === 1 ? rootHash : conflictingRoot,
      },
    });
  };
  const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
  const first = await provider.getMasterchainAnchor();
  assert.equal(first.rootHash, Buffer.alloc(32, 0x66).toString("hex"));
  await assert.rejects(
    provider.getMasterchainAnchor(),
    /conflicting masterchain roots for the same seqno/,
  );
});

test("TON Center provider aborts a stalled request at the configured deadline", async () => {
  let aborted = false;
  const fetchImpl: typeof fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) throw new Error("request signal missing");
    const onAbort = () => {
      aborted = true;
      reject(new DOMException("Aborted", "AbortError"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  const provider = createTonCenterStonV1ReadProvider({ timeoutMs: 100, fetchImpl });
  await assert.rejects(provider.getMasterchainAnchor(), /timed out after 100ms/);
  assert.equal(aborted, true);
});

test("TON Center hard deadline rejects fetch implementations that ignore AbortSignal", async () => {
  const fetchImpl: typeof fetch = async () => new Promise<Response>(() => {
    // Deliberately never settles and ignores the supplied AbortSignal.
  });
  const provider = createTonCenterStonV1ReadProvider({ timeoutMs: 100, fetchImpl });
  await assert.rejects(
    provider.getMasterchainAnchor(),
    /timed out after 100ms/,
  );
});

test("TON Center request deadline also covers a stalled response body", async () => {
  let aborted = false;
  const fetchImpl: typeof fetch = async (_input, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error("request signal missing");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const onAbort = () => {
          aborted = true;
          controller.error(new DOMException("Aborted", "AbortError"));
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      },
    });
    return new Response(body, {
      headers: { "content-type": "application/json" },
    });
  };
  const provider = createTonCenterStonV1ReadProvider({ timeoutMs: 100, fetchImpl });
  await assert.rejects(provider.getMasterchainAnchor(), /timed out after 100ms/);
  assert.equal(aborted, true);
});

test("TON Center provider rejects non-canonical or out-of-range execution block identifiers", async () => {
  const invalidBlocks = [
    { workchain: 2 ** 31, shard: "0", seqno: 987 },
    { workchain: 0.5, shard: "0", seqno: 987 },
    { workchain: 0, shard: "01", seqno: 987 },
    { workchain: 0, shard: "-0", seqno: 987 },
    { workchain: 0, shard: "9223372036854775808", seqno: 987 },
    { workchain: 0, shard: "0", seqno: Number.MAX_SAFE_INTEGER + 1 },
  ];
  for (const invalid of invalidBlocks) {
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).endsWith("/getMasterchainInfo")) {
        return response({ last: { seqno: 123456, root_hash: rootHash } });
      }
      return response({
        exit_code: 0,
        stack: [addressSlice(lpWallet)],
        block_id: { ...invalid, root_hash: rootHash, file_hash: fileHash },
      });
    };
    const provider = createTonCenterStonV1ReadProvider({ fetchImpl });
    await provider.getMasterchainAnchor();
    await assert.rejects(provider.getLpWalletAddress(pool, owner, 123456), /execution block/, `accepted invalid block: ${JSON.stringify(invalid)}`);
  }
});
