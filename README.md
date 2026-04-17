# firecrawl-search-stream

A small production quality wrapper that adds **streaming** and **early stop** on top of Firecrawl's existing `/v2/search` and `/v2/scrape` endpoints, shaped as a prototype for what `stream: true` could look like inside `/v2/search` itself.

## The problem

`/v2/search` with `scrapeOptions` is a blocking batch call. The caller waits for the slowest scrape in the set before any result comes back, so a single unresponsive page holds up every other result. For an agent loop that often only needs two or three good pages to proceed, that's wasted latency, wasted tokens, wasted credits. On platforms with fixed request timeouts (Vercel, Cloudflare Workers, most API gateways), it can also mean the entire call fails when one site stalls.

## The fix

Wrap `/v2/search` without `scrapeOptions` to discover URLs fast, then fan out parallel `/v2/scrape` calls and stream each result over Server Sent Events as it resolves. Accept an optional `early_stop` policy so callers can cap on a minimum result count or a wall clock deadline. Per result errors are emitted without killing the stream. The agent pulls results in order of readiness, stops when it has enough signal, and never waits on the slowest page.

Same credits, same scraper, shipped incrementally.

## Run it

```bash
git clone https://github.com/GodsBoy/perfecting-firecrawl-search.git
cd perfecting-firecrawl-search
pnpm install
cp .env.example .env   # then paste your FIRECRAWL_API_KEY
pnpm dev
# open http://localhost:3000
```

The homepage runs a batch call and a streaming call side by side so you can watch the difference. A bench script, `pnpm bench`, reproduces the numbers in the table below against your own key.

### Offline mode

`FIRECRAWL_MOCK=1 pnpm dev` spins up a local mock Firecrawl backend with realistic per URL latency for demos without burning API credits.

## Endpoints

### `POST /batch-search`
Baseline. Body `{ query, limit? }`. Proxies `/v2/search` with `scrapeOptions.formats = ['markdown']` and returns the full JSON blob when every scrape has resolved.

### `POST /stream-search`
Body `{ query, limit?, early_stop?: { min_results?, max_wait_ms? } }`. Returns `text/event-stream`.

Event types:

| type | payload |
|---|---|
| `urls` | `{ urls: [{ url, title, description }], count, elapsed_ms }` emitted once URL discovery completes |
| `result` | `{ rank, url, title, markdown, elapsed_ms }` one per completed scrape, in order of readiness |
| `error` | `{ rank, url, error, elapsed_ms }` per URL scrape failure, stream continues |
| `done` | `{ completed, errored, aborted, reason, total_elapsed_ms }` where `reason` is `min_results`, `max_wait_ms`, `all_complete`, or `upstream_error` |

Early stop aborts remaining in flight scrapes via `AbortController` and emits `done` immediately.

### Example

```bash
curl -N -X POST http://localhost:3000/stream-search \
  -H "Content-Type: application/json" \
  -d '{"query":"best open source web scraping libraries","limit":8,"early_stop":{"min_results":3}}'
```

Real output from a live run:

```
data: {"type":"urls","count":8,"elapsed_ms":1714, ...}

data: {"type":"error","rank":2,"url":"https://example.site/...","error":"We apologize for the inconvenience ...","elapsed_ms":230}

data: {"type":"result","rank":5,"url":"https://...","title":"...","markdown":"# ...","elapsed_ms":1316}

data: {"type":"result","rank":3,"url":"https://...","title":"...","markdown":"# ...","elapsed_ms":1323}

data: {"type":"result","rank":1,"url":"https://...","title":"...","markdown":"# ...","elapsed_ms":1655}

data: {"type":"done","completed":3,"errored":1,"aborted":4,"reason":"min_results","total_elapsed_ms":3349}
```

Note that the stream surfaces a per result error inline without killing the stream, that results arrive out of rank order (rank 5 landed before rank 1), and that the remaining four in flight scrapes were aborted once three results had been delivered.

## Benchmarks

Real numbers collected by `pnpm bench` against `api.firecrawl.dev` on 2026-04-22, limit 8, `early_stop.min_results = 3`. Raw JSON lives in `benchmarks/results.json`.

| Query | Batch (time to all) | Stream (time to first) | Stream (time to all) | Early stop (min=3) |
|---|---|---|---|---|
| best open source web scraping libraries | 0.83s | 0.55s | 1.52s | 0.68s |
| how large language models use retrieval | 4.35s | 0.43s | 1.86s | 0.90s |
| event loop internals in node.js v22 | 45.75s | 0.60s | 1.27s | 0.68s |

Three things to read out of that table:

1. **Time to first result drops to about half a second** regardless of the query. Batch cannot beat this because it waits for the slowest scrape before returning anything.
2. **Time to all results collapses** on queries where one site is slow. The `event loop` query took 45.75s for batch versus 1.27s to finish streaming seven results, roughly 36x. The straggler is not worth waiting for in an agent loop.
3. **Early stop cuts wall clock further** for agents that only need signal, not completeness. 0.68s to three results is a different product from 4 to 46s to a full eight.

The batch call returned eight entries on every query; streaming surfaced seven plus one explicit error on some queries, because streaming exposes per URL failures rather than folding them into the blob.

## How this lands inside `/v2/search`

Three small changes to the existing endpoint:

1. Accept `stream: true` and `early_stop: { min_results?, max_wait_ms? }` on the request body. Keep the current blocking behaviour as the default so existing callers are unaffected.
2. Refactor the internal scrape batcher that `/v2/search` already uses to yield per result, rather than awaiting all before responding. The discovery step already runs first; only the aggregation point needs to change.
3. When `stream: true`, respond `text/event-stream` and emit `urls`, `result`, `error`, `done` frames on the same schema used here. Early stop is enforced by cancelling outstanding scrape jobs on the existing worker pool.

No new services, no new endpoints, no SDK breaking changes. The SDK can grow a thin `client.searchStream(query, opts)` async iterator over the same frames.

## Layout

```
firecrawl-search-stream/
  src/
    server.ts        Express app, both endpoints, SSE wiring
    stream.ts        Stream logic, URL discovery, parallel scrape, early stop
    mock.ts          Optional local mock backend for offline demos
    types.ts         Shared event types
  public/
    index.html       Dual panel demo UI
  scripts/
    bench.ts         Benchmark harness
  benchmarks/
    results.json     Raw bench output
  README.md
  package.json
  tsconfig.json
  .env.example
  .gitignore
```

## Stack

Node 20 plus, TypeScript, Express 5, native SSE, `@mendable/firecrawl-js` for API calls, `dotenv` for config, `tsx` for dev runs, `pnpm` for package management. No framework bloat.
