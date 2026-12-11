// Built-in embeddings: a small multilingual model run inside the Shinobi
// process with transformers.js (ONNX on the CPU). No server, no API key, and
// nothing leaves the machine. The library is an optional dependency: when it
// is not installed, `localPackageAvailable()` is false and auto-detection
// moves on, so a light install still works with fulltext search.

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { configDir } from '../../lib/config.js';
import type { EmbeddingProvider } from './types.js';

export const LOCAL_PACKAGE = '@huggingface/transformers';
/** 50+ languages (Croatian and English among them), 384 dimensions, ~120 MB quantized. */
export const LOCAL_DEFAULT_MODEL = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
const LOCAL_DEFAULT_DIMS = 384;

interface Extractor {
  (text: string, opts: { pooling: 'mean'; normalize: boolean }): Promise<{ data: ArrayLike<number> }>;
}

export interface TransformersModule {
  env: { cacheDir: string; fetch: typeof fetch };
  pipeline(task: 'feature-extraction', model: string, opts: { dtype: string }): Promise<Extractor>;
}

export type TransformersLoader = () => Promise<TransformersModule>;

const require = createRequire(import.meta.url);

/** Whether the optional package is installed next to Shinobi (checked without loading it). */
export function localPackageAvailable(): boolean {
  try {
    require.resolve(LOCAL_PACKAGE);
    return true;
  } catch {
    return false;
  }
}

/** Where downloaded models live: `<config dir>/models`, so they survive upgrades (in Docker: /data/models). */
export function localModelsDir(): string {
  const override = process.env['SHINOBI_MODELS_DIR'];
  return override && override.length > 0 ? override : join(configDir(), 'models');
}

/**
 * `fetch` that gives up when the server goes quiet: no response, or no data
 * while reading the body, for `stallMs`. The model library has no timeout of
 * its own, so a download that stalls mid-file (seen at
 * 105 of 118 MB) left every embedding waiting forever. A stall rejects the
 * read; the library deletes its partial file and the provider retries later.
 * The result is a standard `Response`.
 */
export function stallSafeFetch(base: typeof fetch = fetch, stallMs = 60_000): typeof fetch {
  return async (input, init = {}) => {
    const controller = new AbortController();
    const outer = init.signal;
    if (outer) outer.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
    const url = String(input).split('?')[0];

    // Race each wait against a timer: the stall is detected here, whatever
    // the underlying fetch does with the abort.
    const withinStall = async <T>(work: Promise<T>, what: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`${what} for ${Math.round(stallMs / 1000)} s: ${url}`);
          controller.abort(error);
          reject(error);
        }, stallMs);
      });
      try {
        return await Promise.race([work, stalled]);
      } finally {
        clearTimeout(timer);
      }
    };

    const res = await withinStall(base(input, { ...init, signal: controller.signal }), 'no response');
    if (!res.body) return res;
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        try {
          const { done, value } = await withinStall(reader.read(), 'download stalled: no data');
          if (done) stream.close();
          else stream.enqueue(value);
        } catch (err) {
          stream.error(err);
          reader.cancel(err).catch(() => undefined);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

// A variable specifier keeps TypeScript from requiring the optional package's types.
const defaultLoader: TransformersLoader = async () => {
  const spec: string = LOCAL_PACKAGE;
  return (await import(spec)) as TransformersModule;
};

export class LocalEmbeddingProvider implements EmbeddingProvider {
  readonly name = 'local';
  readonly dimensions: number;
  readonly model: string;
  readonly id: string;
  // Measured on the real brain (Croatian and English dead ends, approach-only
  // vectors): planned approaches that repeat a dead end scored 0.51–0.71,
  // same-topic queries with no real match up to 0.45. Recall searches longer
  // texts of every kind and stays wider.
  // warn: measured on a real brain of 35 dead ends. Of 47 chat messages that
  // call for no warning none scores above 0.568 against its nearest dead end;
  // of 24 messages that repeat one, 23 score 0.577 or more.
  readonly scores = { match: 0.47, recall: 0.35, warn: 0.57 };
  private extractor: Promise<Extractor> | null = null;
  private failure: { at: number; error: Error } | null = null;
  private readonly loader: TransformersLoader;
  private readonly cacheDir: string;
  private readonly retryAfterMs: number;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;

  constructor(
    opts: {
      model?: string;
      dimensions?: number;
      cacheDir?: string;
      loader?: TransformersLoader;
      retryAfterMs?: number;
      now?: () => number;
      fetch?: typeof fetch;
    } = {},
  ) {
    this.model = opts.model ?? LOCAL_DEFAULT_MODEL;
    this.dimensions = opts.dimensions ?? LOCAL_DEFAULT_DIMS;
    this.id = `local:${this.model}`;
    this.loader = opts.loader ?? defaultLoader;
    this.cacheDir = opts.cacheDir ?? localModelsDir();
    this.retryAfterMs = opts.retryAfterMs ?? 10 * 60_000;
    this.now = opts.now ?? Date.now;
    this.fetchImpl = opts.fetch ?? stallSafeFetch();
  }

  /**
   * Load the model once per process (the first time downloads it into the
   * models dir). Safe to call early to warm up. A failed load is not retried
   * on every call (each try would download again): for `retryAfterMs` calls
   * fail fast with the same error, then the next call tries again.
   */
  warmUp(): Promise<Extractor> {
    if (this.failure && this.now() - this.failure.at < this.retryAfterMs) {
      return Promise.reject(this.failure.error);
    }
    if (!this.extractor) {
      const loading = (async () => {
        const lib = await this.loader();
        lib.env.cacheDir = this.cacheDir;
        lib.env.fetch = this.fetchImpl;
        return lib.pipeline('feature-extraction', this.model, { dtype: 'q8' });
      })();
      this.extractor = loading;
      loading.then(
        () => {
          this.failure = null;
        },
        (err: unknown) => {
          this.extractor = null;
          const reason = err instanceof Error ? err.message : String(err);
          this.failure = { at: this.now(), error: new Error(`model ${this.model} could not be loaded: ${reason}`) };
        },
      );
    }
    return this.extractor;
  }

  async embed(text: string): Promise<Float32Array> {
    const extract = await this.warmUp();
    const out = await extract(text, { pooling: 'mean', normalize: true });
    const vec = Float32Array.from(out.data);
    if (vec.length !== this.dimensions) {
      throw new Error(`local embed: ${this.model} returned ${vec.length} dimensions, expected ${this.dimensions} (set SHINOBI_EMBED_DIMS)`);
    }
    return vec;
  }
}
