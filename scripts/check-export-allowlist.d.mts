export declare function parseCommercialAllowlistFromSource(source: string): string[];
export declare function verifyAllowlistMatch(actualList: readonly string[], expectedList: readonly string[]): string[];
export declare function auditExportAllowlist(exportModulePath?: string, snapshotPath?: string): string[];
