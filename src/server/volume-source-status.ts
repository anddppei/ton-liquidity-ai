import type { TrustedPoolVolumeSource } from "../adapters/pool-volume.js";

export interface VolumeSourceStatus {
  configured: boolean;
  configuredSourceCount: number;
  independentProviderGroupCount: number;
  pipelineActive: false;
  status: "unconfigured" | "configuration_only";
}

/** Reports configuration presence without implying that volume ingestion is live. */
export function assessVolumeSourceStatus(
  trustedSources: readonly TrustedPoolVolumeSource[] | null,
): VolumeSourceStatus {
  if (!trustedSources) {
    return {
      configured: false,
      configuredSourceCount: 0,
      independentProviderGroupCount: 0,
      pipelineActive: false,
      status: "unconfigured",
    };
  }
  return {
    configured: true,
    configuredSourceCount: trustedSources.length,
    independentProviderGroupCount: new Set(trustedSources.map((source) => source.providerGroup)).size,
    pipelineActive: false,
    status: "configuration_only",
  };
}
