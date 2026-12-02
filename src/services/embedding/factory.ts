import { detectAvailableProvider, logDetection } from './detect.js';
import { LocalEmbeddingProvider, localPackageAvailable } from './local.js';
import { OllamaEmbeddingProvider } from './ollama.js';
import { OpenAIEmbeddingProvider } from './openai.js';
import { VoyageEmbeddingProvider } from './voyage.js';
import type { ConcreteProviderKind, EmbeddingProvider, EmbeddingProviderKind } from './types.js';

const VALID: ReadonlyArray<EmbeddingProviderKind> = ['local', 'openai', 'voyage', 'ollama', 'auto', 'none'];

function readEnvKind(): EmbeddingProviderKind {
  const raw = (process.env['SHINOBI_EMBED_PROVIDER'] ?? 'auto').toLowerCase();
  if ((VALID as readonly string[]).includes(raw)) {
    return raw as EmbeddingProviderKind;
  }
  return 'auto';
}

function instantiate(kind: ConcreteProviderKind): EmbeddingProvider | null {
  const explicitKey = process.env['SHINOBI_EMBED_API_KEY'];
  const sharedModel = process.env['SHINOBI_EMBED_MODEL'];
  const sharedDims = Number(process.env['SHINOBI_EMBED_DIMS']);
  const dimsValid = Number.isFinite(sharedDims) && sharedDims > 0;

  if (kind === 'local') {
    if (!localPackageAvailable()) return null;
    const opts: { model?: string; dimensions?: number } = {};
    if (sharedModel) opts.model = sharedModel;
    if (dimsValid) opts.dimensions = sharedDims;
    return new LocalEmbeddingProvider(opts);
  }
  if (kind === 'openai') {
    const apiKey = explicitKey ?? process.env['OPENAI_API_KEY'];
    if (!apiKey) return null;
    const opts: { apiKey: string; model?: string; dimensions?: number } = { apiKey };
    if (sharedModel) opts.model = sharedModel;
    if (dimsValid) opts.dimensions = sharedDims;
    return new OpenAIEmbeddingProvider(opts);
  }
  if (kind === 'voyage') {
    const apiKey = explicitKey ?? process.env['VOYAGE_API_KEY'];
    if (!apiKey) return null;
    const opts: { apiKey: string; model?: string; dimensions?: number } = { apiKey };
    if (sharedModel) opts.model = sharedModel;
    if (dimsValid) opts.dimensions = sharedDims;
    return new VoyageEmbeddingProvider(opts);
  }
  if (kind === 'ollama') {
    const opts: { model?: string; baseUrl?: string; dimensions?: number } = {};
    if (sharedModel) opts.model = sharedModel;
    const baseUrl = process.env['SHINOBI_OLLAMA_URL'];
    if (baseUrl) opts.baseUrl = baseUrl;
    if (dimsValid) opts.dimensions = sharedDims;
    return new OllamaEmbeddingProvider(opts);
  }
  return null;
}

async function resolveUncached(): Promise<EmbeddingProvider | null> {
  const kind = readEnvKind();
  if (kind === 'none') return null;
  if (kind !== 'auto') return instantiate(kind);

  const detection = await detectAvailableProvider();
  logDetection(detection);
  if (!detection.provider) return null;
  return instantiate(detection.provider);
}

// One provider per process: detection probes the network and the local
// provider holds a loaded model, so neither should repeat on every call. The
// key holds the settings that pick the provider; changing one (tests, or a
// restart after the Settings page) resolves again.
const ENV_KEYS = ['SHINOBI_EMBED_PROVIDER', 'SHINOBI_EMBED_MODEL', 'SHINOBI_EMBED_DIMS', 'SHINOBI_EMBED_API_KEY', 'SHINOBI_OLLAMA_URL', 'OPENAI_API_KEY', 'VOYAGE_API_KEY'] as const;
let cache: { key: string; provider: Promise<EmbeddingProvider | null> } | null = null;

/**
 * The embedding provider for this process, or null when semantic search is
 * off. SHINOBI_EMBED_PROVIDER picks one (local, ollama, openai, voyage, none);
 * 'auto' (the default) detects in this order: ollama → local → voyage →
 * openai → none.
 */
export function resolveEmbeddingProvider(): Promise<EmbeddingProvider | null> {
  const key = ENV_KEYS.map((k) => process.env[k] ?? '').join('\u0000');
  if (!cache || cache.key !== key) cache = { key, provider: resolveUncached() };
  return cache.provider;
}

export function resetEmbeddingProviderCache(): void {
  cache = null;
}
