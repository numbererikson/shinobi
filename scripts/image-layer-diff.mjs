#!/usr/bin/env node
// Compares the amd64 layers of two published image tags and reports how much
// an upgrade from <previous> to <current> downloads.
//
//   node scripts/image-layer-diff.mjs <repo> <previous> <current>
//
// Only the last APP_LAYERS layers (dist, package.json, migrations) may change
// between releases with the same dependencies and base image. Anything below
// them means every server downloads OS packages or node_modules again; in
// GitHub Actions that becomes a warning on the run.

const APP_LAYERS = 3;
const [repo, previous, current] = process.argv.slice(2);
if (!repo || !previous || !current) {
  console.error('usage: image-layer-diff.mjs <repo> <previous-tag> <current-tag>');
  process.exit(2);
}

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(',');

const tokenRes = await fetch(`https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull`);
const { token } = await tokenRes.json();
const headers = { Authorization: `Bearer ${token}`, Accept: ACCEPT };

async function manifest(ref) {
  const res = await fetch(`https://registry-1.docker.io/v2/${repo}/manifests/${ref}`, { headers });
  if (!res.ok) throw new Error(`${repo}:${ref}: HTTP ${res.status}`);
  return res.json();
}

async function layers(tag) {
  const index = await manifest(tag);
  const amd64 = index.manifests?.find((m) => m.platform?.architecture === 'amd64' && m.platform?.os === 'linux');
  const image = amd64 ? await manifest(amd64.digest) : index;
  return image.layers.map((l) => ({ digest: l.digest, size: l.size }));
}

const before = await layers(previous);
const after = await layers(current);
const known = new Set(before.map((l) => l.digest));
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

const changed = after.map((l, i) => ({ ...l, i })).filter((l) => !known.has(l.digest));
const download = changed.reduce((sum, l) => sum + l.size, 0);
const belowApp = changed.filter((l) => l.i < after.length - APP_LAYERS);

console.log(`${previous} -> ${current}: ${changed.length} of ${after.length} layers new, upgrade downloads ${mb(download)}`);
for (const l of changed) console.log(`  layer ${l.i + 1}: ${mb(l.size)} ${l.digest.slice(7, 19)}`);

if (belowApp.length > 0) {
  const msg = `Upgrade from ${previous} downloads ${mb(belowApp.reduce((s, l) => s + l.size, 0))} below the app code (OS packages or node_modules changed). Expected only after a base-image or dependency bump.`;
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : msg);
}
