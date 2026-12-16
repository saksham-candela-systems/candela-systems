-- Drawing takeoff: claude-sonnet-4-5 was retired by Anthropic on 2026-11-30.
-- Targeted model correction for SAVED takeoff prompt records only:
--   * only the three takeoff stage keys,
--   * only rows still selecting the retired model,
--   * only the `model` column — prompt text, token limit and the
--     is_customized flag are left exactly as they were.
-- Replacement verified against the Models API and a PDF Messages request.
-- Uncustomized rows also heal at runtime from PROMPT_DEFAULTS (promptLoader).
UPDATE "prompt_configs"
SET "model" = 'claude-sonnet-5-5', "updated_at" = now()
WHERE "key" IN ('takeoff_index', 'takeoff_legend', 'takeoff_plan')
  AND "model" = 'claude-sonnet-4-5';
