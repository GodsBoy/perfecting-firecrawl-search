import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { randomUUID } from 'node:crypto';

export interface MockServer {
  url: string;
  close: () => void;
}

const SAMPLE_URLS = [
  { url: 'https://example.com/article-1', title: 'A long read on AI agents', ms: 2400 },
  { url: 'https://example.com/article-2', title: 'Deep dive on streaming APIs', ms: 1800 },
  { url: 'https://example.com/article-3', title: 'Retrieval strategies compared', ms: 3200 },
  { url: 'https://example.com/article-4', title: 'Early stop for batch jobs', ms: 1200 },
  { url: 'https://example.com/article-5', title: 'The case for SSE over WebSockets', ms: 900 },
  { url: 'https://example.com/article-6', title: 'LLM tool use patterns', ms: 2700 },
  { url: 'https://example.com/article-7', title: 'Search, scrape, cite', ms: 4100 },
  { url: 'https://example.com/article-8', title: 'Latency budgets for agents', ms: 1500 },
  { url: 'https://example.com/article-9', title: 'Bounded concurrency in Node', ms: 2100 },
  { url: 'https://example.com/article-10', title: 'Abort semantics done right', ms: 3400 },
];

const SEARCH_LATENCY_MS = 320;

function markdownFor(url: string, title: string): string {
  return [
    `# ${title}`,
    '',
    `Source: ${url}`,
    '',
    'This is simulated markdown produced by the local mock Firecrawl backend.',
    'Enable the real API by unsetting FIRECRAWL_MOCK and providing FIRECRAWL_API_KEY.',
  ].join('\n');
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

export async function startMockFirecrawl(): Promise<MockServer> {
  const server: Server = createServer(async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/v2/search') {
        const body = (await readJson(req)) as {
          query?: string;
          limit?: number;
          scrapeOptions?: unknown;
        };
        const limit = Math.min(Math.max(body.limit ?? 10, 1), SAMPLE_URLS.length);
        const items = SAMPLE_URLS.slice(0, limit);
        await sleep(SEARCH_LATENCY_MS);

        if (body.scrapeOptions) {
          const slowestMs = Math.max(...items.map((i) => i.ms));
          await sleep(slowestMs);
          const web = items.map((i, idx) => ({
            url: i.url,
            title: i.title,
            description: `Simulated result ${idx + 1} for query ${body.query}`,
            markdown: markdownFor(i.url, i.title),
            metadata: { title: i.title, sourceURL: i.url },
            position: idx + 1,
          }));
          sendJson(res, 200, {
            success: true,
            data: { web },
            creditsUsed: limit,
            id: randomUUID(),
          });
          return;
        }

        const web = items.map((i, idx) => ({
          url: i.url,
          title: i.title,
          description: `Simulated result ${idx + 1} for query ${body.query}`,
          position: idx + 1,
        }));
        sendJson(res, 200, {
          success: true,
          data: { web },
          creditsUsed: 1,
          id: randomUUID(),
        });
        return;
      }

      if (req.method === 'POST' && req.url === '/v2/scrape') {
        const body = (await readJson(req)) as { url?: string };
        const url = body.url ?? '';
        const match = SAMPLE_URLS.find((s) => s.url === url);
        const latency = match?.ms ?? 1500;
        const title = match?.title ?? 'Untitled page';
        await sleep(latency);
        sendJson(res, 200, {
          success: true,
          data: {
            markdown: markdownFor(url, title),
            metadata: { title, sourceURL: url, statusCode: 200 },
          },
        });
        return;
      }

      sendJson(res, 404, { success: false, error: 'not_found' });
    } catch (err) {
      sendJson(res, 500, {
        success: false,
        error: err instanceof Error ? err.message : 'mock_error',
      });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('mock failed to bind');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => server.close(),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
