import test from "node:test";
import assert from "node:assert/strict";
import {
  readStonV1Redemption,
  type StonV1MasterchainAnchor,
  type StonV1PinnedRead,
  type StonV1ReadProvider,
} from "./stonfi-v1-read-provider.js";

const anchor: StonV1MasterchainAnchor = {
  seqno: 123456,
  rootHash: "a".repeat(64),
};

function pinned<T>(value: T): StonV1PinnedRead<T> {
  return { anchor: { ...anchor }, value };
}

function provider(overrides: Partial<StonV1ReadProvider> = {}): StonV1ReadProvider {
  return {
    source: "https://toncenter.com/api/v2",
    getMasterchainAnchor: async () => ({ ...anchor }),
    getLpWalletAddress: async (pool, owner, seqno) => {
      assert.equal(pool, "EQPool");
      assert.equal(owner, "EQOwner");
      assert.equal(seqno, anchor.seqno);
      return pinned("EQLpWallet");
    },
    getLpMinterData: async (pool, seqno) => {
      assert.equal(pool, "EQPool");
      assert.equal(seqno, anchor.seqno);
      return pinned({ totalSupplyRaw: "10000000000" });
    },
    getLpWalletData: async (wallet, seqno) => {
      assert.equal(wallet, "EQLpWallet");
      assert.equal(seqno, anchor.seqno);
      return pinned({
        walletAddress: wallet,
        ownerAddress: "EQOwner",
        jettonMasterAddress: "EQPool",
        balanceRaw: "5000000000",
      });
    },
    getExpectedLiquidity: async (pool, amount, seqno) => {
      assert.equal(pool, "EQPool");
      assert.equal(amount, "2500000000");
      assert.equal(seqno, anchor.seqno);
      return pinned({ amount0Raw: "1234500000", amount1Raw: "987654" });
    },
    ...overrides,
  };
}

const input = {
  provider: provider(),
  poolAddress: "EQPool",
  ownerAddress: "EQOwner",
  token0Address: "EQToken0",
  token1Address: "EQToken1",
  token0Decimals: 9,
  token1Decimals: 6,
  lpTokenDecimals: 9,
  lpTokenAmountRaw: "2500000000",
  now: () => Date.parse("2026-12-27T13:00:00.000Z"),
};

test("reads and normalizes all STON.fi V1 values at one masterchain anchor", async () => {
  const result = await readStonV1Redemption(input);
  assert.equal(result.dex, "stonfi");
  assert.equal(result.poolId, "EQPool");
  assert.equal(result.lpTokenAmount, 2.5);
  assert.equal(result.totalLpSupply, 10);
  assert.equal(result.redeemedToken0Amount, 1.2345);
  assert.equal(result.redeemedToken1Amount, 0.987654);
  assert.equal(result.observedAt, "2026-12-27T13:00:00.000Z");
});

test("rejects a provider read that ignores the pinned masterchain seqno", async () => {
  const bad = provider({
    getExpectedLiquidity: async () => ({
      anchor: { ...anchor, seqno: anchor.seqno + 1 },
      value: { amount0Raw: "1234500000", amount1Raw: "987654" },
    }),
  });
  await assert.rejects(
    readStonV1Redemption({ ...input, provider: bad }),
    /not read at the pinned masterchain anchor/,
  );
});

test("rejects a provider read with a different root hash at the same seqno", async () => {
  const bad = provider({
    getLpMinterData: async () => ({
      anchor: { ...anchor, rootHash: "b".repeat(64) },
      value: { totalSupplyRaw: "10000000000" },
    }),
  });
  await assert.rejects(
    readStonV1Redemption({ ...input, provider: bad }),
    /not read at the pinned masterchain anchor/,
  );
});

test("rejects mismatched wallet owner or LP minter returned by chain reads", async () => {
  const wrongOwner = provider({
    getLpWalletData: async () => pinned({
      walletAddress: "EQLpWallet",
      ownerAddress: "EQAttacker",
      jettonMasterAddress: "EQPool",
      balanceRaw: "5000000000",
    }),
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: wrongOwner }), /owner does not match/);

  const wrongMaster = provider({
    getLpWalletData: async () => pinned({
      walletAddress: "EQLpWallet",
      ownerAddress: "EQOwner",
      jettonMasterAddress: "EQOtherPool",
      balanceRaw: "5000000000",
    }),
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: wrongMaster }), /jetton master does not match/);
});

test("rejects position amounts above wallet balance and malformed anchors", async () => {
  const insufficient = provider({
    getLpWalletData: async () => pinned({
      walletAddress: "EQLpWallet",
      ownerAddress: "EQOwner",
      jettonMasterAddress: "EQPool",
      balanceRaw: "1000000000",
    }),
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: insufficient }), /wallet balance/);

  const invalidAnchor = provider({
    getMasterchainAnchor: async () => ({ seqno: -1, rootHash: "bad" }),
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: invalidAnchor }), /seqno/);
});

test("rejects unsafe provider URLs, invalid token identity, and invalid LP amount", async () => {
  await assert.rejects(readStonV1Redemption({
    ...input,
    provider: provider({ source: "http://toncenter.com/api/v2" }),
  }), /HTTPS/);
  await assert.rejects(readStonV1Redemption({
    ...input,
    token1Address: input.token0Address,
  }), /distinct/);
  await assert.rejects(readStonV1Redemption({
    ...input,
    lpTokenAmountRaw: "1.5",
  }), /positive atomic integer/);
});

test("propagates provider failures without falling back to fabricated values", async () => {
  const failing = provider({
    getLpMinterData: async () => { throw new Error("RPC unavailable"); },
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: failing }), /RPC unavailable/);
});

test("accepts canonical TON base64 root hashes and compares by hash bytes", async () => {
  const hexRoot = "ab".repeat(32);
  const base64Root = Buffer.from(hexRoot, "hex").toString("base64");
  const mixedEncoding = provider({
    getMasterchainAnchor: async () => ({ seqno: anchor.seqno, rootHash: hexRoot }),
    getLpWalletAddress: async () => ({
      anchor: { seqno: anchor.seqno, rootHash: base64Root },
      value: "EQLpWallet",
    }),
    getLpMinterData: async () => ({
      anchor: { seqno: anchor.seqno, rootHash: base64Root },
      value: { totalSupplyRaw: "10000000000" },
    }),
    getLpWalletData: async () => ({
      anchor: { seqno: anchor.seqno, rootHash: base64Root },
      value: {
        walletAddress: "EQLpWallet",
        ownerAddress: "EQOwner",
        jettonMasterAddress: "EQPool",
        balanceRaw: "5000000000",
      },
    }),
    getExpectedLiquidity: async () => ({
      anchor: { seqno: anchor.seqno, rootHash: base64Root },
      value: { amount0Raw: "1234500000", amount1Raw: "987654" },
    }),
  });
  const result = await readStonV1Redemption({ ...input, provider: mixedEncoding });
  assert.equal(result.lpTokenAmount, 2.5);
});

test("rejects malformed or non-canonical base64 root hashes", async () => {
  const malformed = provider({
    getMasterchainAnchor: async () => ({ seqno: anchor.seqno, rootHash: "A".repeat(43) }),
  });
  await assert.rejects(readStonV1Redemption({ ...input, provider: malformed }), /canonical base64|32-byte/);
});

test("rejects oversized LP redemption amounts before calling the provider", async () => {
  let called = false;
  const instrumented = provider({
    getMasterchainAnchor: async () => {
      called = true;
      return { ...anchor };
    },
  });
  const above256Bits = (1n << 256n).toString();
  await assert.rejects(
    readStonV1Redemption({ ...input, provider: instrumented, lpTokenAmountRaw: above256Bits }),
    /256-bit raw amount limit/,
  );
  await assert.rejects(
    readStonV1Redemption({ ...input, provider: instrumented, lpTokenAmountRaw: "9".repeat(10_000) }),
    /bounded positive atomic integer/,
  );
  assert.equal(called, false);
});

