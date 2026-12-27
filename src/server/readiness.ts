export interface PersistenceStatus {
  kind: "process_memory" | "postgres";
  durable: boolean;
  restartSafe: boolean;
}

export interface ReadinessAssessment {
  ready: boolean;
  status: "ready" | "degraded";
  reason?: "durable_persistence_required";
}

/**
 * Production must not receive a ready signal while any user-visible state is
 * process-local. A configured database is not sufficient by itself: callers
 * may report postgres only after successful connection/schema verification.
 */
export function assessServerReadiness(
  nodeEnv: string | undefined,
  persistence: PersistenceStatus,
): ReadinessAssessment {
  if (nodeEnv === "production" && (!persistence.durable || !persistence.restartSafe)) {
    return { ready: false, status: "degraded", reason: "durable_persistence_required" };
  }
  return { ready: true, status: "ready" };
}
