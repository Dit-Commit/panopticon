-- Reference data the system needs to work at all: the AI tool catalog and the default policy.
-- Fake employees/agents/events live in seed/demo.sql (loaded only when SEED_DEMO=true).
-- risk_rating is 0-100: high = 70, medium = 40, low = 10.

-- +goose Up

INSERT INTO ai_tools (name, domains, risk_rating, sanctioned) VALUES
    ('ChatGPT',           ARRAY['chatgpt.com', 'chat.openai.com', 'oaiusercontent.com'], 70, false),
    ('Claude',            ARRAY['claude.ai'],                                            40, false),
    ('Gemini',            ARRAY['gemini.google.com'],                                    40, false),
    ('Microsoft Copilot', ARRAY['copilot.microsoft.com'],                                10, true),
    ('Perplexity',        ARRAY['perplexity.ai'],                                        40, false),
    ('DeepSeek',          ARRAY['chat.deepseek.com'],                                    70, false),
    ('Mistral',           ARRAY['chat.mistral.ai'],                                      40, false)
ON CONFLICT (name) DO NOTHING;

INSERT INTO policies (scope, scope_id, mode, fail_mode, allowed_ai_tools, blocked_ai_tools, dlp_categories)
VALUES ('default', NULL, 'warn', 'closed',
        ARRAY['Microsoft Copilot'], ARRAY[]::TEXT[],
        ARRAY['iban', 'credit_card', 'national_id', 'api_key'])
ON CONFLICT ON CONSTRAINT policies_one_per_scope DO NOTHING;

-- +goose Down
DELETE FROM policies WHERE scope = 'default';
DELETE FROM ai_tools WHERE name IN ('ChatGPT', 'Claude', 'Gemini', 'Microsoft Copilot',
                                    'Perplexity', 'DeepSeek', 'Mistral');
