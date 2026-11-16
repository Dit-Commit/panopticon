-- AI tool attributes (contract dashboard.schema.json#/$defs/ai_tool, architecture doc "tool ratings").
-- risk_rating stays a column, but the server now computes it from these three (scoring.RateTool)
-- whenever a tool changes. NULL = unknown, which rates as the risky answer.
-- The values below are first-pass assumptions for the plan employees typically use, chosen so the
-- ratings agreed on Sun 15 don't change. Review them on the AI tools page.

ALTER TABLE ai_tools ADD COLUMN trains_on_data BOOLEAN;
ALTER TABLE ai_tools ADD COLUMN data_region    TEXT CHECK (data_region IN ('eea', 'us', 'cn', 'other'));
ALTER TABLE ai_tools ADD COLUMN retention_days INTEGER CHECK (retention_days BETWEEN 0 AND 36500);

UPDATE ai_tools SET trains_on_data = v.trains, data_region = v.region, retention_days = v.days
FROM (VALUES
    ('ChatGPT',           true,  'us',  NULL::INTEGER),   -- 15 + 10 + 5 = 30 high
    ('Claude',            false, 'us',  30),              -- 10 medium
    ('Gemini',            false, 'us',  NULL),            -- 10 + 5 = 15 medium
    ('Microsoft Copilot', false, 'eea', 30),              -- 0 low (and sanctioned)
    ('Perplexity',        false, 'us',  30),              -- 10 medium
    ('DeepSeek',          true,  'cn',  NULL),            -- 30 high
    ('Mistral',           true,  'eea', 30)               -- 15 medium
) AS v(name, trains, region, days)
WHERE ai_tools.name = v.name;
