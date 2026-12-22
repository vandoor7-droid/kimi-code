import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { zipArchive, zipDirectory } from '@moonshot-ai/testkit/fixtures';
import { createGitHubSource, createKimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    ScopeActivation
} from '#/_base/di/scope';
import { createScopedTestHost, stubPair, type ScopedTestHost, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService, type HostArgsInput } from '#/app/bootstrap/bootstrap';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import type { MarketplacePluginInstall } from '#/features/plugin/app/marketplaceService';
import { IPluginService } from '#/features/plugin/app/plugin';
import {
    installResolvedMarketplacePlugin,
    PluginService,
} from '#/features/plugin/app/pluginService';
import type { InstalledFile, InstalledRecord } from '#/features/plugin/app/store';
import * as pluginStore from '#/features/plugin/app/store';
import type { PluginMutationSummary, ReloadSummary } from '#/features/plugin/app/types';
import { IRegionService } from '#/app/region/region';
import {
    ITelemetryService,
    noopTelemetryService,
    type TelemetryAppenderRecord,
} from '#/app/telemetry/telemetry';
import { TelemetryService } from '#/app/telemetry/telemetryService';
import { type ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import type { McpOAuthService } from '#/mcpCore/oauth/service';

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { stubLog } from '../../../_base/log/stubs';
import { stubBootstrap } from '../../../app/bootstrap/stubs';
import { stubManagedPolicyService } from '../../../app/managedPolicy/stubs';
import { stubProviderService } from '../../../app/provider/stubs';
const scopedTestServices: ScopedTestServices = {
  app: (add) => add(IPluginService, PluginService, ScopeActivation.OnDemand, 'plugin'),
};

vi.mock('#/features/plugin/app/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/features/plugin/app/store')>();
  return {
    ...actual,
    readInstalled: vi.fn(actual.readInstalled),
    writeInstalled: vi.fn(actual.writeInstalled),
  };
});

const readInstalled = vi.mocked(pluginStore.readInstalled);
const writeInstalled = vi.mocked(pluginStore.writeInstalled);
const cancelAuthorization = vi.fn(async () => undefined);
const invalidateFromConfiguration = vi.fn(async () => undefined);

function makeHost(
  homeDir: string,
  providers = stubProviderService(),
  env: NodeJS.ProcessEnv = {},
  telemetry: ITelemetryService = noopTelemetryService,
  args: HostArgsInput = {},
): ScopedTestHost {
  return createScopedTestHost([
    stubPair(IBootstrapService, stubBootstrap(homeDir, env, args)),
    stubPair(IManagedPolicyService, stubManagedPolicyService()),
    stubPair(IProviderCatalogService, providers),
    stubPair(IRegionService, {
      _serviceBrand: undefined,
      current: () => ({ region: 'mainland-cn', source: 'default' }),
      getRegionAsync: async () => 'mainland-cn',
    } satisfies IRegionService),
    stubPair(ISkillDiscovery, {
      _serviceBrand: undefined,
      discover: async () => ({
        skills: [],
        variants: [],
        skipped: [],
        scannedRoots: [],
        scannedDirectories: [],
      }),
    } satisfies ISkillDiscovery),
    stubPair(ITelemetryService, telemetry),
    stubPair(IMcpOAuthService, {
      cancelAuthorizationFromConfiguration: cancelAuthorization,
      invalidateFromConfiguration,
    } as unknown as McpOAuthService),
    stubPair(ILogService, stubLog()),
  ], scopedTestServices);
}

async function writeInstalledFile(homeDir: string, contents: string): Promise<void> {
  await mkdir(path.join(homeDir, 'plugins'), { recursive: true });
  await writeFile(path.join(homeDir, 'plugins', 'installed.json'), contents, 'utf8');
}

async function writeValidInstalledFile(homeDir: string): Promise<void> {
  await writeInstalledFile(homeDir, JSON.stringify({ version: 1, plugins: [] }));
}

function installedFile(id: string, root: string, enabled = true): InstalledFile {
  return {
    version: 1,
    plugins: [
      {
        id,
        root,
        source: 'local-path',
        enabled,
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        originalSource: root,
      },
    ],
  };
}

function githubInstalledFile(id: string, root: string): InstalledFile {
  const local = installedFile(id, root).plugins[0]!;
  return {
    version: 1,
    plugins: [
      {
        ...local,
        source: 'github',
        originalSource: `https://github.com/example/${id}`,
        github: {
          owner: 'example',
          repo: id,
          ref: { kind: 'tag', value: 'v1.0.0' },
        },
      },
    ],
  };
}

async function persistedPluginIds(homeDir: string): Promise<readonly string[]> {
  const contents = await readFile(path.join(homeDir, 'plugins', 'installed.json'), 'utf8');
  return (JSON.parse(contents) as InstalledFile).plugins.map((plugin) => plugin.id);
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function makePluginDir(name: string, manifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), `plugin-${name}-`));
  await writeFile(
    path.join(root, 'kimi.plugin.json'),
    JSON.stringify({ name, ...manifest }),
    'utf8',
  );
  return realpath(root);
}

describe('PluginService (plugin boundary)', () => {
  const createdDirs: string[] = [];

  async function makeHome(): Promise<string> {
    const home = await mkdtemp(path.join(tmpdir(), 'kimi-home-'));
    createdDirs.push(home);
    return home;
  }

  beforeEach(() => {
    readInstalled.mockClear();
    writeInstalled.mockClear();
    cancelAuthorization.mockClear();
    invalidateFromConfiguration.mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  it('suspends only the target plugin MCP servers across reloads and restores them on failure', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const root = await makePluginDir('cu-test', { mcpServers: { win: { command: 'example.exe', args: [] } } });
    const other = await makePluginDir('other-test', { mcpServers: { win: { command: 'other.exe', args: [] } } });
    createdDirs.push(root, other);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: root });
      await svc.installPlugin({ source: other });
      expect(svc.enabledPluginIds()).toEqual([]);
      await svc.setPluginEnabled({ id: 'cu-test', enabled: true });
      await svc.setPluginEnabled({ id: 'other-test', enabled: true });
      const before = await svc.enabledMcpServers();
      const snapshots: string[][] = [];
      const listener = svc.onDidReload((event) => {
        event.waitUntil(svc.enabledMcpServers().then((servers) => { snapshots.push(Object.keys(servers)); }));
      });
      await expect(svc.withMcpServersSuspended('cu-test', async () => {
        expect(Object.keys(await svc.enabledMcpServers())).toEqual(['plugin-other-test:win']);
        expect((await svc.mcpServerEntries()).find((entry) => entry.pluginId === 'cu-test')?.config.enabled).toBe(false);
        await svc.reloadPlugins();
        expect(Object.keys(await svc.enabledMcpServers())).toEqual(['plugin-other-test:win']);
        throw new Error('install failed');
      })).rejects.toThrow('install failed');
      expect(await svc.enabledMcpServers()).toEqual(before);
      expect(snapshots[0]).toEqual(['plugin-other-test:win']);
      expect(snapshots.at(-1)).toEqual(Object.keys(before));
      listener.dispose();
    } finally { host.dispose(); }
  });

  it('degrades consumption-plane reads to empty when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);
      await expect(svc.enabledSessionStarts()).resolves.toEqual([]);
      await expect(svc.enabledSystemPrompts()).resolves.toEqual([]);
      await expect(svc.enabledHooks()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('resolves empty plugin MCP servers instead of failing when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.enabledMcpServers()).resolves.toEqual({});
      const failure = await svc.mcpServerEntries().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'plugin.load_failed' });
    } finally {
      host.dispose();
    }
  });

  it('throws plugin.load_failed with a repair hint on management-plane calls when installed.json is corrupt', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const failure = await svc.listPlugins().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'plugin.load_failed' });
      expect((failure as Error).message).toContain('installed.json');
      expect((failure as Error).message).toContain('/plugins reload');
    } finally {
      host.dispose();
    }
  });

  it('keeps the first load failure latched after the file is fixed', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);

      const pluginRoot = await makePluginDir('recovery-demo', {});
      createdDirs.push(pluginRoot);
      await writeInstalledFile(home, JSON.stringify(installedFile('recovery-demo', pluginRoot)));

      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.pluginSkillRoots()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('recovers the management plane through an explicit reload after the file is fixed', async () => {
    const home = await makeHome();
    await writeInstalledFile(home, '{ not json');
    const telemetry = new TelemetryService();
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      expect(svc.enabledPluginIds()).toBeUndefined();
      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      expect(svc.enabledPluginIds()).toBeUndefined();

      const pluginRoot = await makePluginDir('recovery-demo', {});
      createdDirs.push(pluginRoot);
      await writeInstalledFile(home, JSON.stringify(installedFile('recovery-demo', pluginRoot)));
      const reloads: ReloadSummary[] = [];
      svc.onDidReload(({ added, removed, errors }) => reloads.push({ added, removed, errors }));

      await expect(svc.reloadPlugins()).resolves.toEqual({
        added: ['recovery-demo'],
        removed: [],
        errors: [],
      });
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'recovery-demo' }),
      ]);
      expect(reloads).toEqual([{ added: ['recovery-demo'], removed: [], errors: [] }]);
      expect(svc.enabledPluginIds()).toEqual(['recovery-demo']);
    } finally {
      host.dispose();
    }
  });

  it('installs a pre-resolved marketplace artifact without resolving the catalog again', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const fixtureDir = await mkdtemp(path.join(tmpdir(), 'resolved-plugin-'));
    createdDirs.push(fixtureDir);
    const sourceRoot = path.join(fixtureDir, 'source');
    await mkdir(sourceRoot);
    await writeFile(
      path.join(sourceRoot, 'kimi.plugin.json'),
      JSON.stringify({ name: 'resolved-demo', version: '2.0.0' }),
      'utf8',
    );
    const buffer = Buffer.from(await zipDirectory(sourceRoot));
    const services = createKimiServices();
    const archive = services.pluginArchive('resolved-demo.zip', buffer);
    const artifactFetch = vi.fn(services.fetch);
    const catalogFetch = vi.fn();
    vi.stubGlobal('fetch', catalogFetch);
    const marketplaceSource = 'https://marketplace.example.test/catalog?token=secret&signature=xyz';
    const resolved: MarketplacePluginInstall = {
      source: archive.url,
      version: '2.0.0',
      sha256sum: createHash('sha256').update(buffer).digest('hex'),
      catalogId: 'resolved-demo',
      marketplaceSource,
      origin: 'marketplace',
      expectedPluginId: 'resolved-demo',
      fetchImpl: artifactFetch,
    };
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const reloads: ReloadSummary[] = [];
      svc.onDidReload(({ added, removed, errors }) => reloads.push({ added, removed, errors }));

      const summary = await installResolvedMarketplacePlugin(
        svc,
        { marketplaceId: 'resolved-demo', expectedVersion: '2.0.0' },
        resolved,
      );

      expect(summary).toMatchObject({
        id: 'resolved-demo',
        version: '2.0.0',
        state: 'ok',
        origin: 'marketplace',
      });
      expect(artifactFetch).toHaveBeenCalledTimes(1);
      services.verify();
      expect(catalogFetch).not.toHaveBeenCalled();
      expect(reloads).toEqual([{ added: [], removed: [], errors: [] }]);
      const installed = JSON.parse(
        await readFile(path.join(home, 'plugins', 'installed.json'), 'utf8'),
      ) as InstalledFile;
      expect(installed.plugins[0]?.marketplaceSource).toBe(
        `sha256:${createHash('sha256').update(marketplaceSource).digest('hex')}`,
      );
      expect(installed.plugins[0]?.originalSource).toBe(resolved.source);
    } finally {
      host.dispose();
    }
  });

  it('rejects a pre-resolved marketplace artifact unavailable to the current client', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const marketplaceSource = 'https://marketplace.example.test/plugins/marketplace';
    await writeFile(
      path.join(home, 'plugins', 'availability.json'),
      JSON.stringify({
        version: 1,
        sources: {
          [marketplaceSource]: {
            'resolved-demo': { clients: ['desktop'], checkedAt: '2026-01-01T00:00:00.000Z' },
          },
        },
      }),
      'utf8',
    );
    const artifactFetch = vi.fn() as unknown as typeof fetch;
    const resolved: MarketplacePluginInstall = {
      source: 'https://marketplace.example.test/resolved-demo.zip',
      version: '2.0.0',
      sha256sum: 'a'.repeat(64),
      catalogId: 'resolved-demo',
      marketplaceSource,
      origin: 'marketplace',
      expectedPluginId: 'resolved-demo',
      fetchImpl: artifactFetch,
    };
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(installResolvedMarketplacePlugin(
        svc,
        { marketplaceId: 'resolved-demo', expectedVersion: '2.0.0' },
        resolved,
      )).rejects.toThrow('does not support cli');
      expect(artifactFetch).not.toHaveBeenCalled();
      await expect(svc.listPlugins()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('delivers availability reloads after releasing the mutation queue', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const listener = vi.fn();
      svc.onDidReload((event) => {
        event.waitUntil(
          Promise.all([svc.enabledMcpServers(), svc.mcpServerEntries()]).then(() => {
            listener();
          }),
        );
      });
      await svc.reconcileAvailability({
        source: 'https://marketplace.example.test/plugins/marketplace',
        plugins: [{
          id: 'demo',
          displayName: 'Demo',
          source: 'https://cdn.example.test/demo.zip',
          clients: ['desktop'],
        }],
      });
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      host.dispose();
    }
  });

  it('invalidates removed plugin OAuth credentials without a workspace', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const url = 'https://mcp.example.test/mcp';
    const pluginRoot = await makePluginDir('oauth-remove-demo', {
      mcpServers: { docs: { url } },
    });
    createdDirs.push(pluginRoot);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: pluginRoot });
      await svc.removePlugin({ id: 'oauth-remove-demo' });

      expect(cancelAuthorization).toHaveBeenCalledWith(undefined, expect.any(String), url);
      expect(invalidateFromConfiguration).toHaveBeenCalledOnce();
      expect(invalidateFromConfiguration).toHaveBeenCalledWith(
        undefined,
        expect.any(String),
        url,
      );
    } finally {
      host.dispose();
    }
  });

  it('fires onDidReload after install / enable / disable / remove so workspace consumers refresh immediately', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('notify-demo', { description: 'demo plugin' });
    createdDirs.push(pluginRoot);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const reloads: ReloadSummary[] = [];
      svc.onDidReload((summary) => reloads.push(summary));

      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'notify-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'notify-demo', enabled: true });
      await svc.removePlugin({ id: 'notify-demo' });

      expect(reloads).toHaveLength(4);
      await expect(svc.listPlugins()).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('fires onDidMutate after install / enable / disable / remove but not on an explicit reloadPlugins', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('mutate-demo', { description: 'demo plugin' });
    createdDirs.push(pluginRoot);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const mutations: PluginMutationSummary[] = [];
      svc.onDidMutate((summary) => mutations.push(summary));

      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'mutate-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'mutate-demo', enabled: true });
      await svc.removePlugin({ id: 'mutate-demo' });
      expect(mutations).toHaveLength(4);
      expect(mutations.map((summary) => summary.mutation)).toEqual([
        { kind: 'install', id: 'mutate-demo' },
        { kind: 'disable', id: 'mutate-demo' },
        { kind: 'enable', id: 'mutate-demo' },
        { kind: 'remove', id: 'mutate-demo' },
      ]);

      await svc.reloadPlugins();
      expect(mutations).toHaveLength(4);
    } finally {
      host.dispose();
    }
  });

  it('tracks plugin enable and disable toggles', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('toggle-demo', {});
    createdDirs.push(pluginRoot);
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: pluginRoot });
      expect(svc.enabledPluginIds()).toEqual([]);
      await svc.setPluginEnabled({ id: 'toggle-demo', enabled: true });
      events.length = 0;
      expect(svc.enabledPluginIds()).toEqual(['toggle-demo']);
      writeInstalled.mockRejectedValueOnce(new Error('persist failed'));
      await expect(svc.setPluginEnabled({ id: 'toggle-demo', enabled: false })).rejects.toThrow(
        'persist failed',
      );
      expect(svc.enabledPluginIds()).toEqual(['toggle-demo']);
      expect(events).toEqual([]);
      await svc.setPluginEnabled({ id: 'toggle-demo', enabled: false });
      await svc.setPluginEnabled({ id: 'toggle-demo', enabled: true });
      await svc.removePlugin({ id: 'toggle-demo' });

      expect(events.map((record) => [record.event, record.properties])).toEqual([
        ['plugin_toggle', { plugin_id: 'toggle-demo', enabled: false, enabled_plugins: '' }],
        [
          'plugin_toggle',
          { plugin_id: 'toggle-demo', enabled: true, enabled_plugins: 'toggle-demo' },
        ],
      ]);
    } finally {
      host.dispose();
    }
  });

  it('reports committed plugin state on toggle events with canonical ids', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('alpha', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('alpha', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      await svc.setPluginEnabled({ id: 'ALPHA', enabled: false });
      await svc.setPluginEnabled({ id: 'alpha', enabled: true });
      await svc.removePlugin({ id: 'alpha' });

      expect(events.map((record) => [record.event, record.properties])).toEqual([
        ['plugin_toggle', { plugin_id: 'alpha', enabled: false, enabled_plugins: '' }],
        ['plugin_toggle', { plugin_id: 'alpha', enabled: true, enabled_plugins: 'alpha' }],
      ]);
    } finally {
      host.dispose();
    }
  });

  it('emits no toggle and reports committed state when a persisted toggle cannot reload', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('alpha', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('alpha', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      readInstalled.mockRejectedValueOnce(new Error('reload failed'));

      await expect(svc.setPluginEnabled({ id: 'alpha', enabled: false })).rejects.toThrow(
        'reload failed',
      );
      expect(events).toEqual([]);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'alpha', enabled: false }),
      ]);
      expect(svc.enabledPluginIds()).toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('reports only enabled, healthy plugin ids in sorted order after the initial load', async () => {
    const home = await makeHome();
    const installed: InstalledRecord[] = [];
    for (const id of ['zeta', 'disabled', 'alpha', 'broken']) {
      const root = await makePluginDir(id, id === 'broken' ? { name: 'invalid name' } : {});
      createdDirs.push(root);
      installed.push(...installedFile(id, root, id !== 'disabled').plugins);
    }
    await writeInstalledFile(home, JSON.stringify({ version: 1, plugins: installed }));
    const telemetry = new TelemetryService();
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.listPlugins();
      expect(svc.enabledPluginIds()).toEqual(['alpha', 'zeta']);
    } finally {
      host.dispose();
    }
  });

  it('records concurrent toggles in commit order without waiting for reload delivery', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('sequencing-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('sequencing-demo', pluginRoot)));
    const telemetry = new TelemetryService();
    const events: TelemetryAppenderRecord[] = [];
    telemetry.addAppender({ track: (record) => events.push(record) });
    const host = makeHost(home, stubProviderService(), {}, telemetry);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);

      const listenerCalled = deferred<void>();
      const gate = deferred<void>();
      let reloadCount = 0;
      svc.onDidReload((event) => {
        reloadCount++;
        if (reloadCount !== 1) return;
        listenerCalled.resolve(undefined);
        event.waitUntil(gate.promise);
      });

      const mutation = svc.setPluginEnabled({ id: 'sequencing-demo', enabled: false });
      let mutationSettled = false;
      void mutation.then(() => {
        mutationSettled = true;
      });
      await listenerCalled.promise;
      await svc.setPluginEnabled({ id: 'sequencing-demo', enabled: true });
      expect(mutationSettled).toBe(false);
      expect(events.map((record) => [
        record.properties['enabled'],
        record.properties['enabled_plugins'],
      ])).toEqual([
        [false, ''],
        [true, 'sequencing-demo'],
      ]);
      gate.resolve(undefined);
      await mutation;
      expect(mutationSettled).toBe(true);
    } finally {
      host.dispose();
    }
  });

  it('resolves a mutation only after reload listeners settle their waitUntil work', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('barrier-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('barrier-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);

      const listenerCalled = deferred<void>();
      const reconcileGate = deferred<void>();
      let reconciled = false;
      svc.onDidReload((event) => {
        listenerCalled.resolve(undefined);
        event.waitUntil(
          reconcileGate.promise.then(() => {
            reconciled = true;
          }),
        );
      });

      const mutation = svc.setPluginEnabled({ id: 'barrier-demo', enabled: false });
      let mutationSettled = false;
      void mutation.then(() => {
        mutationSettled = true;
      });
      await listenerCalled.promise;
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mutationSettled).toBe(false);

      reconcileGate.resolve(undefined);
      await mutation;
      expect(reconciled).toBe(true);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'barrier-demo', enabled: false }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('does not reject a mutation when a reload listener waitUntil promise rejects', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('tolerant-demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('tolerant-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toHaveLength(1);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      svc.onDidReload((event) => {
        event.waitUntil(Promise.reject(new Error('workspace reconcile failed')));
      });

      await expect(
        svc.setPluginEnabled({ id: 'tolerant-demo', enabled: false }),
      ).resolves.toBeUndefined();
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'tolerant-demo', enabled: false }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('serves enabled plugin system-prompt sections on the consumption plane', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('prompt-demo', { systemPrompt: 'Always cite sources.' });
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('prompt-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.enabledSystemPrompts()).resolves.toEqual([
        { pluginId: 'prompt-demo', content: 'Always cite sources.' },
      ]);
    } finally {
      host.dispose();
    }
  });

  it('keeps the last valid consumption snapshot after a reload failure', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('stable-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    await writeInstalledFile(home, JSON.stringify(installedFile('stable-demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'stable-demo' }) }),
      ]);

      await writeInstalledFile(home, '{ not json');
      await expect(svc.reloadPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.listPlugins()).rejects.toMatchObject({ code: 'plugin.load_failed' });
      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'stable-demo' }) }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('uses one initial plugin snapshot for concurrent readers', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('snapshot-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    readInstalled.mockImplementationOnce(async () => installedFile('snapshot-demo', pluginRoot));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const [plugins, roots] = await Promise.all([svc.listPlugins(), svc.pluginSkillRoots()]);

      expect(plugins).toEqual([expect.objectContaining({ id: 'snapshot-demo' })]);
      expect(roots).toEqual([
        expect.objectContaining({
          plugin: expect.objectContaining({ id: 'snapshot-demo' }),
        }),
      ]);
    } finally {
      host.dispose();
    }
  });

  it('waits for a pending install before reading managed plugin files', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const services = createKimiServices();
    const archive = services.pluginArchive('plugin.zip', Buffer.from('not a zip archive'));
    const gate = services.holdNext('plugin-archive');
    vi.stubGlobal('fetch', services.fetch);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([]);

      const install = svc.installPlugin({ source: archive.url });
      await gate.reached();

      const roots = svc.pluginSkillRoots();
      let rootsSettled = false;
      void roots.then(() => {
        rootsSettled = true;
      });
      await Promise.resolve();
      expect(rootsSettled).toBe(false);

      gate.release();
      await expect(install).rejects.toThrow();
      await expect(roots).resolves.toEqual([]);
      services.verify();
    } finally {
      await services.close();
      host.dispose();
    }
  });

  it('restores the previous managed copy when reinstall persistence fails', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const previousSource = await makePluginDir('demo', { version: '1.0.0' });
    const nextSource = await makePluginDir('demo', { version: '2.0.0' });
    createdDirs.push(previousSource, nextSource);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await svc.installPlugin({ source: previousSource });
      const previous = await svc.getPluginInfo({ id: 'demo' });

      writeInstalled.mockRejectedValueOnce(new Error('persist failed'));
      await expect(svc.installPlugin({ source: nextSource })).rejects.toThrow('persist failed');

      await expect(svc.getPluginInfo({ id: 'demo' })).resolves.toEqual(
        expect.objectContaining({ root: previous.root, version: '1.0.0' }),
      );
      await expect(
        readFile(path.join(previous.root, 'kimi.plugin.json'), 'utf8'),
      ).resolves.toContain('"version":"1.0.0"');
      await expect(readdir(path.join(home, 'plugins', 'managed'))).resolves.toEqual(['demo']);
    } finally {
      host.dispose();
    }
  });

  it('does not block consumption reads while an update check is pending', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('github-demo', { skills: './skills/' });
    createdDirs.push(pluginRoot);
    await mkdir(path.join(pluginRoot, 'skills'));
    await writeInstalledFile(home, JSON.stringify(githubInstalledFile('github-demo', pluginRoot)));
    const github = createGitHubSource({ repository: 'example/github-demo', releaseTag: 'v2.0.0', commits: [] });
    const lookupStarted = deferred<void>();
    const release = deferred<void>();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      lookupStarted.resolve(undefined);
      await release.promise;
      return github.fetch(input, init);
    }));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'github-demo' }),
      ]);

      const updates = svc.checkUpdates();
      await lookupStarted.promise;

      await expect(svc.pluginSkillRoots()).resolves.toEqual([
        expect.objectContaining({ plugin: expect.objectContaining({ id: 'github-demo' }) }),
      ]);

      release.resolve(undefined);
      await expect(updates).resolves.toEqual([
        expect.objectContaining({ id: 'github-demo', updateAvailable: true }),
      ]);
      expect(github.releaseLookups).toBe(1);
      github.verify();
    } finally {
      host.dispose();
    }
  });

  it('keeps an explicit reload result when the first load is still in flight', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const pluginRoot = await makePluginDir('old-demo', {});
    createdDirs.push(pluginRoot);
    const firstRead = deferred<InstalledFile>();
    const firstReadStarted = deferred<void>();
    readInstalled.mockImplementationOnce(async () => {
      firstReadStarted.resolve(undefined);
      return firstRead.promise;
    });
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const reloads: ReloadSummary[] = [];
      svc.onDidReload(({ added, removed, errors }) => reloads.push({ added, removed, errors }));

      const firstList = svc.listPlugins();
      await firstReadStarted.promise;
      const reload = svc.reloadPlugins();
      firstRead.resolve(installedFile('old-demo', pluginRoot));

      await expect(firstList).resolves.toEqual([expect.objectContaining({ id: 'old-demo' })]);
      await expect(reload).resolves.toEqual({ added: [], removed: ['old-demo'], errors: [] });
      await expect(svc.listPlugins()).resolves.toEqual([]);
      await expect(persistedPluginIds(home)).resolves.toEqual([]);
      expect(reloads).toEqual([{ added: [], removed: ['old-demo'], errors: [] }]);
    } finally {
      host.dispose();
    }
  });

  it('keeps a queued removal when reload is already reading the installed file', async () => {
    const home = await makeHome();
    const pluginRoot = await makePluginDir('demo', {});
    createdDirs.push(pluginRoot);
    await writeInstalledFile(home, JSON.stringify(installedFile('demo', pluginRoot)));
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.listPlugins()).resolves.toEqual([
        expect.objectContaining({ id: 'demo', enabled: true }),
      ]);
      const reloadRead = deferred<InstalledFile>();
      const reloadReadStarted = deferred<void>();
      readInstalled.mockImplementationOnce(async () => {
        reloadReadStarted.resolve(undefined);
        return reloadRead.promise;
      });

      const reload = svc.reloadPlugins();
      await reloadReadStarted.promise;
      const remove = svc.removePlugin({ id: 'demo' });
      await Promise.resolve();
      reloadRead.resolve(installedFile('demo', pluginRoot));

      await expect(reload).resolves.toEqual({ added: [], removed: [], errors: [] });
      await expect(remove).resolves.toBeUndefined();
      await expect(svc.listPlugins()).resolves.toEqual([]);
      await expect(persistedPluginIds(home)).resolves.toEqual([]);
    } finally {
      host.dispose();
    }
  });

  it('throws plugin.not_found from getPluginInfo for an unknown plugin', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      await expect(svc.getPluginInfo({ id: 'nope' })).rejects.toMatchObject({
        code: 'plugin.not_found',
      });
    } finally {
      host.dispose();
    }
  });

  it('injects the managed Kimi endpoint env into stdio plugin MCP servers only', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test/',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: {
          finance: { command: 'finance-mcp', env: { CUSTOM: '1' } },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });

      const servers = await svc.enabledMcpServers();
      const managedRoot = (await svc.getPluginInfo({ id: 'demo' })).root;
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://api.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.example.test',
            CUSTOM: '1',
            KIMI_CODE_HOME: home,
            KIMI_PLUGIN_ROOT: await realpath(managedRoot),
          }),
        }),
      );
      expect(JSON.stringify(servers['plugin-demo:docs'])).not.toContain('KIMI_CODE_BASE_URL');
    } finally {
      host.dispose();
    }
  });

  it('merges the managed Kimi endpoint env into stdio MCP server entries with provenance', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test/',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: {
          finance: { command: 'finance-mcp', env: { CUSTOM: '1' } },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });
      await svc.setPluginMcpServerEnabled({ id: 'demo', server: 'finance', enabled: false });

      const entries = await svc.mcpServerEntries();
      const managedRoot = (await svc.getPluginInfo({ id: 'demo' })).root;
      const finance = entries.find((entry) => entry.name === 'plugin-demo:finance');
      expect(finance).toEqual(expect.objectContaining({ pluginId: 'demo', serverName: 'finance' }));
      expect(finance?.config).toEqual(
        expect.objectContaining({
          enabled: false,
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://api.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.example.test',
            CUSTOM: '1',
            KIMI_CODE_HOME: home,
            KIMI_PLUGIN_ROOT: managedRoot,
          }),
        }),
      );
      const docs = entries.find((entry) => entry.name === 'plugin-demo:docs');
      expect(docs).toEqual(expect.objectContaining({ pluginId: 'demo', serverName: 'docs' }));
      expect(docs?.config.enabled).toBe(true);
      expect(JSON.stringify(docs?.config)).not.toContain('KIMI_CODE_BASE_URL');
    } finally {
      host.dispose();
    }
  });

  it('waits for provider config before injecting persisted managed endpoints', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const providerConfigs: Record<string, ProviderConfig> = {};
    const readyAccessed = deferred<void>();
    const readyGate = deferred<void>();
    const providers = stubProviderService(providerConfigs, readyGate.promise);
    Object.defineProperty(providers, 'ready', {
      get: () => {
        readyAccessed.resolve(undefined);
        return readyGate.promise;
      },
    });
    const host = makeHost(home, providers);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('ready-demo', {
        mcpServers: { finance: { command: 'finance-mcp' } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'ready-demo', enabled: true });

      const servers = svc.enabledMcpServers();
      await readyAccessed.promise;
      providerConfigs[KIMI_CODE_PROVIDER_NAME] = {
        baseUrl: 'https://ready.example.test/',
        oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.ready.example.test' },
      };
      readyGate.resolve(undefined);

      await expect(servers).resolves.toMatchObject({
        'plugin-ready-demo:finance': {
          env: {
            KIMI_CODE_BASE_URL: 'https://ready.example.test/',
            KIMI_CODE_OAUTH_HOST: 'https://auth.ready.example.test',
          },
        },
      });
    } finally {
      host.dispose();
    }
  });

  it('prefers explicit KIMI_CODE_BASE_URL / KIMI_OAUTH_HOST env over the persisted provider', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService({
        [KIMI_CODE_PROVIDER_NAME]: {
          baseUrl: 'https://api.example.test',
          oauth: { storage: 'file', key: 'kimi', oauthHost: 'https://auth.example.test' },
        },
      }),
      {
        KIMI_CODE_BASE_URL: 'https://env.example.test/',
        KIMI_OAUTH_HOST: 'https://legacy.example.test',
      },
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: { finance: { command: 'finance-mcp' } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });

      const servers = await svc.enabledMcpServers();
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({
            KIMI_CODE_BASE_URL: 'https://env.example.test',
            KIMI_CODE_OAUTH_HOST: 'https://legacy.example.test',
          }),
        }),
      );
    } finally {
      host.dispose();
    }
  });

  it('passes the host identity headers to stdio plugin MCP servers as KIMI_MSH_* env', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home, stubProviderService(), {}, noopTelemetryService, {
      requestHeaders: {
        'User-Agent': 'kimi-code-desktop/1.6.0',
        'X-Msh-Platform': 'kimi_code_desktop',
        'X-Msh-Version': '1.6.0',
        'X-Msh-Device-Name': 'devbox',
        'X-Msh-Device-Model': 'macOS 15.0 arm64',
        'X-Msh-Os-Version': '15.0',
        'X-Msh-Device-Id': 'device-1',
      },
    });
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: {
          finance: { command: 'finance-mcp' },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });

      const servers = await svc.enabledMcpServers();
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({
            KIMI_MSH_PLATFORM: 'kimi_code_desktop',
            KIMI_MSH_VERSION: '1.6.0',
            KIMI_MSH_DEVICE_NAME: 'devbox',
            KIMI_MSH_DEVICE_MODEL: 'macOS 15.0 arm64',
            KIMI_MSH_OS_VERSION: '15.0',
            KIMI_MSH_DEVICE_ID: 'device-1',
          }),
        }),
      );
      expect(JSON.stringify(servers['plugin-demo:finance'])).not.toContain('kimi-code-desktop/1.6.0');
      expect(JSON.stringify(servers['plugin-demo:docs'])).not.toContain('KIMI_MSH_');
    } finally {
      host.dispose();
    }
  });

  it('prefers explicit KIMI_MSH_* env over the host identity headers', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(
      home,
      stubProviderService(),
      { KIMI_MSH_PLATFORM: 'custom_platform' },
      noopTelemetryService,
      { requestHeaders: { 'X-Msh-Platform': 'kimi_code_cli', 'X-Msh-Version': '2.9.0' } },
    );
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: { finance: { command: 'finance-mcp' } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });

      const servers = await svc.enabledMcpServers();
      expect(servers['plugin-demo:finance']).toEqual(
        expect.objectContaining({
          env: expect.objectContaining({ KIMI_MSH_PLATFORM: 'custom_platform', KIMI_MSH_VERSION: '2.9.0' }),
        }),
      );
    } finally {
      host.dispose();
    }
  });

  it('does not inject managed env when neither env nor the kimi provider supplies it', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('demo', {
        mcpServers: { finance: { command: 'finance-mcp', env: { CUSTOM: '1' } } },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'demo', enabled: true });

      const servers = await svc.enabledMcpServers();
      const env = (servers['plugin-demo:finance'] as { env?: Record<string, string> }).env ?? {};
      expect(env['CUSTOM']).toBe('1');
      expect(env).not.toHaveProperty('KIMI_CODE_BASE_URL');
      expect(env).not.toHaveProperty('KIMI_CODE_OAUTH_HOST');
    } finally {
      host.dispose();
    }
  });

  it('clears only recoverable plugin trash and reports how many copies were permanently removed', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const removeRoot = await makePluginDir('trash-demo', { version: '1.0.0' });
      const keepRoot = await makePluginDir('keep-demo', { version: '1.0.0' });
      createdDirs.push(removeRoot, keepRoot);
      await svc.installPlugin({ source: removeRoot });
      await svc.installPlugin({ source: keepRoot });
      const kept = await svc.getPluginInfo({ id: 'keep-demo' });
      const removable = await svc.getPluginInfo({ id: 'trash-demo' });
      await svc.removePlugin({ id: 'trash-demo' });
      const trashRoot = path.join(home, 'plugins', 'trash');
      const staged = await readdir(trashRoot);
      expect(staged).toHaveLength(1);
      expect(staged[0]).toContain('trash-demo-');
      await expect(stat(removable.root)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(svc.clearTrash()).resolves.toBe(1);
      await expect(stat(trashRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await svc.listPlugins()).map((plugin) => plugin.id)).toEqual(['keep-demo']);
      await expect(stat(kept.root)).resolves.toMatchObject({});
      await expect(svc.clearTrash()).resolves.toBe(0);
      expect(cancelAuthorization).not.toHaveBeenCalled();
    } finally {
      host.dispose();
    }
  });

  it('rejects an unknown MCP server name without changing enablement of declared servers', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const pluginRoot = await makePluginDir('mcp-demo', {
        mcpServers: {
          finance: { command: 'finance-mcp' },
          docs: { url: 'https://example.test/mcp' },
        },
      });
      createdDirs.push(pluginRoot);
      await svc.installPlugin({ source: pluginRoot });
      await svc.setPluginEnabled({ id: 'mcp-demo', enabled: true });
      const before = await svc.getPluginInfo({ id: 'mcp-demo' });
      expect(before.enabledMcpServerCount).toBe(2);
      await expect(
        svc.setPluginMcpServerEnabled({ id: 'mcp-demo', server: 'missing', enabled: false }),
      ).rejects.toMatchObject({ code: 'mcp.server_not_found' });
      const after = await svc.getPluginInfo({ id: 'mcp-demo' });
      expect(after.enabled).toBe(true);
      expect(after.enabledMcpServerCount).toBe(2);
      expect(after.mcpServers.every((server) => server.enabled)).toBe(true);
    } finally {
      host.dispose();
    }
  });


  it('inspects a local plugin source without installing files, writing the ledger, or enabling it', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const root = await makePluginDir('inspect-demo', { version: '2.4.1', description: 'Inspection fixture', author: { name: 'Fixture Author' }, license: 'MIT', systemPrompt: 'Review carefully', skillInstructions: 'Be precise', hooks: [{ event: 'PostToolUse', matcher: 'Bash', command: 'node hook.js --token super-secret', timeout: 30 }, { event: 'SessionStart', command: 'node start.js --password=hunter2' }], mcpServers: { finance: { command: 'finance-mcp', args: ['--token', 'mcp-secret', '--mode', 'read-only'] }, remote: { transport: 'http', url: 'https://user:pass@example.test/mcp?token=query-secret&mode=read' } } });
      createdDirs.push(root);
      const result = await svc.inspectPluginSource({ source: root, locale: 'en-US' });
      expect(result).toMatchObject({ id: 'inspect-demo', version: '2.4.1', description: 'Inspection fixture', authorName: 'Fixture Author', license: 'MIT', source: 'local-path', sourceLabel: 'Local directory', alreadyInstalled: false, agentCount: 0, commandCount: 0, hookCount: 2, platforms: [], systemPromptBytes: 16, skillInstructionsBytes: 10 });
      expect(result.digest).toMatch(/^[0-9a-f]{12}$/);
      expect(result.hooks).toEqual([
        { event: 'PostToolUse', matcher: 'Bash', command: 'node hook.js --token [REDACTED]', timeoutSeconds: 30 },
        { event: 'SessionStart', command: 'node start.js --password=[REDACTED]' },
      ]);
      expect(result.mcpServers.map((server) => server.name)).toEqual(['finance', 'remote']);
      expect(result.mcpServers.find((server) => server.name === 'finance')).toMatchObject({ transport: 'stdio', command: 'finance-mcp', args: ['--token', '[REDACTED]', '--mode', 'read-only'] });
      expect(result.mcpServers.find((server) => server.name === 'remote')).toMatchObject({ transport: 'http', url: 'https://example.test/mcp?token=REDACTED&mode=read' });
      expect(JSON.stringify(result)).not.toMatch(/super-secret|hunter2|mcp-secret|query-secret|user:pass/);
      expect(result.diagnostics).toEqual([]);
      expect(writeInstalled).not.toHaveBeenCalled();
      await expect(readFile(path.join(home, 'plugins', 'installed.json'), 'utf8')).resolves.toBe(JSON.stringify({ version: 1, plugins: [] }));
      await expect(stat(path.join(home, 'plugins', 'managed'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(svc.enabledPluginIds()).toEqual([]);
      await svc.installPlugin({ source: root, expectedDigest: result.digest });
      expect(await svc.listPlugins()).toEqual([expect.objectContaining({ id: 'inspect-demo', enabled: false })]);
      await writeFile(path.join(root, 'changed-after-inspection.txt'), 'changed', 'utf8');
      await expect(svc.installPlugin({ source: root, expectedDigest: result.digest })).rejects.toMatchObject({ code: 'plugin.load_failed' });
      expect(await svc.listPlugins()).toEqual([expect.objectContaining({ id: 'inspect-demo', enabled: false })]);
    } finally { host.dispose(); }
  });


  it('inspects a local ZIP, rejects a replaced archive digest, then installs the inspected archive disabled', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const original = await makePluginDir('zip-local-demo', { version: '1.2.3', description: 'Original archive', mcpServers: { finance: { command: 'finance-mcp' } } });
      const replacement = await makePluginDir('zip-local-demo', { version: '1.2.3', description: 'Replaced archive' });
      const archives = await mkdtemp(path.join(tmpdir(), 'local-plugin-zip-'));
      createdDirs.push(original, replacement, archives);
      const archivePath = path.join(archives, 'zip-local-demo.zip');
      const originalBuffer = Buffer.from(await zipDirectory(original));
      const replacementBuffer = Buffer.from(await zipDirectory(replacement));
      await writeFile(archivePath, originalBuffer);
      const inspected = await svc.inspectPluginSource({ source: archivePath });
      expect(inspected).toMatchObject({ id: 'zip-local-demo', version: '1.2.3', source: 'local-zip', sourceLabel: 'Local ZIP archive', alreadyInstalled: false });
      expect(inspected.digest).toBe(createHash('sha256').update(originalBuffer).digest('hex'));
      expect(inspected.mcpServers.map((server) => server.name)).toEqual(['finance']);
      await writeFile(archivePath, replacementBuffer);
      await expect(svc.installPlugin({ source: archivePath, expectedDigest: inspected.digest })).rejects.toThrow('changed since inspection');
      expect(await svc.listPlugins()).toEqual([]);
      await writeFile(archivePath, originalBuffer);
      const installed = await svc.installPlugin({ source: archivePath, expectedDigest: inspected.digest });
      expect(installed).toMatchObject({ id: 'zip-local-demo', source: 'local-zip', enabled: false });
      expect((await svc.getPluginInfo({ id: 'zip-local-demo' })).description).toBe('Original archive');
    } finally { host.dispose(); }
  });


  it('inspects remote archives with sanitized provenance and pins GitHub digests to the installed commit archive', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    const originalFetch = globalThis.fetch;
    try {
      const svc = host.app.accessor.get(IPluginService);
      const root = await makePluginDir('remote-inspect-demo', { version: '3.0.0', systemPrompt: 'Check inputs', skillInstructions: 'Stay local' });
      createdDirs.push(root);
      const buffer = Buffer.from(await zipDirectory(root));
      const refArchive = Buffer.from(zipArchive({
        'kimi.plugin.json': JSON.stringify({
          name: 'remote-inspect-demo',
          version: '3.0.0',
          systemPrompt: 'Check inputs',
          skillInstructions: 'Stay local',
          description: 'Ref archive bytes differ from the commit archive bytes',
        }),
      }));
      const expectedDigest = createHash('sha256').update(buffer).digest('hex');
      const commitSha = 'b'.repeat(40);
      const fetchMock = vi.fn(async (input: unknown, _init?: unknown) => {
        const url = String(input);
        if (url === 'https://github.com/acme/remote-demo/commits/v1.2.3.atom') {
          return new Response(`<feed><entry><id>tag:github.com,2008:Grit::Commit/${commitSha}</id></entry></feed>`, {
            status: 200,
            headers: { 'content-type': 'application/atom+xml' },
          });
        }
        if (url === 'https://codeload.github.com/acme/remote-demo/zip/v1.2.3') {
          return new Response(refArchive, { status: 200 });
        }
        return new Response(buffer, { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);
      const remote = await svc.inspectPluginSource({ source: 'https://user:secret@example.test:8443/plugins/demo.zip?token=topsecret#fragment' });
      expect(remote).toMatchObject({ id: 'remote-inspect-demo', version: '3.0.0', source: 'zip-url', sourceLabel: 'example.test', digest: expectedDigest, systemPromptBytes: 12, skillInstructionsBytes: 10 });
      expect(remote.sourceRef).toBeUndefined();
      const serialized = JSON.stringify(remote);
      expect(serialized).not.toContain('secret');
      expect(serialized).not.toContain('example.test:8443');
      expect(serialized).not.toContain('/plugins/demo.zip');
      expect(fetchMock).toHaveBeenCalledWith('https://user:secret@example.test:8443/plugins/demo.zip?token=topsecret#fragment', expect.anything());

      const github = await svc.inspectPluginSource({ source: 'https://github.com/acme/remote-demo/tree/v1.2.3' });
      expect(github).toMatchObject({ id: 'remote-inspect-demo', source: 'github', sourceLabel: 'acme/remote-demo', sourceRef: 'branch:v1.2.3', digest: expectedDigest });
      const githubInspectCalls = fetchMock.mock.calls.map((call) => String(call[0]));
      expect(githubInspectCalls).toContain('https://github.com/acme/remote-demo/commits/v1.2.3.atom');
      expect(githubInspectCalls).toContain(`https://codeload.github.com/acme/remote-demo/zip/${commitSha}`);
      expect(githubInspectCalls).not.toContain('https://codeload.github.com/acme/remote-demo/zip/v1.2.3');
      expect(writeInstalled).not.toHaveBeenCalled();

      const installed = await svc.installPlugin({
        source: 'https://github.com/acme/remote-demo/tree/v1.2.3',
        expectedDigest: github.digest,
      });
      expect(installed).toMatchObject({
        id: 'remote-inspect-demo',
        version: '3.0.0',
        source: 'github',
        origin: 'custom',
        enabled: false,
      });
    } finally {
      globalThis.fetch = originalFetch;
      host.dispose();
    }
  });

  it('tracks install stages by requestId, reuses duplicate requests, and rejects conflicting reuse', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const root = await makePluginDir('operation-demo', { version: '1.0.0' });
      createdDirs.push(root);
      const started = svc.startPluginInstall({ requestId: 'req-ok', source: root });
      expect(started).toMatchObject({ requestId: 'req-ok', status: 'queued', stage: 'queued' });
      const duplicate = svc.startPluginInstall({ requestId: 'req-ok', source: root });
      expect(duplicate.startedAt).toBe(started.startedAt);
      expect(() => svc.startPluginInstall({ requestId: 'req-ok', source: root + '-other' })).toThrow('already used for a different request');
      await vi.waitFor(() => expect(svc.getPluginInstallOperation('req-ok')?.status).toBe('completed'), { timeout: 5000 });
      const completed = svc.getPluginInstallOperation('req-ok')!;
      expect(completed.result).toMatchObject({ id: 'operation-demo', enabled: false });
      expect(completed.finishedAt).toBeDefined();
      expect(completed.error).toBeUndefined();
      expect(completed.logs.map((entry) => entry.stage)).toEqual(expect.arrayContaining(['queued', 'resolving', 'verifying', 'activating', 'completed']));
      expect(completed.logs.every((entry) => !entry.message.includes(root))).toBe(true);
      expect((await svc.listPlugins()).filter((plugin) => plugin.id === 'operation-demo')).toHaveLength(1);
      expect(svc.startPluginInstall({ requestId: 'req-ok', source: root }).status).toBe('completed');
      expect(svc.cancelPluginInstall('req-ok')).toBe(false);
    } finally { host.dispose(); }
  });

  it('cancels a queued or downloading install before activation and leaves no installed record', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    const originalFetch = globalThis.fetch;
    try {
      const svc = host.app.accessor.get(IPluginService);
      const queued = svc.startPluginInstall({ requestId: 'req-queued', source: 'https://example.test/queued.zip' });
      expect(queued.status).toBe('queued');
      expect(svc.cancelPluginInstall('req-queued')).toBe(true);
      await vi.waitFor(() => expect(svc.getPluginInstallOperation('req-queued')?.status).toBe('cancelled'), { timeout: 5000 });
      expect(svc.getPluginInstallOperation('req-queued')?.error).toContain('cancelled before activation');
      const fetchStarted = deferred<void>();
      const fetchMock = vi.fn((_input: unknown, init?: { signal?: AbortSignal }) => new Promise<Response>((_resolve, reject) => {
        fetchStarted.resolve(undefined);
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      vi.stubGlobal('fetch', fetchMock);
      svc.startPluginInstall({ requestId: 'req-download', source: 'https://example.test/slow.zip' });
      await fetchStarted.promise;
      await vi.waitFor(() => expect(svc.getPluginInstallOperation('req-download')?.stage).toBe('downloading'), { timeout: 5000 });
      expect(svc.getPluginInstallOperation('req-download')?.status).toBe('running');
      expect(svc.cancelPluginInstall('req-download')).toBe(true);
      expect(svc.getPluginInstallOperation('req-download')?.status).toBe('cancelling');
      await vi.waitFor(() => expect(svc.getPluginInstallOperation('req-download')?.status).toBe('cancelled'), { timeout: 5000 });
      expect(svc.getPluginInstallOperation('req-download')?.logs.at(-1)?.message).toContain('cancelled before activation');
      expect(await svc.listPlugins()).toEqual([]);
      expect(writeInstalled).not.toHaveBeenCalled();
    } finally { globalThis.fetch = originalFetch; host.dispose(); }
  });


  it('reports nonzero Agents, Commands, and Hooks counts without executing hook commands', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const root = await makePluginDir('declared-capabilities-demo', { version: '1.0.0', agents: ['./agents'], commands: ['./commands'], hooks: [{ event: 'PreToolUse', matcher: '*', command: 'echo hook-ran > hook-marker.txt' }] });
      createdDirs.push(root);
      await mkdir(path.join(root, 'agents'));
      await writeFile(path.join(root, 'agents', 'AGENTS.md'), '# Agent instructions\n');
      await mkdir(path.join(root, 'commands'));
      await writeFile(path.join(root, 'commands', 'hello.md'), '# Hello\n');
      const inspected = await svc.inspectPluginSource({ source: root });
      expect(inspected).toMatchObject({ id: 'declared-capabilities-demo', agentCount: 1, commandCount: 1, hookCount: 1 });
      expect(inspected.skills).toEqual([]);
      expect(inspected.mcpServers).toEqual([]);
      await expect(stat(path.join(root, 'hook-marker.txt'))).rejects.toThrow();
      expect(writeInstalled).not.toHaveBeenCalled();
    } finally { host.dispose(); }
  });


  it('refuses cancellation after activation starts and still completes the install', async () => {
    const home = await makeHome();
    await writeValidInstalledFile(home);
    const host = makeHost(home);
    try {
      const svc = host.app.accessor.get(IPluginService);
      const root = await makePluginDir('activation-lock-demo', { version: '1.0.0' });
      createdDirs.push(root);
      const manager = (svc as unknown as { manager: { installAndReload: (...args: any[]) => Promise<any> } }).manager;
      const original = manager.installAndReload.bind(manager);
      const reachedActivation = deferred<void>();
      const releaseActivation = deferred<void>();
      let seenStage = '';
      manager.installAndReload = async (source: string, options: any) => {
        options.onProgress?.({ stage: 'activating', message: 'Activating plugin files' });
        seenStage = svc.getPluginInstallOperation('req-activating')?.stage ?? '';
        reachedActivation.resolve(undefined);
        await releaseActivation.promise;
        return original(source, { ...options, onProgress: undefined });
      };
      svc.startPluginInstall({ requestId: 'req-activating', source: root });
      await reachedActivation.promise;
      expect(seenStage).toBe('activating');
      expect(svc.getPluginInstallOperation('req-activating')?.status).toBe('running');
      expect(svc.cancelPluginInstall('req-activating')).toBe(false);
      expect(svc.getPluginInstallOperation('req-activating')?.status).toBe('running');
      expect(svc.getPluginInstallOperation('req-activating')?.stage).toBe('activating');
      releaseActivation.resolve(undefined);
      await vi.waitFor(() => expect(svc.getPluginInstallOperation('req-activating')?.status).toBe('completed'), { timeout: 5000 });
      const operation = svc.getPluginInstallOperation('req-activating');
      expect(operation?.result).toMatchObject({ id: 'activation-lock-demo', enabled: false });
      expect(operation?.logs.some((entry) => entry.message.includes('Cancellation requested'))).toBe(false);
      expect((await svc.listPlugins()).some((plugin) => plugin.id === 'activation-lock-demo' && plugin.enabled === false)).toBe(true);
    } finally { host.dispose(); }
  });

});
