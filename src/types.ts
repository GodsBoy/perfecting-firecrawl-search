export interface StreamSearchBody {
  query: string;
  limit?: number;
  early_stop?: EarlyStopOptions;
}

export interface EarlyStopOptions {
  min_results?: number;
  max_wait_ms?: number;
}

export interface BatchSearchBody {
  query: string;
  limit?: number;
}

export interface DiscoveredUrl {
  url: string;
  title?: string;
  description?: string;
}

export type StreamEvent =
  | { type: 'urls'; urls: DiscoveredUrl[]; count: number; elapsed_ms: number }
  | {
      type: 'result';
      rank: number;
      url: string;
      title?: string;
      markdown: string;
      elapsed_ms: number;
    }
  | { type: 'error'; rank: number; url: string; error: string; elapsed_ms: number }
  | {
      type: 'done';
      completed: number;
      errored: number;
      aborted: number;
      reason: 'min_results' | 'max_wait_ms' | 'all_complete' | 'upstream_error';
      total_elapsed_ms: number;
    };
