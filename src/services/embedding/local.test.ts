import { describe, expect, it, vi } from 'vitest';

import { LOCAL_DEFAULT_MODEL, LocalEmbeddingProvider, localPackageAvailable, stallSafeFetch, type TransformersModule } from './local.js';

function fakeLib(vector: number[], fail = 0): { lib: TransformersModule; pipeline: ReturnType<typeof vi.fn> } {
  let failures = fail;
  const pipeline = vi.fn(async () => {
    if (failures-- > 0) throw new Error('download failed');
    return async (_text: string, opts: { pooling: string; normalize: boolean }) => {
      expect(opts).toEqual({ pooling: 'mean', normalize: true });
      return { data: Float32Array.from(vector) };
    };
  });
  return { lib: { env: { cacheDir: '' }, pipeline } as unknown as TransformersModule, pipeline };
}

describe('LocalEmbeddingProvider', () => {
  it('loads the quantized model once into the models dir and embeds', async () => {
    const { lib, pipeline } = fakeLib([0.6, 0.8, 0]);
    const p = new LocalEmbeddingProvider({ dimensions: 3, cacheDir: '/data/models', loader: async () => lib });
    expect(p.id).toBe(`local:${LOCAL_DEFAULT_MODEL}`);
    expect(Array.from(await p.embed('hello'))).toEqual([0.6000000238418579, 0.800000011920929, 0]);
    await p.embed('again');
    expect(pipeline).toHaveBeenCalledTimes(1);
    expect(pipeline).toHaveBeenCalledWith('feature-extraction', LOCAL_DEFAULT_MODEL, { dtype: 'q8' });
    expect(lib.env.cacheDir).toBe('/data/models');
  });

  it('after a failed load fails fast for a while instead of downloading again on every call, then retries', async () => {
    const { lib, pipeline } = fakeLib([1, 0], 1);
    let t = 1_000;
    const p = new LocalEmbeddingProvider({ dimensions: 2, cacheDir: 'x', loader: async () => lib, retryAfterMs: 60_000, now: () => t });
    await expect(p.embed('a')).rejects.toThrow(/download failed/);
    await expect(p.embed('b')).rejects.toThrow(/model .* could not be loaded: download failed/);
    await expect(p.embed('c')).rejects.toThrow(/could not be loaded/);
    expect(pipeline).toHaveBeenCalledTimes(1);
    t += 60_000;
    expect((await p.embed('d')).length).toBe(2);
    expect(pipeline).toHaveBeenCalledTimes(2);
  });

  it('rejects a model whose vectors do not have the expected size', async () => {
    const { lib } = fakeLib([1, 0, 0, 0]);
    const p = new LocalEmbeddingProvider({ model: 'org/other', dimensions: 384, cacheDir: 'x', loader: async () => lib });
    expect(p.id).toBe('local:org/other');
    await expect(p.embed('a')).rejects.toThrow(/returned 4 dimensions, expected 384/);
  });

  it('hands the model library a fetch that gives up on stalled downloads', async () => {
    const { lib } = fakeLib([1, 0]);
    const own = vi.fn() as unknown as typeof fetch;
    const p = new LocalEmbeddingProvider({ dimensions: 2, cacheDir: 'x', loader: async () => lib, fetch: own });
    await p.embed('a');
    expect(lib.env.fetch).toBe(own);
  });

  it('finds the optional package in this install', () => {
    expect(localPackageAvailable()).toBe(true);
  });
});

describe('stallSafeFetch', () => {
  const streamOf = (chunks: number, thenHang: boolean): ReadableStream<Uint8Array> => {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent < chunks) {
          sent++;
          c.enqueue(new Uint8Array([1, 2, 3]));
        } else if (!thenHang) {
          c.close();
        }
        // thenHang: never enqueue again, like a CDN connection that went quiet.
        return thenHang && sent >= chunks ? new Promise(() => {}) : undefined;
      },
    });
  };

  it('passes a healthy download through as a standard Response', async () => {
    const f = stallSafeFetch(async () => new Response(streamOf(2, false), { status: 200, headers: { 'content-length': '6' } }), 200);
    const res = await f('https://example.test/model.onnx');
    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get('content-length')).toBe('6');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 1, 2, 3]));
  });

  it('fails the read when the body stops arriving', async () => {
    // The underlying stream ignores the abort: detection must not depend on it.
    const f = stallSafeFetch(async () => new Response(streamOf(1, true), { status: 200 }), 50);
    const res = await f('https://example.test/model.onnx?sig=secret');
    await expect(res.arrayBuffer()).rejects.toThrow(/download stalled: no data for 0 s: https:\/\/example.test\/model.onnx$/);
  });

  it('fails when no response arrives at all', async () => {
    const f = stallSafeFetch(
      (_i, init) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
      50,
    );
    await expect(f('https://example.test/x')).rejects.toThrow(/no response for 0 s/);
  });
});
