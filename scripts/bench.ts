import 'dotenv/config';
import http from 'node:http';

interface BenchResult {
  query: string;
  limit: number;
  batch: { first_ms: number | null; all_ms: number | null; results: number };
  stream: { first_ms: number | null; all_ms: number | null; results: number };
  stream_early: { first_ms: number | null; all_ms: number | null; results: number };
}

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.BENCH_HOST ?? '127.0.0.1';
const QUERIES: { query: string; limit: number; min_results: number }[] = [
  { query: 'best open source web scraping libraries', limit: 8, min_results: 3 },
  { query: 'how large language models use retrieval', limit: 8, min_results: 3 },
  { query: 'event loop internals in node.js v22', limit: 8, min_results: 3 },
];

function postJson<T>(path: string, body: unknown): Promise<T> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString()) as T);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function postStream(
  path: string,
  body: unknown,
): Promise<{ first_ms: number | null; all_ms: number | null; results: number }> {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    let first: number | null = null;
    let all: number | null = null;
    let results = 0;
    let buf = '';

    const req = http.request(
      {
        host: HOST,
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          Accept: 'text/event-stream',
        },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buf += chunk;
          const parts = buf.split('\n\n');
          buf = parts.pop() ?? '';
          for (const part of parts) {
            const line = part
              .split('\n')
              .find((l) => l.startsWith('data: '));
            if (!line) continue;
            const evt = JSON.parse(line.slice(6)) as {
              type: string;
              total_elapsed_ms?: number;
            };
            if (evt.type === 'result') {
              if (first == null) first = Date.now() - t0;
              results += 1;
            } else if (evt.type === 'done') {
              all = Date.now() - t0;
            }
          }
        });
        res.on('end', () => resolve({ first_ms: first, all_ms: all, results }));
      },
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function benchOne(
  query: string,
  limit: number,
  minResults: number,
): Promise<BenchResult> {
  const batchT0 = Date.now();
  const batchResp = await postJson<{ web?: unknown[] }>('/batch-search', {
    query,
    limit,
  });
  const batchMs = Date.now() - batchT0;
  const batchCount = Array.isArray(batchResp.web) ? batchResp.web.length : 0;

  const stream = await postStream('/stream-search', { query, limit });
  const streamEarly = await postStream('/stream-search', {
    query,
    limit,
    early_stop: { min_results: minResults },
  });

  return {
    query,
    limit,
    batch: { first_ms: batchMs, all_ms: batchMs, results: batchCount },
    stream,
    stream_early: streamEarly,
  };
}

function fmt(ms: number | null): string {
  return ms == null ? 'n/a' : (ms / 1000).toFixed(2) + 's';
}

async function main(): Promise<void> {
  const results: BenchResult[] = [];
  for (const q of QUERIES) {
    process.stdout.write(`benchmarking: ${q.query}\n`);
    try {
      const r = await benchOne(q.query, q.limit, q.min_results);
      results.push(r);
      process.stdout.write(
        `  batch ${fmt(r.batch.all_ms)} (${r.batch.results}), stream ttfr ${fmt(
          r.stream.first_ms,
        )} all ${fmt(r.stream.all_ms)}, early ttfr ${fmt(
          r.stream_early.first_ms,
        )} all ${fmt(r.stream_early.all_ms)} (${r.stream_early.results})\n`,
      );
    } catch (e) {
      process.stdout.write(`  failed: ${(e as Error).message}\n`);
    }
  }

  process.stdout.write('\n| Query | Batch all | Stream TTFR | Stream all | Early stop (min=3) |\n');
  process.stdout.write('|---|---|---|---|---|\n');
  for (const r of results) {
    process.stdout.write(
      `| ${r.query} | ${fmt(r.batch.all_ms)} | ${fmt(
        r.stream.first_ms,
      )} | ${fmt(r.stream.all_ms)} | ${fmt(r.stream_early.all_ms)} |\n`,
    );
  }
  process.stdout.write('\nJSON:\n' + JSON.stringify(results, null, 2) + '\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
