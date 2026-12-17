/**
 * Extraction-cache scoping (pure). A cached model result is protected
 * project content: its key is bound to the workspace, project and owner, so
 * an identical file in another project can never be served from it, and a
 * row whose stored scope differs is refused even if its key collides.
 */
export type CacheScope = {
  workspaceId: string;
  projectId: number | null;
  ownerKey: string | null;
};

/** Bumped when an AI response schema changes shape (invalidates extraction only). */
export const EXTRACTION_SCHEMA_VERSION = 2;

export function scopedCacheParts(
  scope: CacheScope,
  parts: (string | number | null)[],
) {
  return [
    `ws:${scope.workspaceId}`,
    `project:${scope.projectId ?? "none"}`,
    `owner:${scope.ownerKey ?? "none"}`,
    `schema:${EXTRACTION_SCHEMA_VERSION}`,
    ...parts,
  ];
}

export function cacheRowAllowed(
  row: { projectId: number | null; ownerKey: string | null },
  scope: CacheScope,
): boolean {
  return (
    (row.projectId ?? null) === scope.projectId &&
    (row.ownerKey ?? null) === scope.ownerKey
  );
}
