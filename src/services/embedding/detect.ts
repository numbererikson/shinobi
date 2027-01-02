// Auto-detects which embedding provider to use.
// Order: ollama (a local server the user set up on purpose, serving
// nomic-embed-text) → local (built in, when the optional package is installed)
// → none. Nothing leaves the machine.

import { stderr } from 'node:process';
import { readEnvFile } from '../../dashboard/settings-store.js';
import { LOCAL_DEFAULT_MODEL, localModelsDir, localPackageAvailable } from './local.js';
import type { ConcreteProviderKind } from './types.js';

export interface DetectionResult {
  provider: ConcreteProviderKind | null;
  ollama: { reachable: boolean; has_nomic: boolean; base_url: string; models: string[] };
  local: { installed: boolean; model: string; models_dir: string };
}

const PROBE_TIMEOUT_MS = 1500;

function getEnv(key: string): string | null {
  const env = readEnvFile().values;
  return env[key] ?? process.env[key] ?? null;
}

async function fetchWithTimeout(url: string, opts: RequestInit = {}, ms = PROBE_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface OllamaTagsResponse {
  models?: Array<{ name: string }>;
}

export async function detectAvailableProvider(): Promise<DetectionResult> {
  const ollamaBase = getEnv('SHINOBI_OLLAMA_URL') ?? 'http://localhost:11434';

  let ollamaReachable = false;
  let hasNomic = false;
  let models: string[] = [];
  try {
    const r = await fetchWithTimeout(`${ollamaBase}/api/tags`);
    if (r.ok) {
      ollamaReachable = true;
      const json = (await r.json()) as OllamaTagsResponse;
      models = (json.models ?? []).map((m) => m.name);
      hasNomic = models.some((n) => n.startsWith('nomic-embed-text'));
    }
  } catch {
    ollamaReachable = false;
  }

  let chosen: ConcreteProviderKind | null = null;
  const localInstalled = localPackageAvailable();
  if (ollamaReachable && hasNomic) chosen = 'ollama';
  else if (localInstalled) chosen = 'local';

  return {
    provider: chosen,
    ollama: { reachable: ollamaReachable, has_nomic: hasNomic, base_url: ollamaBase, models },
    local: { installed: localInstalled, model: getEnv('SHINOBI_EMBED_MODEL') ?? LOCAL_DEFAULT_MODEL, models_dir: localModelsDir() },
  };
}

export function logDetection(result: DetectionResult): void {
  stderr.write(`embedding auto-detect:\n`);
  stderr.write(`  ollama: reachable=${result.ollama.reachable} has_nomic=${result.ollama.has_nomic} (${result.ollama.base_url})\n`);
  if (result.ollama.reachable && !result.ollama.has_nomic && result.ollama.models.length > 0) {
    stderr.write(`    models present: ${result.ollama.models.slice(0, 5).join(', ')}${result.ollama.models.length > 5 ? '…' : ''}\n`);
    stderr.write(`    hint: run \`ollama pull nomic-embed-text\` for free local embeddings\n`);
  }
  stderr.write(`  local (built in): ${result.local.installed ? `installed, model ${result.local.model}` : 'not installed (optional package @huggingface/transformers)'}\n`);
  stderr.write(`  → selected: ${result.provider ?? 'none (semantic recall disabled; using fulltext FTS5)'}\n`);
}
