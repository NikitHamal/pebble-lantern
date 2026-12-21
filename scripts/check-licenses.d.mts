export declare const ALLOWED_SPDX_LICENSES: Set<string>;
export declare function isSpdxAllowed(expression: string, allowlist?: Set<string>): boolean;
export declare function auditLockfileObject(lockfile: unknown, allowlist?: Set<string>): string[];
export declare function auditLockfilePath(lockfilePath: string, allowlist?: Set<string>): string[];
