export const MAX_GLYPH_CORE_BYTES: number;

export interface ModelLockAsset {
  name: string;
  url?: string;
  bytes?: number;
  sha256?: string;
  maxBytes?: number;
  optional?: boolean;
  requireCommercialProvenance?: boolean;
  graphSignature?: {
    requiredInputs?: string[];
    minFp32ConvOps?: number;
  };
}

export function getSignatureRequirements(asset: ModelLockAsset): {
  requiredInputs?: string[];
  minFp32ConvOps?: number;
} | null;

export function getMaxBytesLimit(asset: ModelLockAsset): number | null;

export function assertAssetSizeLimit(
  asset: ModelLockAsset,
  buffer?: Uint8Array | Buffer | null,
  options?: { allowOversize?: boolean }
): void;

export function shouldEnforceCommercialProvenance(
  asset: ModelLockAsset,
  options?: { requireCommercial?: boolean; allowNonCommercial?: boolean }
): boolean;

export function runSetupAssets(argv?: string[]): Promise<void>;
