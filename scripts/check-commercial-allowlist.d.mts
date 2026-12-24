export declare const REPO_ROOT: string;
export declare const DEFAULT_PEBBLE_ALLOWLIST_PATH: string;
export declare const DEFAULT_GLYPH_REGISTRY_PATH: string;

export interface CommercialAllowlistDriftResult {
  ok: boolean;
  count: number;
  missingInPebble: string[];
  extraInPebble: string[];
  errors: string[];
}

export declare function compareCommercialAllowlists(
  pebbleRaw: unknown,
  glyphRaw: unknown
): CommercialAllowlistDriftResult;

export declare function verifyCommercialAllowlistPaths(
  pebbleAllowlistPath?: string,
  glyphRegistryPath?: string
): CommercialAllowlistDriftResult;
