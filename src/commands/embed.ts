// `shinobi embed status` / `shinobi embed backfill`: which embedding model is in
// use, how much of the brain it covers, and filling the gaps by hand (the
// servers also backfill on start-up).

import { stdout } from 'node:process';
import { detectAvailableProvider } from '../services/embedding/detect.js';
import { resolveEmbeddingProvider } from '../services/embedding/factory.js';
import { backfillEmbeddings, embeddingCoverage } from '../services/embedding/store.js';

const HOW_TO =
  'Semantic search is off. Set SHINOBI_EMBED_PROVIDER to local (built in; needs the optional package @huggingface/transformers) or ollama (your Ollama server).\n';

export async function embedStatus(): Promise<void> {
  const provider = await resolveEmbeddingProvider();
  if (!provider) {
    const d = await detectAvailableProvider();
    stdout.write(HOW_TO);
    stdout.write(`  built-in package installed: ${d.local.installed ? 'yes' : 'no'}\n`);
    return;
  }
  stdout.write(`provider: ${provider.id} (${provider.dimensions} dimensions)\n`);
  for (const c of embeddingCoverage(provider)) {
    stdout.write(`  ${c.table.padEnd(10)} ${String(c.current).padStart(6)} / ${String(c.total).padEnd(6)}${c.missing ? `  ${c.missing} to embed` : ''}\n`);
  }
}

export async function embedBackfill(): Promise<boolean> {
  const provider = await resolveEmbeddingProvider();
  if (!provider) {
    stdout.write(HOW_TO);
    return false;
  }
  stdout.write(`backfill with ${provider.id} (the first run downloads the model)\n`);
  const result = await backfillEmbeddings({
    provider,
    onProgress: (table, done, total) => stdout.write(`  ${table}: ${done}/${total}\n`),
  });
  if (!result) return false;
  stdout.write(`done: ${result.embedded} embedded, ${result.failed} failed, ${result.skipped} empty\n`);
  if (result.stopped) stdout.write(`stopped: ${result.stopped}\n`);
  return result.failed === 0;
}
