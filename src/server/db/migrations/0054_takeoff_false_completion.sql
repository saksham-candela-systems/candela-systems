-- Correct the old terminal-status bug without re-running or removing work.
-- No rows, files, checkpoints, rates, corrections or diagnostics are deleted.
UPDATE takeoff_runs r SET
  status = 'failed',
  error = 'No drawing pages were successfully analysed. Test the AI connection, then retry failed & resume.',
  updated_at = now()
WHERE r.status IN ('ready', 'partial')
  AND EXISTS (SELECT 1 FROM takeoff_sheets s WHERE s.run_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM takeoff_sheets s WHERE s.run_id = r.id AND s.index_status = 'done')
  AND NOT EXISTS (SELECT 1 FROM takeoff_rows x WHERE x.run_id = r.id);

-- Downstream stages were never attempted when indexing failed.
UPDATE takeoff_sheets SET legend_status = 'blocked', plan_status = 'blocked'
WHERE index_status = 'failed'
  AND legend_status = 'failed' AND plan_status = 'failed'
  AND legend_result IS NULL AND plan_result IS NULL;
