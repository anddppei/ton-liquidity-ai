import { createTonCenterStonV1ReadProvider } from "../adapters/toncenter-stonfi-v1-provider.js";
import { assessStonV1ObservationHealth } from "../adapters/stonfi-v1-observation-health.js";
import { observeStonV1PoolOnce } from "../adapters/stonfi-v1-observation-loop.js";
import { PostgresStonV1StateRepository, type StonV1SqlPool } from "../adapters/stonfi-v1-state-postgres-repository.js";
import { StonV1ObservationSupervisor } from "../adapters/stonfi-v1-observation-supervisor.js";

export interface StonV1RuntimeConfig {
  enabled: true;
  poolAddress: string;
  token0Master: string;
  token1Master: string;
  intervalMs: number;
  maxAgeMs: number;
  historyLimit: number;
  reserveChangeThresholdBps?: number;
  tonCenterBaseUrl?: string;
  tonCenterApiKey?: string;
}

export type StonV1RuntimeEnvironment = Record<string, string | undefined>;

function boundedInteger(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (value === "") throw new RangeError(`${name} must not be empty`);
  if (!/^[1-9][0-9]*$/.test(value)) throw new RangeError(`${name} must be a positive integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`${name} must be between ${min} and ${max}`);
  }
  return parsed;
}

/** Feature is opt-in. Partial or malformed configuration never silently enables ingestion. */
export function readStonV1RuntimeConfig(env: StonV1RuntimeEnvironment): StonV1RuntimeConfig | null {
  const enabled = env.STONFI_V1_ENABLED;
  if (enabled === undefined || enabled === "false") return null;
  if (enabled !== "true") throw new RangeError("STONFI_V1_ENABLED must be true or false");

  const poolAddress = env.STONFI_V1_POOL_ADDRESS?.trim();
  const token0Master = env.STONFI_V1_TOKEN0_MASTER?.trim();
  const token1Master = env.STONFI_V1_TOKEN1_MASTER?.trim();
  if (!poolAddress || !token0Master || !token1Master) {
    throw new RangeError("STON.fi V1 requires pool address and both ordered token master addresses");
  }
  if (poolAddress.length > 256 || token0Master.length > 256 || token1Master.length > 256) {
    throw new RangeError("STON.fi V1 configured addresses exceed the supported length");
  }
  if (token0Master === token1Master) throw new RangeError("STON.fi V1 token master addresses must be distinct");
  const tonCenterApiKey = env.TONCENTER_API_KEY;
  if (tonCenterApiKey !== undefined && tonCenterApiKey.trim() === "") {
    throw new RangeError("TONCENTER_API_KEY must not be empty when provided");
  }
  return {
    enabled: true,
    poolAddress,
    token0Master,
    token1Master,
    intervalMs: boundedInteger(env.STONFI_V1_POLL_INTERVAL_MS, 30_000, "STONFI_V1_POLL_INTERVAL_MS", 1_000, 3_600_000),
    maxAgeMs: boundedInteger(env.STONFI_V1_MAX_AGE_MS, 120_000, "STONFI_V1_MAX_AGE_MS", 1_000, 86_400_000),
    historyLimit: boundedInteger(env.STONFI_V1_HISTORY_LIMIT, 288, "STONFI_V1_HISTORY_LIMIT", 1, 10_000),
    ...(env.STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS !== undefined
      ? { reserveChangeThresholdBps: boundedInteger(env.STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS, 0, "STONFI_V1_RESERVE_CHANGE_THRESHOLD_BPS", 1, 10_000) }
      : {}),
    ...(env.TONCENTER_BASE_URL !== undefined ? { tonCenterBaseUrl: env.TONCENTER_BASE_URL } : {}),
    ...(tonCenterApiKey !== undefined ? { tonCenterApiKey } : {}),
  };
}

/**
 * Holds a session-level PostgreSQL advisory lock for the lifetime of this
 * observer. A dedicated client is required: transaction-scoped locks would
 * be released before the polling loop starts.
 */
export async function acquireStonV1RuntimeLock(
  pool: StonV1SqlPool,
  poolAddress: string,
): Promise<{ fencingToken: string; assertHeld(): Promise<void>; release(): Promise<void> }> {
  const client = await pool.connect();
  let backendPid: number;
  try {
    const result = await client.query<{ acquired: boolean; backend_pid: number }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired, pg_backend_pid() AS backend_pid",
      [poolAddress],
    );
    if (result.rows.length !== 1
      || typeof result.rows[0]?.acquired !== "boolean"
      || !Number.isSafeInteger(result.rows[0]?.backend_pid)
      || (result.rows[0]?.backend_pid ?? 0) <= 0) {
      throw new Error("invalid advisory lock response");
    }
    backendPid = result.rows[0].backend_pid;
    if (!result.rows[0].acquired) {
      client.release();
      throw new Error("STON.fi V1 observer is already active for this pool");
    }
  } catch (error) {
    if (error instanceof Error && error.message === "STON.fi V1 observer is already active for this pool") {
      throw error;
    }
    client.release(error instanceof Error ? error : new Error("advisory lock acquisition failed"));
    throw new Error("STON.fi V1 PostgreSQL observer lock could not be acquired");
  }

  let fencingToken: string;
  try {
    await client.query("BEGIN");
    const tokenResult = await client.query<{ fencing_token: string }>(
      "INSERT INTO stonfi_v1_observer_fences (pool_address, fencing_token) VALUES ($1, 1) " +
      "ON CONFLICT (pool_address) DO UPDATE SET fencing_token = stonfi_v1_observer_fences.fencing_token + 1, " +
      "updated_at = clock_timestamp() WHERE stonfi_v1_observer_fences.fencing_token < 9223372036854775807 " +
      "RETURNING fencing_token::text AS fencing_token",
      [poolAddress],
    );
    if (tokenResult.rows.length !== 1
      || typeof tokenResult.rows[0]?.fencing_token !== "string"
      || !/^[1-9][0-9]*$/.test(tokenResult.rows[0].fencing_token)
      || BigInt(tokenResult.rows[0].fencing_token) > 9_223_372_036_854_775_807n) {
      throw new Error("invalid fencing token response");
    }
    fencingToken = tokenResult.rows[0].fencing_token;
    await client.query("COMMIT");
  } catch {
    try { await client.query("ROLLBACK"); } catch { /* release below discards uncertain sessions */ }
    client.release(new Error("STON.fi V1 fencing token allocation failed"));
    throw new Error("STON.fi V1 observer fencing token could not be allocated");
  }

  let releasePromise: Promise<void> | undefined;
  return {
    fencingToken,
    assertHeld: async () => {
      try {
        const result = await client.query<{ backend_pid: number }>(
          "SELECT pg_backend_pid() AS backend_pid",
        );
        if (result.rows.length !== 1 || result.rows[0]?.backend_pid !== backendPid) {
          throw new Error("observer lock session changed");
        }
      } catch {
        throw new Error("STON.fi V1 observer database lock is no longer available");
      }
    },
    release: () => {
      releasePromise ??= (async () => {
        try {
          const result = await client.query<{ released: boolean }>(
            "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released",
            [poolAddress],
          );
          if (result.rows.length !== 1 || result.rows[0]?.released !== true) {
            throw new Error("advisory lock ownership was lost");
          }
          client.release();
        } catch {
          client.release(new Error("STON.fi V1 advisory lock release failed"));
          throw new Error("STON.fi V1 PostgreSQL observer lock release failed");
        }
      })();
      return releasePromise;
    },
  };
}

/**
 * Starts one process-local, read-only STON.fi V1 observation loop after checking
 * the externally provisioned schema. It never runs migrations or enables trades.
 */
export async function initializeStonV1ObservationRuntime(input: {
  env: StonV1RuntimeEnvironment;
  pool?: StonV1SqlPool;
  now?: () => number;
}): Promise<{ supervisor: StonV1ObservationSupervisor; close(): Promise<void> } | null> {
  const config = readStonV1RuntimeConfig(input.env);
  if (!config) return null;
  if (!input.pool) throw new Error("STON.fi V1 requires PostgreSQL persistence");

  const provider = createTonCenterStonV1ReadProvider({
    ...(config.tonCenterBaseUrl !== undefined ? { baseUrl: config.tonCenterBaseUrl } : {}),
    ...(config.tonCenterApiKey !== undefined ? { apiKey: config.tonCenterApiKey } : {}),
  });
  const normalizedPoolAddress = provider.normalizeAddress
    ? provider.normalizeAddress(config.poolAddress)
    : config.poolAddress;
  const runtimeLock = await acquireStonV1RuntimeLock(input.pool, normalizedPoolAddress);
  let repository: PostgresStonV1StateRepository | undefined;
  try {
    const stateRepository = new PostgresStonV1StateRepository(input.pool, {
      poolAddress: normalizedPoolAddress,
      historyLimit: config.historyLimit,
      fencingToken: runtimeLock.fencingToken,
      requireFencingToken: true,
    });
    repository = stateRepository;
    // Read probes verify that all required tables exist without applying DDL.
    await Promise.all([stateRepository.latest(), stateRepository.list(), stateRepository.listReserveDiagnostics(1)]);
    if (config.reserveChangeThresholdBps !== undefined) {
      await stateRepository.reconcileReserveDiagnostics(config.reserveChangeThresholdBps);
    }
    const supervisor = new StonV1ObservationSupervisor({
      intervalMs: config.intervalMs,
      ...(input.now ? { now: input.now } : {}),
      runObservation: async () => {
        await runtimeLock.assertHeld();
        return observeStonV1PoolOnce({
        provider,
        repository: stateRepository,
        poolAddress: config.poolAddress,
        expectedToken0Master: config.token0Master,
        expectedToken1Master: config.token1Master,
        ...(input.now ? { now: input.now } : {}),
        ...(config.reserveChangeThresholdBps !== undefined
          ? { reserveChangeThresholdBps: config.reserveChangeThresholdBps }
          : {}),
        beforeCommit: () => runtimeLock.assertHeld(),
        });
      },
      readHealth: (nowMs) => assessStonV1ObservationHealth({
        repository: stateRepository,
        nowMs,
        maxAgeMs: config.maxAgeMs,
      }),
    });
    supervisor.start();
    let closePromise: Promise<void> | undefined;
    return {
      supervisor,
      close: () => {
        closePromise ??= (async () => {
          try {
            await supervisor.stop();
          } finally {
            try {
              await repository?.close();
            } finally {
              await runtimeLock.release();
            }
          }
        })();
        return closePromise;
      },
    };
  } catch {
    await repository?.close().catch(() => undefined);
    await runtimeLock.release().catch(() => undefined);
    // Do not leak database URLs, API keys, or upstream-controlled messages.
    throw new Error("STON.fi V1 runtime initialization failed; verify the external schema and configuration");
  }
}
