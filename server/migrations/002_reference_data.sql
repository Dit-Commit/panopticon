-- Reference data the system needs to work at all: the AI tool catalog and the default policy.
-- Fake employees, agents and events live in seed/demo.sql (loaded only when SEED_DEMO=true).
-- risk_rating follows contract common.schema.json#/$defs/risk_rating: low | medium | high.

INSERT INTO ai_tools (name, domains, risk_rating, sanctioned) VALUES
    ('ChatGPT',           ARRAY['chatgpt.com', 'chat.openai.com', 'oaiusercontent.com'], 'high',   false),
    ('Claude',            ARRAY['claude.ai'],                                            'medium', false),
    ('Gemini',            ARRAY['gemini.google.com'],                                    'medium', false),
    ('Microsoft Copilot', ARRAY['copilot.microsoft.com'],                                'low',    true),
    ('Perplexity',        ARRAY['perplexity.ai'],                                        'medium', false),
    ('DeepSeek',          ARRAY['chat.deepseek.com'],                                    'high',   false),
    ('Mistral',           ARRAY['chat.mistral.ai'],                                      'medium', false);

INSERT INTO policies (scope, scope_id, mode, fail_mode, allowed_ai_tools, blocked_ai_tools,
                      dlp_categories, coach_message, approved_alternative)
VALUES ('default', NULL, 'warn', 'closed',
        ARRAY['Microsoft Copilot'], ARRAY[]::TEXT[],
        ARRAY['iban', 'credit_card', 'afm', 'amka', 'api_key'],
        'Client and payment data must not go into public AI tools. Use Microsoft Copilot with your work account instead.',
        'Microsoft Copilot');
