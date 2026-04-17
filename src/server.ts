import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import Firecrawl from '@mendable/firecrawl-js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStreamSearch } from './stream.js';
import type { BatchSearchBody, StreamSearchBody } from './types.js';
import { startMockFirecrawl, type MockServer } from './mock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const MOCK = process.env.FIRECRAWL_MOCK === '1';

async function main(): Promise<void> {
  let mockServer: MockServer | undefined;
  let apiUrl: string | undefined;
  let apiKey = process.env.FIRECRAWL_API_KEY ?? '';

  if (MOCK) {
    mockServer = await startMockFirecrawl();
    apiUrl = mockServer.url;
    apiKey = apiKey || 'fc-mock-key';
    console.log(`[mock] Firecrawl mock listening at ${apiUrl}`);
  }

  if (!apiKey) {
    console.error(
      'FIRECRAWL_API_KEY is not set. Copy .env.example to .env and add a key, or set FIRECRAWL_MOCK=1 for a local mock.',
    );
    process.exit(1);
  }

  const client = new Firecrawl({ apiKey, apiUrl: apiUrl ?? null });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, mock: MOCK });
  });

  app.post('/batch-search', async (req: Request, res: Response) => {
    const body = req.body as BatchSearchBody | undefined;
    if (!body || typeof body.query !== 'string' || !body.query.trim()) {
      res.status(400).json({ error: 'query is required' });
      return;
    }
    const t0 = Date.now();
    try {
      const data = await client.search(body.query, {
        limit: body.limit ?? 10,
        scrapeOptions: { formats: ['markdown'] },
      });
      res.json({ ...data, _elapsed_ms: Date.now() - t0 });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'unknown upstream error',
        elapsed_ms: Date.now() - t0,
      });
    }
  });

  app.post('/stream-search', async (req: Request, res: Response) => {
    const body = req.body as StreamSearchBody | undefined;
    if (!body || typeof body.query !== 'string' || !body.query.trim()) {
      res.status(400).json({ error: 'query is required' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;
    res.on('close', () => {
      closed = true;
    });

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': keep-alive\n\n');
    }, 15000);

    try {
      await runStreamSearch({
        client,
        query: body.query,
        limit: body.limit,
        earlyStop: body.early_stop,
        res,
        clientClosed: () => closed,
      });
    } catch (err) {
      if (!res.writableEnded) {
        res.write(
          `data: ${JSON.stringify({
            type: 'done',
            completed: 0,
            errored: 1,
            aborted: 0,
            reason: 'upstream_error',
            total_elapsed_ms: 0,
            error: err instanceof Error ? err.message : 'unknown error',
          })}\n\n`,
        );
      }
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
  });

  const server = app.listen(PORT, () => {
    console.log(`firecrawl-search-stream listening on http://localhost:${PORT}`);
    if (MOCK) console.log('mock mode enabled (FIRECRAWL_MOCK=1)');
  });

  const shutdown = () => {
    server.close();
    mockServer?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
