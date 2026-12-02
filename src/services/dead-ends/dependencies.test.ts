import { describe, expect, it } from 'vitest';

import { formatDependency, isManifestPath, manifestDependencies, parseDependency } from './dependencies.js';

describe('dependencies', () => {
  it('parses name@version, scoped names, and a name without a version', () => {
    expect(parseDependency('better-sqlite3@^11.0.0')).toEqual({ name: 'better-sqlite3', spec: '^11.0.0' });
    expect(parseDependency('@huggingface/transformers@4.3.2')).toEqual({ name: '@huggingface/transformers', spec: '4.3.2' });
    expect(parseDependency('Node@22')).toEqual({ name: 'node', spec: '22' });
    expect(parseDependency('laravel/framework')).toEqual({ name: 'laravel/framework', spec: null });
    expect(() => parseDependency('  ')).toThrow(/empty/);
    expect(() => parseDependency('no spaces allowed@1')).toThrow(/not a dependency name/);
    expect(formatDependency({ name: 'php', spec: '^8.3' })).toBe('php@^8.3');
  });

  it('reads npm and Composer manifests', () => {
    const npm = manifestDependencies(
      'package.json',
      JSON.stringify({ dependencies: { 'better-sqlite3': '^11.0.0' }, devDependencies: { vitest: '^2.0.0' }, engines: { node: '>=22', npm: '>=10' } }),
    );
    expect(Object.fromEntries(npm)).toEqual({ 'better-sqlite3': '^11.0.0', vitest: '^2.0.0', node: '>=22' });
    const composer = manifestDependencies('app/composer.json', JSON.stringify({ require: { php: '^8.3', 'Guzzlehttp/Guzzle': '^7' }, 'require-dev': { 'phpunit/phpunit': '^10' } }));
    expect(Object.fromEntries(composer)).toEqual({ php: '^8.3', 'guzzlehttp/guzzle': '^7', 'phpunit/phpunit': '^10' });
    expect(manifestDependencies('package.json', '{ not json')).toEqual(new Map());
    expect(manifestDependencies('Cargo.toml', '')).toEqual(new Map());
  });

  it('knows which paths are manifests, outside vendored folders', () => {
    expect(isManifestPath('package.json')).toBe(true);
    expect(isManifestPath('dashboard-spa/package.json')).toBe(true);
    expect(isManifestPath('composer.json')).toBe(true);
    expect(isManifestPath('node_modules/x/package.json')).toBe(false);
    expect(isManifestPath('vendor/a/b/composer.json')).toBe(false);
    expect(isManifestPath('package-lock.json')).toBe(false);
  });
});
