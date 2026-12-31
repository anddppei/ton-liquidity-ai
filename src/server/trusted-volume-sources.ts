import type { TrustedPoolVolumeSource } from "../adapters/pool-volume.js";

export type TrustedVolumeSourceEnvironment = Record<string, string | undefined>;

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Parses the operator-owned source registry. It deliberately does not infer
 * provider independence from URLs, observations, or provider-supplied labels.
 * An absent registry means volume consensus is unavailable (NO ACTION).
 */
export function readTrustedPoolVolumeSources(
  env: TrustedVolumeSourceEnvironment,
): readonly TrustedPoolVolumeSource[] | null {
  const raw = env.POOL_VOLUME_TRUSTED_SOURCES_JSON;
  if (raw === undefined) return null;
  if (raw.length === 0 || raw.length > 16_384) {
    throw new RangeError("POOL_VOLUME_TRUSTED_SOURCES_JSON is empty or exceeds 16384 characters");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RangeError("POOL_VOLUME_TRUSTED_SOURCES_JSON must contain valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length < 2 || parsed.length > 50) {
    throw new RangeError("Trusted volume source registry must contain between 2 and 50 entries");
  }

  const sourceIds = new Set<string>();
  const providerGroups = new Set<string>();
  const registry = parsed.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new RangeError("Trusted volume source entries must be objects");
    }
    const candidate = entry as Record<string, unknown>;
    if (Object.keys(candidate).length !== 2
      || typeof candidate.sourceId !== "string"
      || !IDENTIFIER.test(candidate.sourceId)
      || typeof candidate.providerGroup !== "string"
      || !IDENTIFIER.test(candidate.providerGroup)
      || sourceIds.has(candidate.sourceId)) {
      throw new RangeError("Trusted volume source entries must have unique canonical sourceId/providerGroup mappings");
    }
    sourceIds.add(candidate.sourceId);
    providerGroups.add(candidate.providerGroup);
    return Object.freeze({
      sourceId: candidate.sourceId,
      providerGroup: candidate.providerGroup,
    });
  });

  if (providerGroups.size < 2) {
    throw new RangeError("Trusted volume source registry must define at least two independent provider groups");
  }
  return Object.freeze(registry);
}
