-- Two more fictional AI tools for the demo (agent T77, E174): the mock-ai container answers for
-- demo-writer and demo-translate too (network aliases in docker-compose.yaml), and traffic-gen
-- rotates its prompts over the three hosts, so the dashboard shows blocked attempts for three tools.
-- The proxy only watches domains from the policy's ai_tool_domains, which the server builds from
-- this catalog. The names only resolve inside the Compose network.
-- Unreviewed attributes (NULL), so they rate high like any unreviewed tool.
INSERT INTO ai_tools (name, domains, risk_rating, sanctioned) VALUES
    ('Demo Writing Assistant', ARRAY['demo-writer'], 'high', false),
    ('Demo Translator', ARRAY['demo-translate'], 'high', false);
