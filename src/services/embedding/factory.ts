import { stderr } from 'node:process';
import { detectAvailableProvider, logDetection } from './detect.js';
import { LocalEmbeddingProvider, localPackageAvailable } from './local.js';
import { OllamaEmbeddingProvider } from './ollama.js';
import type { ConcreteProviderKind, EmbeddingProvider, EmbeddingProviderKind } from './types.js';

const VALID: ReadonlyArray<EmbeddingProviderKind> = ['local', 'ollama', 'auto', 'none'];

function readEnvKind(): EmbeddingProviderKind {
  const raw = (process.env['SHINOBI_EMBED_PROVIDER'] ?? 'auto').toLowerCase();
  if ((VALID as readonly string[]).includes(raw)) {
    return raw as EmbeddingProviderKind;
  }
  // A value that names no provider (a removed one included) is reported and read as auto.
  stderr.write(`shinobi embed: SHINOBI_EMBED_PROVIDER=${raw} is not a provider (local, ollama, auto, none); using auto\n`);
  return 'auto';
}

function instantiate(kind: ConcreteProviderKind): EmbeddingProvider | null {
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
const ENV_KEYS = ['SHINOBI_EMBED_PROVIDER', 'SHINOBI_EMBED_MODEL', 'SHINOBI_EMBED_DIMS', 'SHINOBI_OLLAMA_URL'] as const;
let cache: { key: string; provider: Promise<EmbeddingProvider | null> } | null = null;

/**
 * The embedding provider for this process, or null when semantic search is
 * off. SHINOBI_EMBED_PROVIDER picks one (local, ollama, none); 'auto' (the
 * default) takes Ollama when it serves nomic-embed-text, else the built-in
 * model, else none. Nothing is sent to a third party.
 */
export function resolveEmbeddingProvider(): Promise<EmbeddingProvider | null> {
  const key = ENV_KEYS.map((k) => process.env[k] ?? '').join('\u0000');
  if (!cache || cache.key !== key) cache = { key, provider: resolveUncached() };
  return cache.provider;
}

export function resetEmbeddingProviderCache(): void {
  cache = null;
}
