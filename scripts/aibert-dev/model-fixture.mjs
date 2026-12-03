import { createServer } from 'node:http';

const modelByEndpoint = new Map([
  ['http://aibert-model-fixture.invalid/v1/chat/completions', 'aibert-local-fixture'],
  ['http://cindy-model-fixture.invalid/v1/chat/completions', 'cindy-local-fixture'],
]);

createServer(async (req, res) => {
  const model = modelByEndpoint.get(req.url);
  if (req.method !== 'POST' || !model) {
    res.writeHead(404).end();
    return;
  }
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2_000_000) {
        res.writeHead(413).end();
        return;
      }
    }
    const input = JSON.parse(body);
    if (input.model !== model) {
      res.writeHead(400).end();
      return;
    }
    const usage = { prompt_tokens: 17, completion_tokens: 8, total_tokens: 25 };
    const answer = 'AIBERT-E2E-OK';
    const base = { id: 'chatcmpl-aibert-fixture', created: Math.floor(Date.now() / 1000), model };
    if (!input.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ...base, object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }],
        usage,
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    function frame(choices, frameUsage) {
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, usage: frameUsage })}\n\n`);
    }
    frame([{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }]);
    frame([{ index: 0, delta: {}, finish_reason: 'stop' }]);
    frame([], usage);
    res.end('data: [DONE]\n\n');
  } catch {
    res.writeHead(400).end();
  }
}).listen(19183, '127.0.0.1', () => console.log('AIbertAI fixture proxy ready on 127.0.0.1:19183'));
