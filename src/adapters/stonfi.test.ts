import test from "node:test";
import assert from "node:assert/strict";
import { fetchStonPools, inferStonPoolCurve, normalizeStonPool, stonContractLpFeeToFraction, type StonPoolRecord } from "./stonfi.js";

const raw: StonPoolRecord = {
  address: "pool-address", token0_address: "token-a", token1_address: "token-b",
  lp_fee: "20", lp_total_supply_usd: "100000", volume_24h_usd: "25000", deprecated: false,
};

test("STON.fi discovery safely ignores malformed provider records", async () => {
  const payload = { pool_list: [raw, null, { address: "bad", deprecated: false }, { ...raw, deprecated: true }] };
  const fetcher: typeof fetch = async () => new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  const pools = await fetchStonPools(fetcher);
  assert.equal(pools.length, 1);
  assert.equal(pools[0]?.address, raw.address);
});
test("STON.fi discovery rejects an unexpected response schema", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ pools: [] }), { status: 200, headers: { "content-type": "application/json" } });
  await assert.rejects(() => fetchStonPools(fetcher), /pool_list schema/);
});
test("STON.fi normalization requires explicit fee unit resolver", () => {
  const snapshot = normalizeStonPool(raw, stonContractLpFeeToFraction, () => "constant_product", "2026-12-27T12:00:00.000Z");
  assert.equal(snapshot.feeRate, 0.002);
  assert.equal(snapshot.poolCurve, "constant_product");
  assert.equal(snapshot.tvlUsd, 100000);
});
test("STON.fi normalization rejects missing USD TVL", () => {
  assert.throws(() => normalizeStonPool({ ...raw, lp_total_supply_usd: null }, stonContractLpFeeToFraction, () => "constant_product", "2026-12-27T12:00:00.000Z"), /TVL/);
});
test("STON.fi normalization rejects unresolved fee units", () => {
  assert.throws(() => normalizeStonPool(raw, () => null, () => "constant_product", "2026-12-27T12:00:00.000Z"), /fee/);
});

test("STON.fi LP fee converter uses the 10,000 denominator", () => {
  assert.equal(stonContractLpFeeToFraction("20"), 0.002);
  assert.throws(() => stonContractLpFeeToFraction("300"), /integer from 0 to 100/);
});

test("STON.fi curve inference never assumes constant product from missing metadata", () => {
  assert.equal(inferStonPoolCurve(raw), "unknown");
  assert.equal(inferStonPoolCurve({ ...raw, amp: "1000" }), "stable_swap");
  assert.equal(inferStonPoolCurve({ ...raw, amp: "1000", w0: "500000" }), "weighted_stable_swap");
  assert.equal(inferStonPoolCurve({ ...raw, w0: "500000" }), "weighted_constant_product");
});

test("STON.fi discovery rejects an oversized declared response before parsing", async () => {
  const fetcher: typeof fetch = async () => new Response("{}", {
    status: 200,
    headers: { "content-length": String(9 * 1024 * 1024), "content-type": "application/json" },
  });
  await assert.rejects(() => fetchStonPools(fetcher), /size limit/);
});
test("STON.fi discovery rejects non-JSON provider responses", async () => {
  const fetcher: typeof fetch = async () => new Response("<html>error</html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });
  await assert.rejects(() => fetchStonPools(fetcher), /content type/);
});
test("STON.fi discovery rejects an excessive number of pool records", async () => {
  const records = Array.from({ length: 10_001 }, () => raw);
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ pool_list: records }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  await assert.rejects(() => fetchStonPools(fetcher), /record limit/);
});

test("STON.fi discovery rejects a missing content type", async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ pool_list: [] }), { status: 200 });
  await assert.rejects(() => fetchStonPools(fetcher), /content type/);
});
test("STON.fi discovery enforces the byte limit while streaming", async () => {
  const oversizedChunk = new Uint8Array(8 * 1024 * 1024 + 1);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(oversizedChunk);
      controller.close();
    },
  });
  const fetcher: typeof fetch = async () => new Response(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  await assert.rejects(() => fetchStonPools(fetcher), /size limit/);
});
test("STON.fi discovery disables automatic redirects", async () => {
  const fetcher: typeof fetch = async (_input, init) => {
    assert.equal(init?.redirect, "error");
    return new Response(JSON.stringify({ pool_list: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  assert.deepEqual(await fetchStonPools(fetcher), []);
});
