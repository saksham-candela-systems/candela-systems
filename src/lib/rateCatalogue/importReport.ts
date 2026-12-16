/** Result of a rate-catalogue seed import. Shared by server and browser. */
export type ImportReport = {
  rowsRead: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
  skippedReasons: Record<string, number>;
  sources: { inserted: number; updated: number; unchanged: number };
  crosswalk: { inserted: number; unchanged: number; skipped: number };
};
