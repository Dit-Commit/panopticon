-- About 100 AI tools in the catalog (P3; architecture doc: "domain discovery for about 100 tools").
-- Every tool's domains go to the sensors in the policy's ai_tool_domains, so the agent's proxy
-- watches them: only AI-specific hostnames are listed. Tools whose AI sits inside a general app
-- (Notion, Canva, Grammarly, Replit...) are left out on purpose, so the proxy never intercepts the
-- whole app.
--
-- Attributes are NOT reviewed yet: trains_on_data and retention_days are NULL (unknown), and
-- data_region is set only where it is clear (cn: Chinese vendors, eea: EU vendors). Unknown rates
-- as the risky answer (scoring.RateTool), so every tool here is "high" until someone reviews it on
-- the AI tools page. That is the same 30 tool points an event to an unknown tool already scores.
-- None is sanctioned. No domain repeats or nests inside another tool's (generator check).

INSERT INTO ai_tools (name, domains, risk_rating, sanctioned, data_region) VALUES
    -- chat
    ('Grok', ARRAY['grok.com'], 'high', false, NULL),
    ('Meta AI', ARRAY['meta.ai'], 'high', false, NULL),
    ('Poe', ARRAY['poe.com'], 'high', false, NULL),
    ('Character.AI', ARRAY['character.ai'], 'high', false, NULL),
    ('Pi', ARRAY['pi.ai'], 'high', false, NULL),
    ('You.com', ARRAY['you.com'], 'high', false, NULL),
    ('Phind', ARRAY['phind.com'], 'high', false, NULL),
    ('Venice', ARRAY['venice.ai'], 'high', false, NULL),
    ('Cohere Coral', ARRAY['coral.cohere.com'], 'high', false, NULL),
    ('Replika', ARRAY['replika.com'], 'high', false, NULL),
    ('Janitor AI', ARRAY['janitorai.com'], 'high', false, NULL),
    ('Kimi', ARRAY['kimi.com', 'kimi.moonshot.cn'], 'high', false, 'cn'),
    ('Qwen', ARRAY['chat.qwen.ai', 'tongyi.aliyun.com'], 'high', false, 'cn'),
    ('Doubao', ARRAY['doubao.com'], 'high', false, 'cn'),
    ('ERNIE Bot', ARRAY['yiyan.baidu.com'], 'high', false, 'cn'),
    ('ChatGLM', ARRAY['chatglm.cn'], 'high', false, 'cn'),
    ('Aleph Alpha', ARRAY['app.aleph-alpha.com'], 'high', false, 'eea'),
    ('Langdock', ARRAY['app.langdock.com'], 'high', false, 'eea'),
    ('Dust', ARRAY['dust.tt'], 'high', false, 'eea'),
    -- api
    ('OpenAI API', ARRAY['api.openai.com', 'platform.openai.com'], 'high', false, NULL),
    ('Anthropic API', ARRAY['api.anthropic.com', 'console.anthropic.com'], 'high', false, NULL),
    ('Google AI Studio', ARRAY['aistudio.google.com', 'generativelanguage.googleapis.com'], 'high', false, NULL),
    ('Azure OpenAI', ARRAY['openai.azure.com'], 'high', false, NULL),
    ('Mistral API', ARRAY['api.mistral.ai', 'console.mistral.ai'], 'high', false, 'eea'),
    ('DeepSeek API', ARRAY['api.deepseek.com', 'platform.deepseek.com'], 'high', false, 'cn'),
    ('Groq', ARRAY['groq.com'], 'high', false, NULL),
    ('Together AI', ARRAY['together.ai', 'api.together.xyz'], 'high', false, NULL),
    ('Fireworks AI', ARRAY['fireworks.ai'], 'high', false, NULL),
    ('Replicate', ARRAY['replicate.com'], 'high', false, NULL),
    ('OpenRouter', ARRAY['openrouter.ai'], 'high', false, NULL),
    ('Cohere API', ARRAY['api.cohere.com', 'api.cohere.ai', 'dashboard.cohere.com'], 'high', false, NULL),
    ('xAI API', ARRAY['api.x.ai', 'console.x.ai'], 'high', false, NULL),
    -- code
    ('GitHub Copilot', ARRAY['api.githubcopilot.com', 'copilot-proxy.githubusercontent.com'], 'high', false, NULL),
    ('Cursor', ARRAY['cursor.com', 'cursor.sh'], 'high', false, NULL),
    ('Windsurf', ARRAY['windsurf.com', 'codeium.com'], 'high', false, NULL),
    ('Tabnine', ARRAY['tabnine.com'], 'high', false, NULL),
    ('Supermaven', ARRAY['supermaven.com'], 'high', false, NULL),
    ('Bolt', ARRAY['bolt.new'], 'high', false, NULL),
    ('Lovable', ARRAY['lovable.dev'], 'high', false, NULL),
    ('v0', ARRAY['v0.dev', 'v0.app'], 'high', false, NULL),
    ('Devin', ARRAY['devin.ai'], 'high', false, NULL),
    ('Qodo', ARRAY['qodo.ai'], 'high', false, NULL),
    ('Augment Code', ARRAY['augmentcode.com'], 'high', false, NULL),
    ('Blackbox AI', ARRAY['blackbox.ai'], 'high', false, NULL),
    -- writing
    ('DeepL', ARRAY['deepl.com'], 'high', false, 'eea'),
    ('Jasper', ARRAY['jasper.ai'], 'high', false, NULL),
    ('Writesonic', ARRAY['writesonic.com'], 'high', false, NULL),
    ('Copy.ai', ARRAY['copy.ai'], 'high', false, NULL),
    ('Rytr', ARRAY['rytr.me'], 'high', false, NULL),
    ('QuillBot', ARRAY['quillbot.com'], 'high', false, NULL),
    ('Wordtune', ARRAY['wordtune.com'], 'high', false, NULL),
    ('Writer', ARRAY['writer.com'], 'high', false, NULL),
    ('Sudowrite', ARRAY['sudowrite.com'], 'high', false, NULL),
    ('NovelAI', ARRAY['novelai.net'], 'high', false, NULL),
    -- research
    ('Elicit', ARRAY['elicit.com'], 'high', false, NULL),
    ('Consensus', ARRAY['consensus.app'], 'high', false, NULL),
    ('Scite', ARRAY['scite.ai'], 'high', false, NULL),
    ('SciSpace', ARRAY['scispace.com', 'typeset.io'], 'high', false, NULL),
    ('ChatPDF', ARRAY['chatpdf.com'], 'high', false, NULL),
    ('Humata', ARRAY['humata.ai'], 'high', false, NULL),
    ('Exa', ARRAY['exa.ai'], 'high', false, NULL),
    ('Liner', ARRAY['getliner.com'], 'high', false, NULL),
    -- agent
    ('Manus', ARRAY['manus.im'], 'high', false, NULL),
    ('Genspark', ARRAY['genspark.ai'], 'high', false, NULL),
    ('Lindy', ARRAY['lindy.ai'], 'high', false, NULL),
    ('Glean', ARRAY['glean.com'], 'high', false, NULL),
    -- meetings
    ('Otter', ARRAY['otter.ai'], 'high', false, NULL),
    ('Fireflies', ARRAY['fireflies.ai'], 'high', false, NULL),
    ('Fathom', ARRAY['fathom.video'], 'high', false, NULL),
    ('tl;dv', ARRAY['tldv.io'], 'high', false, NULL),
    ('Read AI', ARRAY['read.ai'], 'high', false, NULL),
    ('Krisp', ARRAY['krisp.ai'], 'high', false, NULL),
    ('Mem', ARRAY['mem.ai'], 'high', false, NULL),
    -- slides
    ('Gamma', ARRAY['gamma.app'], 'high', false, NULL),
    ('Beautiful.ai', ARRAY['beautiful.ai'], 'high', false, NULL),
    ('Tome', ARRAY['tome.app'], 'high', false, NULL),
    ('Napkin', ARRAY['napkin.ai'], 'high', false, NULL),
    -- media
    ('Midjourney', ARRAY['midjourney.com'], 'high', false, NULL),
    ('Leonardo', ARRAY['leonardo.ai'], 'high', false, NULL),
    ('Ideogram', ARRAY['ideogram.ai'], 'high', false, NULL),
    ('Stability AI', ARRAY['stability.ai', 'dreamstudio.ai'], 'high', false, NULL),
    ('Adobe Firefly', ARRAY['firefly.adobe.com'], 'high', false, NULL),
    ('Runway', ARRAY['runwayml.com'], 'high', false, NULL),
    ('Pika', ARRAY['pika.art'], 'high', false, NULL),
    ('Luma', ARRAY['lumalabs.ai'], 'high', false, NULL),
    ('Sora', ARRAY['sora.com'], 'high', false, NULL),
    ('Synthesia', ARRAY['synthesia.io'], 'high', false, NULL),
    ('HeyGen', ARRAY['heygen.com'], 'high', false, NULL),
    ('Krea', ARRAY['krea.ai'], 'high', false, NULL),
    ('Kling', ARRAY['klingai.com'], 'high', false, 'cn'),
    ('Hailuo', ARRAY['hailuoai.video'], 'high', false, 'cn'),
    -- audio
    ('ElevenLabs', ARRAY['elevenlabs.io'], 'high', false, NULL),
    ('Suno', ARRAY['suno.com'], 'high', false, NULL),
    ('Udio', ARRAY['udio.com'], 'high', false, NULL),
    ('Murf', ARRAY['murf.ai'], 'high', false, NULL),
    ('Descript', ARRAY['descript.com'], 'high', false, NULL),
    ('Speechify', ARRAY['speechify.com'], 'high', false, NULL);
