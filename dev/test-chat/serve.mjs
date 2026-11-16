// Test chat: a stand-in AI site on http://localhost:3100 for testing the browser extension
// without an AI account. No dependencies: `node dev/test-chat/serve.mjs` (Node 18+).
//
// GET  /          the chat page
// POST /api/chat  fake AI endpoint: answers with a canned reply and logs only the message LENGTH,
//                 never its text, so this server can't become a place where test data piles up.
//
// The architecture puts the team's mock-ai service on this port. Delete this when that exists.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT ?? 3100);
const page = join(dirname(fileURLToPath(import.meta.url)), 'index.html');

const REPLIES = [
  'Thanks! This is a test reply. No AI read your message.',
  'Got it. (Test chat: nothing was sent anywhere.)',
  'Here is a placeholder answer from the test chat.',
];

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(await readFile(page));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_000_000) {
          res.writeHead(413, { 'Content-Type': 'application/json' }).end('{"error":"too large"}');
          return;
        }
      }
      console.log(`${new Date().toISOString()}  POST /api/chat  ${size} bytes${req.headers['x-panopticon-ext'] ? '  (X-Panopticon-Ext)' : ''}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ reply: REPLIES[Math.floor(Math.random() * REPLIES.length)] }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not found"}');
  } catch {
    res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"internal error"}');
  }
});

server.listen(PORT, () => console.log(`Test chat on http://localhost:${PORT}  (Ctrl+C to stop)`));
