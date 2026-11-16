-- MCP scoring rules (contract: policy allowed_mcp_servers, mcp.secret_in_config; architecture doc
-- "MCP servers"): the allow list is a policy field like the others (NULL = inherit; the default
-- policy starts with an empty list, so every server scores +20 until someone allows it).
ALTER TABLE policies ADD COLUMN allowed_mcp_servers TEXT[];
UPDATE policies SET allowed_mcp_servers = '{}' WHERE scope = 'default';

-- The AI clients the desktop agent reads MCP configs from (agent mcp_scan.py), so an mcp_server
-- event's client is rated instead of counting as an unknown tool. Cursor and Windsurf are in the
-- catalog already (005). No domains: their traffic goes to tools already listed (claude.ai,
-- api.anthropic.com, ...), and a domain may belong to one tool only.
-- Claude Desktop and Claude Code get Claude's attributes (001/004: no training, US, 30 days →
-- medium); VS Code is unreviewed (NULL → high), like the rest of 005.
INSERT INTO ai_tools (name, domains, risk_rating, sanctioned, trains_on_data, data_region, retention_days) VALUES
    ('Claude Desktop', '{}', 'medium', false, false, 'us', 30),
    ('Claude Code',    '{}', 'medium', false, false, 'us', 30),
    ('VS Code',        '{}', 'high',   false, NULL,  NULL, NULL);
