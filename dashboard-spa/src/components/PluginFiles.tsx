import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowUpCircle, Download, Link2, RotateCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Button } from './ui/Button';
import { PluginSettings } from './PluginSettings';
import {
  checkPluginUpdates,
  errorMessage,
  getPluginCatalog,
  installPluginFromUrl,
  listPluginFiles,
  removePluginFile,
  restartShinobi,
  updatePluginFile,
  type CatalogPlugin,
  type PluginFileInfo,
  type PluginUpdateCheck,
} from '../lib/api';
import { showToast, toastError } from '../lib/toast';

/**
 * An update as "0.2.1 → 0.3.0"; "→ 0.3.0" when only the new version is known.
 * Nothing at all when no version is known: no placeholder is shown.
 */
function versionChange(from: string | null | undefined, to: string | null | undefined): string | null {
  if (from && to) return `${from} → ${to}`;
  if (to) return `→ ${to}`;
  return null;
}

/** "v0.2.1" whether the plugin wrote its version as "0.2.1" or "v0.2.1". */
function versionTag(version: string): string {
  return /^v\d/i.test(version) ? version : `v${version}`;
}

/**
 * Install, update and remove single-file plugins without a terminal:
 * catalog one-click installs, install from URL, update checks, each plugin's
 * settings, and a restart button (Docker brings the process back with the new
 * plugins loaded).
 */
export function PluginFiles() {
  const [files, setFiles] = useState<PluginFileInfo[] | null>(null);
  const [restartNeeded, setRestartNeeded] = useState(false);
  const [canRestart, setCanRestart] = useState(false);
  const [catalog, setCatalog] = useState<CatalogPlugin[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [updates, setUpdates] = useState<Record<string, PluginUpdateCheck>>({});
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await listPluginFiles();
      setFiles(r.files);
      setRestartNeeded(r.restart_needed);
      setCanRestart(r.can_restart);
    } catch {
      setFiles(null);
    }
    try {
      const c = await getPluginCatalog();
      setCatalog(c.plugins);
      setCatalogError(c.error ?? null);
    } catch (e) {
      setCatalogError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one install / update / remove; says how it went and answers whether it worked. */
  async function run(key: string, action: () => Promise<{ ok: boolean; error?: string }>, okText: string, failText: string): Promise<boolean> {
    setBusy(key);
    try {
      const r = await action();
      if (!r.ok) throw new Error(r.error ?? 'The server did not say why.');
      showToast('ok', okText);
      await load();
      return true;
    } catch (e) {
      toastError(failText, e);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function checkUpdates() {
    setBusy('updates');
    try {
      const r = await checkPluginUpdates();
      setUpdates(Object.fromEntries(r.updates.map((u) => [u.file, u])));
      const n = r.updates.filter((u) => u.update_available).length;
      showToast('ok', n ? `${n} update${n === 1 ? '' : 's'} available.` : 'Everything is up to date.');
    } catch (e) {
      toastError('Could not check for updates', e);
    } finally {
      setBusy(null);
    }
  }

  async function restart() {
    setRestarting(true);
    const r = await restartShinobi().catch((e: unknown) => ({ ok: false, error: errorMessage(e) }));
    if (!r.ok) {
      setRestarting(false);
      showToast('err', `Could not restart Shinobi: ${r.error ?? 'the server did not say why.'}`);
      return;
    }
    // Wait for the new process to answer, then reload so the sidebar shows new modules.
    const started = Date.now();
    const poll = async () => {
      try {
        const res = await fetch('/health', { cache: 'no-store' });
        if (res.ok && Date.now() - started > 1500) {
          window.location.reload();
          return;
        }
      } catch {
        /* still restarting */
      }
      if (Date.now() - started < 60_000) {
        setTimeout(() => void poll(), 1000);
      } else {
        setRestarting(false);
        showToast('err', 'Shinobi has not come back after a minute. Check the server, then reload this page.');
      }
    };
    setTimeout(() => void poll(), 1500);
  }

  if (files === null) return null;
  // A catalog entry and an installed file are the same plugin when the entry
  // names that file; the download address is the second way to tell (a server
  // that does not send the file name, or a file installed from that address
  // under another name).
  const catalogEntryFor = (f: PluginFileInfo): CatalogPlugin | undefined =>
    (catalog ?? []).find((p) => p.file !== undefined && p.file === f.file) ??
    (f.url ? (catalog ?? []).find((p) => p.url === f.url) : undefined);
  const installedFileFor = (p: CatalogPlugin): PluginFileInfo | undefined =>
    files.find((f) => p.file !== undefined && f.file === p.file) ?? files.find((f) => f.url === p.url);
  return (
    <section className="bg-panel border border-border rounded-lg p-5 mb-6">
      <div className="flex items-center gap-2 mb-3">
        <h2 className="text-sm text-text flex-1">Plugins on this server</h2>
        <Button size="sm" onClick={() => void checkUpdates()} disabled={busy !== null}>
          <ArrowUpCircle className="w-3.5 h-3.5 mr-1 inline" /> {busy === 'updates' ? 'Checking…' : 'Check for updates'}
        </Button>
      </div>

      {restartNeeded && (
        <div className="mb-3 px-3 py-2 rounded border border-warning/50 bg-warning/10 text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-warning flex-shrink-0" />
          <span className="flex-1">Plugins changed. Restart Shinobi to load them.</span>
          {canRestart ? (
            <Button size="sm" variant="primary" onClick={() => void restart()} disabled={restarting}>
              <RotateCw className="w-3.5 h-3.5 mr-1 inline" /> {restarting ? 'Restarting…' : 'Restart now'}
            </Button>
          ) : (
            <span className="text-text-muted text-xs">Restart the server yourself.</span>
          )}
        </div>
      )}

      {files.length === 0 ? (
        <div className="text-text-muted text-sm mb-4">No plugin files yet.</div>
      ) : (
        <ul className="border border-border rounded divide-y divide-border mb-4">
          {files.map((f) => {
            const upd = updates[f.file];
            // The catalog already knows when one of its plugins has a newer
            // version, before "Check for updates" was pressed.
            const offered = catalogEntryFor(f);
            const updateAvailable = Boolean(upd?.update_available || offered?.update_available);
            const change = updateAvailable
              ? versionChange(upd?.installed_version ?? offered?.installed_version ?? f.version, upd?.available_version ?? offered?.version)
              : null;
            const hasSettings = f.loaded && f.settings_declared > 0;
            return (
              <li key={f.file}>
                <div className="flex items-center gap-3 px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm flex flex-wrap items-center gap-x-2">
                      <span className="min-w-0 break-all">{f.file}</span>
                      {f.version && <span className="text-xs text-text-muted">{versionTag(f.version)}</span>}
                      {f.pending_restart ? (
                        <span className="text-[10px] uppercase tracking-wider text-warning">restart to load</span>
                      ) : f.loaded ? (
                        <span className="text-[10px] uppercase tracking-wider text-success">loaded</span>
                      ) : null}
                      {f.loaded && f.settings_missing.length > 0 && (
                        <span className="text-[10px] uppercase tracking-wider text-warning" title={`Missing: ${f.settings_missing.join(', ')}`}>needs settings</span>
                      )}
                      {updateAvailable && <span className="text-[10px] uppercase tracking-wider text-accent">update available</span>}
                      {change && <span className="text-xs text-accent">{change}</span>}
                    </div>
                    <div className="text-xs text-text-muted truncate">
                      {f.error ? <span className="text-danger">{f.error}</span> : f.url ?? (f.by_agent ? 'Written by your agent.' : 'Copied in by hand (no update source).')}
                      {upd?.error && <span className="text-danger"> · {upd.error}</span>}
                    </div>
                  </div>
                  {hasSettings && (
                    <Button
                      size="sm"
                      variant={settingsOpen === f.file ? 'primary' : 'default'}
                      aria-expanded={settingsOpen === f.file}
                      aria-label={`Settings of ${f.file}`}
                      title="Settings"
                      onClick={() => setSettingsOpen((open) => (open === f.file ? null : f.file))}
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </Button>
                  )}
                  {updateAvailable && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy !== null}
                      onClick={() => void run(f.file, () => updatePluginFile(f.file), `${f.file} updated.`, `Could not update ${f.file}`)}
                    >
                      Update
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy !== null}
                    aria-label={`Remove ${f.file}`}
                    title="Remove"
                    onClick={() => {
                      if (window.confirm(`Remove ${f.file}? Its settings are deleted with it; its data (plugin state) is kept.`)) {
                        void run(f.file, () => removePluginFile(f.file), `${f.file} removed.`, `Could not remove ${f.file}`);
                      }
                    }}
                  >
                    <Trash2 className="w-3 h-3" />
                  </Button>
                </div>
                {hasSettings && settingsOpen === f.file && <PluginSettings file={f.file} onSaved={load} />}
              </li>
            );
          })}
        </ul>
      )}

      <h3 className="text-xs uppercase tracking-wider text-text-muted mb-2">Catalog</h3>
      {catalogError && <div className="text-xs text-danger mb-2 break-words">{catalogError}</div>}
      {catalog && catalog.length > 0 && (
        <ul className="space-y-2 mb-4">
          {catalog.map((p) => {
            const installedFile = installedFileFor(p);
            const hasUpdate = p.installed && p.update_available === true;
            const change = hasUpdate ? versionChange(p.installed_version, p.version) : null;
            return (
              <li key={p.id} className="bg-bg border border-border rounded p-3 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-text flex flex-wrap items-baseline gap-x-2">
                    <span className="min-w-0 break-words">{p.name}</span>
                    {p.version && <span className="text-xs text-text-muted">{versionTag(p.version)}</span>}
                  </div>
                  <div className="text-xs text-text-muted">{p.description}</div>
                  {hasUpdate && (
                    <div className="text-xs text-accent mt-1">Update available{change ? `: ${change}` : ''}</div>
                  )}
                </div>
                {!p.installed ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => void run(p.id, () => installPluginFromUrl(p.url), `${p.name} installed.`, `Could not install ${p.name}`)}
                  >
                    <Download className="w-3.5 h-3.5 mr-1 inline" /> {busy === p.id ? 'Installing…' : 'Install'}
                  </Button>
                ) : hasUpdate && installedFile ? (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => void run(p.id, () => updatePluginFile(installedFile.file), `${p.name} updated.`, `Could not update ${p.name}`)}
                  >
                    {busy === p.id ? 'Updating…' : 'Update'}
                  </Button>
                ) : (
                  <span className="text-xs text-success self-center whitespace-nowrap">
                    Installed{p.installed_version ? ` ${versionTag(p.installed_version)}` : ''}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <h3 className="text-xs uppercase tracking-wider text-text-muted mb-2">
        <label htmlFor="plugin-install-url">Install from URL</label>
      </h3>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const target = url.trim();
          if (!target) return;
          // The typed address stays in the field when the install fails, so it can be corrected.
          void run('url', () => installPluginFromUrl(target), 'Plugin installed.', 'Could not install the plugin').then((ok) => {
            if (ok) setUrl('');
          });
        }}
      >
        <input
          id="plugin-install-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://…/shinobi-plugin-something.mjs"
          className="flex-1 min-w-0 bg-bg border border-border rounded px-3 py-1.5 text-sm text-text placeholder:text-text-dim focus:outline-none focus:border-accent"
        />
        <Button type="submit" variant="primary" disabled={busy !== null || !url.trim()}>
          <Link2 className="w-3.5 h-3.5 mr-1 inline" /> {busy === 'url' ? 'Installing…' : 'Install'}
        </Button>
      </form>
      <p className="text-xs text-text-muted mt-2">A plugin runs with full access to this server. Only install plugins you trust.</p>
    </section>
  );
}
