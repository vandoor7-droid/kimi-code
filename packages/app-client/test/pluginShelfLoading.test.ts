import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../src/client/api';
import { resetKimiClientDeps, setKimiClientDeps } from '../src/client/deps';
import { __resetPluginsForTests, PLUGIN_TRASH_ROW_ID, usePlugins } from '../src/composables/usePlugins';
import { createFakeKimiWebApi } from '../src/testing/fakeKimiWebApi';

const listPluginMarketplace = vi.fn();
const listPlugins = vi.fn();
const setPluginMcpServerEnabled = vi.fn();
const clearPluginTrash = vi.fn();
const startPluginInstallOperation = vi.fn();
const getPluginInstallOperation = vi.fn();
const cancelPluginInstallOperation = vi.fn();
const installPlugin = vi.fn();
const previewPlugin = vi.fn();
const { state, refresh, rows, marketplaceRows, installedRows, setMcpServerEnabled, clearTrash, startTrackedInstall, cancelTrackedInstall, installOperation, setMarketplaceSource, installRow, loadPluginCapabilities } = usePlugins();
const initialState = { ...state };

beforeEach(() => {
  setKimiClientDeps({ t: (key) => key });
  listPluginMarketplace.mockReset().mockRejectedValue(new Error('hosted marketplace must not be requested'));
  listPlugins.mockReset().mockResolvedValue([
    { id: 'kimi-word', displayName: 'Word', enabled: true, origin: 'custom' },
    { id: 'third-party-demo', displayName: 'Demo', enabled: false, origin: 'custom', version: '1.2.3' },
  ]);
  setPluginMcpServerEnabled.mockReset().mockResolvedValue({ ok: true });
  clearPluginTrash.mockReset().mockResolvedValue({ removed: 2 });
  startPluginInstallOperation.mockReset();
  getPluginInstallOperation.mockReset();
  cancelPluginInstallOperation.mockReset();
  installPlugin.mockReset();
  previewPlugin.mockReset();
  initClientApi(createFakeKimiWebApi({
    listPluginMarketplace,
    listPlugins,
    setPluginMcpServerEnabled,
    clearPluginTrash,
    startPluginInstallOperation,
    getPluginInstallOperation,
    cancelPluginInstallOperation,
    installPlugin,
    previewPlugin,
  }));
});

afterEach(() => {
  __resetPluginsForTests();
  Object.assign(state, initialState);
  resetClientApi();
  resetKimiClientDeps();
});

it('loads only local third-party rows and never requests the hosted marketplace', async () => {
  await refresh(true);
  expect(listPluginMarketplace).not.toHaveBeenCalled();
  expect(state.catalogError).toBeNull();
  expect(state.entries).toEqual([]);
  expect(installedRows.value.map((row) => row.id)).toEqual(['third-party-demo']);
});

it('keeps the installed snapshot error visible while leaving catalog state empty', async () => {
  listPlugins.mockRejectedValueOnce(new Error('installed read failed'));
  await refresh(true);
  expect(state.error).toBe('installed read failed');
  expect(state.entries).toEqual([]);
  expect(listPluginMarketplace).not.toHaveBeenCalled();
});


it('toggles a plugin MCP server through the daemon and refreshes its summary', async () => {
  listPlugins.mockResolvedValue([
    { id: 'third-party-demo', displayName: 'Demo', enabled: false, origin: 'custom', version: '1.2.3', mcpServerCount: 1, enabledMcpServerCount: 1 },
  ]);
  await expect(setMcpServerEnabled('third-party-demo', 'finance', true)).resolves.toBe(true);
  expect(setPluginMcpServerEnabled).toHaveBeenCalledTimes(1);
  expect(setPluginMcpServerEnabled).toHaveBeenCalledWith('third-party-demo', 'finance', true);
  await vi.waitFor(() => expect(listPlugins).toHaveBeenCalled());
  expect(state.rowErrors['third-party-demo']).toBeUndefined();
  expect(state.installed.find((plugin) => plugin.id === 'third-party-demo')).toMatchObject({ enabled: false, enabledMcpServerCount: 1 });
});

it('surfaces a failed MCP toggle on the owning plugin and returns false', async () => {
  setPluginMcpServerEnabled.mockRejectedValueOnce(new Error('MCP configuration rejected'));
  await expect(setMcpServerEnabled('third-party-demo', 'missing', false)).resolves.toBe(false);
  expect(state.rowErrors['third-party-demo']).toContain('MCP configuration rejected');
});

it('clears recoverable plugin trash and reports the removed count or the visible failure', async () => {
  await expect(clearTrash()).resolves.toBe(2);
  expect(clearPluginTrash).toHaveBeenCalledTimes(1);
  expect(state.rowErrors[PLUGIN_TRASH_ROW_ID]).toBeUndefined();
  clearPluginTrash.mockRejectedValueOnce(new Error('trash is locked'));
  await expect(clearTrash()).resolves.toBeUndefined();
  expect(state.rowErrors[PLUGIN_TRASH_ROW_ID]).toContain('trash is locked');
});


const installedSummary = { id: 'tracked-demo', displayName: 'Tracked demo', enabled: false, state: 'ok' as const, skillCount: 0, mcpServerCount: 0, enabledMcpServerCount: 0, hookCount: 0, commandCount: 0, hasErrors: false, source: 'local-path' as const, origin: 'custom' as const, installedAt: '2026-12-22T00:00:00.000Z' };

it('polls a tracked install to completion and applies the installed summary locally', async () => {
  const base = { requestId: 'op-1', startedAt: '2026-12-22T00:00:00.000Z', logs: [] };
  startPluginInstallOperation.mockResolvedValue({ ...base, status: 'queued', stage: 'queued' });
  getPluginInstallOperation.mockResolvedValueOnce({ ...base, status: 'running', stage: 'downloading' }).mockResolvedValueOnce({ ...base, status: 'completed', stage: 'completed', result: installedSummary });
  listPlugins.mockResolvedValue([installedSummary as never]);
  await expect(startTrackedInstall('/tmp/tracked-demo', 'a'.repeat(64))).resolves.toBe('completed');
  expect(startPluginInstallOperation).toHaveBeenCalledWith(expect.objectContaining({ requestId: expect.any(String), source: '/tmp/tracked-demo', expectedDigest: 'a'.repeat(64) }));
  const requestId = startPluginInstallOperation.mock.calls[0]?.[0]?.requestId as string;
  expect(getPluginInstallOperation).toHaveBeenCalledTimes(2);
  expect(getPluginInstallOperation).toHaveBeenNthCalledWith(1, requestId);
  expect(installOperation.value?.status).toBe('completed');
  expect(state.installed.some((plugin) => plugin.id === 'tracked-demo' && plugin.enabled === false)).toBe(true);
});

it('cancels a running tracked install, polls the cancelled snapshot, and installs nothing', async () => {
  const base = { requestId: 'op-2', startedAt: '2026-12-22T00:00:00.000Z', logs: [] };
  startPluginInstallOperation.mockResolvedValue({ ...base, status: 'running', stage: 'downloading' });
  const cancelled = { ...base, status: 'cancelled', stage: 'cancelled', error: 'Plugin installation cancelled before activation' };
  getPluginInstallOperation.mockResolvedValue(cancelled);
  cancelPluginInstallOperation.mockResolvedValue({ cancelled: true, operation: { ...base, status: 'cancelling', stage: 'downloading' } });
  const pending = startTrackedInstall('/tmp/slow-demo');
  await vi.waitFor(() => expect(installOperation.value?.status).toBe('running'));
  await expect(cancelTrackedInstall()).resolves.toBe(true);
  expect(cancelPluginInstallOperation).toHaveBeenCalledWith('op-2');
  await expect(pending).resolves.toBe('cancelled');
  expect(installOperation.value?.status).toBe('cancelled');
  expect(state.installed.some((plugin) => plugin.id === 'tracked-demo')).toBe(false);
});

it('maps a failed tracked operation to the custom install row error', async () => {
  startPluginInstallOperation.mockResolvedValue({ requestId: 'op-3', startedAt: '2026-12-22T00:00:00.000Z', logs: [], status: 'failed', stage: 'failed', error: 'Archive digest mismatch' });
  await expect(startTrackedInstall('/tmp/bad-demo')).resolves.toBe('failed');
  expect(state.rowErrors['__custom__']).toContain('Archive digest mismatch');
});


it('loads a user index source, previews with that source, and installs from it', async () => {
  const entry = { id: 'indexed-demo', displayName: 'Indexed demo', tier: 'third_party', version: '1.0.0', source: '/archives/indexed-demo.zip', sha256sum: 'b'.repeat(64) };
  listPluginMarketplace.mockResolvedValue([entry]);
  previewPlugin.mockResolvedValue({ skills: [], mcpServers: [] });
  installPlugin.mockResolvedValue({ id: 'indexed-demo', displayName: 'Indexed demo', enabled: false, state: 'ok', version: '1.0.0', origin: 'marketplace', catalogId: 'indexed-demo', source: 'zip-url', skillCount: 0, mcpServerCount: 0, enabledMcpServerCount: 0, hookCount: 0, commandCount: 0, hasErrors: false });

  await setMarketplaceSource('  /tmp/user-index.json  ');

  expect(listPluginMarketplace).toHaveBeenCalledWith('/tmp/user-index.json');
  expect(state.catalogSource).toBe('/tmp/user-index.json');
  expect(marketplaceRows.value).toHaveLength(1);
  const row = rows.value.find((candidate) => candidate.id === 'indexed-demo')!;
  await loadPluginCapabilities(row, 'marketplace');
  expect(previewPlugin).toHaveBeenCalledWith(expect.objectContaining({ marketplaceId: 'indexed-demo', marketplaceSource: '/tmp/user-index.json' }));
  await expect(installRow(row)).resolves.toBe('installed');
  expect(installPlugin).toHaveBeenCalledWith(expect.objectContaining({ marketplaceId: 'indexed-demo', marketplaceSource: '/tmp/user-index.json', expectedVersion: '1.0.0', expectedSha256: 'b'.repeat(64) }));
  await setMarketplaceSource(null);
  expect(state.catalogSource).toBeNull();
  expect(state.entries).toEqual([]);
});
