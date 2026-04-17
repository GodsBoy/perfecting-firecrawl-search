import type { Response } from 'express';
import Firecrawl, { type SearchResultWeb } from '@mendable/firecrawl-js';
import type {
  DiscoveredUrl,
  EarlyStopOptions,
  StreamEvent,
} from './types.js';

const DEFAULT_LIMIT = 10;
const HARD_MAX_LIMIT = 25;

export interface StreamSearchDeps {
  client: Firecrawl;
  query: string;
  limit?: number;
  earlyStop?: EarlyStopOptions;
  res: Response;
  clientClosed: () => boolean;
}

export async function runStreamSearch({
  client,
  query,
  limit,
  earlyStop,
  res,
  clientClosed,
}: StreamSearchDeps): Promise<void> {
  const t0 = Date.now();
  const effectiveLimit = clamp(limit ?? DEFAULT_LIMIT, 1, HARD_MAX_LIMIT);

  const send = (event: StreamEvent) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  const searchResp = await client.search(query, { limit: effectiveLimit });
  const web = (searchResp.web ?? []) as SearchResultWeb[];
  const urls: DiscoveredUrl[] = web
    .filter((r): r is SearchResultWeb & { url: string } => typeof r.url === 'string')
    .map((r) => ({ url: r.url, title: r.title, description: r.description }));

  send({
    type: 'urls',
    urls,
    count: urls.length,
    elapsed_ms: Date.now() - t0,
  });

  if (urls.length === 0) {
    send({
      type: 'done',
      completed: 0,
      errored: 0,
      aborted: 0,
      reason: 'all_complete',
      total_elapsed_ms: Date.now() - t0,
    });
    return;
  }

  const ac = new AbortController();
  const minResults = earlyStop?.min_results;
  const maxWaitMs = earlyStop?.max_wait_ms;

  let waitTimer: NodeJS.Timeout | undefined;
  let abortReason: 'min_results' | 'max_wait_ms' | undefined;
  if (typeof maxWaitMs === 'number' && maxWaitMs > 0) {
    const remaining = Math.max(0, maxWaitMs - (Date.now() - t0));
    waitTimer = setTimeout(() => {
      if (!ac.signal.aborted) {
        abortReason = 'max_wait_ms';
        ac.abort();
      }
    }, remaining);
  }

  let completed = 0;
  let errored = 0;
  let aborted = 0;

  const scrapePromises = urls.map(async (entry, i) => {
    const rank = i + 1;
    const scrapeStart = Date.now();
    try {
      const doc = await raceWithAbort(
        client.scrape(entry.url, { formats: ['markdown'] }),
        ac.signal,
      );
      if (ac.signal.aborted) {
        aborted += 1;
        return;
      }
      const markdown = (doc.markdown ?? '').toString();
      send({
        type: 'result',
        rank,
        url: entry.url,
        title: doc.metadata?.title ?? entry.title,
        markdown,
        elapsed_ms: Date.now() - scrapeStart,
      });
      completed += 1;
      if (
        typeof minResults === 'number' &&
        completed >= minResults &&
        !ac.signal.aborted
      ) {
        abortReason = 'min_results';
        ac.abort();
      }
    } catch (err) {
      if (ac.signal.aborted) {
        aborted += 1;
        return;
      }
      errored += 1;
      send({
        type: 'error',
        rank,
        url: entry.url,
        error: errorMessage(err),
        elapsed_ms: Date.now() - scrapeStart,
      });
    }
  });

  await Promise.all(scrapePromises);
  if (waitTimer) clearTimeout(waitTimer);

  if (clientClosed()) return;

  send({
    type: 'done',
    completed,
    errored,
    aborted,
    reason: abortReason ?? 'all_complete',
    total_elapsed_ms: Date.now() - t0,
  });
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new AbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new AbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

class AbortError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortError';
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
