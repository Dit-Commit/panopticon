-- Align with the agent team's T24 contract (A94-A97): a missing or null allowed_mcp_servers means
-- "the company keeps no list", and the agent then leaves mcp.allowed out. 008 started the default
-- policy with an empty list ("allows none"); turn that into "no list" unless someone has edited it.
UPDATE policies SET allowed_mcp_servers = NULL
WHERE scope = 'default' AND allowed_mcp_servers = '{}';

-- Demo services (agent T25, A102): traffic-gen sends prompts to the mock-ai container through the
-- agent's proxy, and the proxy only watches domains from the policy's ai_tool_domains, which the
-- server builds from this catalog. "mock-ai" only resolves inside the Compose network.
-- Unreviewed attributes (NULL), so it rates high like any unreviewed tool.
INSERT INTO ai_tools (name, domains, risk_rating, sanctioned) VALUES
    ('Mock AI', ARRAY['mock-ai'], 'high', false);
