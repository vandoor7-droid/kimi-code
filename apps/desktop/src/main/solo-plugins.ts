import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';

export const SOLO_BUILTIN_PLUGIN_IDS = new Set([
  'kimi-browser-extension',
  'kimi-cu-win',
  'mobile-app-building',
  'kimi-word',
  'kimi-excel',
  'kimi-pdf',
]);

interface StagedPlugin { readonly id: string; readonly version: string }
interface InstalledPluginRecord {
  id: string; root: string; source: string; origin: string; catalogId?: string;
  enabled: boolean; installedAt: string; updatedAt?: string; originalSource?: string;
}
interface InstalledFile { version: 1; plugins: InstalledPluginRecord[] }

function resourcesRoot(): string | undefined {
  if (app.isPackaged) {
    const resources = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
    return typeof resources === 'string' ? path.join(resources, 'solo-plugins') : undefined;
  }
  const appPath = app.getAppPath?.();
  return typeof appPath === 'string' ? path.join(appPath, 'solo-plugins') : undefined;
}

async function readInstalledFile(filePath: string): Promise<InstalledFile> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as InstalledFile;
    if (parsed?.version === 1 && Array.isArray(parsed.plugins)) return parsed;
  } catch {
    // Missing/corrupt records are rebuilt from the verified bundled plugins.
  }
  return { version: 1, plugins: [] };
}

export async function seedSoloBuiltinPlugins(homeDir: string): Promise<void> {
  const sourceRoot = resourcesRoot();
  if (sourceRoot === undefined) return;
  let staged: { plugins?: StagedPlugin[] };
  try {
    staged = JSON.parse(await readFile(path.join(sourceRoot, 'staged.json'), 'utf8')) as { plugins?: StagedPlugin[] };
  } catch {
    return;
  }
  const plugins = staged.plugins ?? [];
  if (plugins.length === 0) return;

  const pluginsDir = path.join(homeDir, 'plugins');
  const managedDir = path.join(pluginsDir, 'managed');
  const installedPath = path.join(pluginsDir, 'installed.json');
  await mkdir(managedDir, { recursive: true });
  const installed = await readInstalledFile(installedPath);
  const byId = new Map(installed.plugins.map((plugin) => [plugin.id, plugin]));
  const now = new Date().toISOString();

  for (const plugin of plugins) {
    if (!SOLO_BUILTIN_PLUGIN_IDS.has(plugin.id)) continue;
    const source = path.join(sourceRoot, plugin.id);
    const target = path.join(managedDir, plugin.id);
    let needsCopy = true;
    try {
      const current = JSON.parse(await readFile(path.join(target, 'kimi.plugin.json'), 'utf8')) as { name?: string; version?: string };
      needsCopy = current.name !== plugin.id || current.version !== plugin.version;
    } catch {
      needsCopy = true;
    }
    if (needsCopy) {
      const staging = `${target}.solo-staging`;
      await rm(staging, { recursive: true, force: true });
      await cp(source, staging, { recursive: true });
      await rm(target, { recursive: true, force: true });
      await rename(staging, target);
    }
    const existing = byId.get(plugin.id);
    byId.set(plugin.id, {
      id: plugin.id,
      root: target,
      source: 'local-path',
      origin: 'custom',
      catalogId: plugin.id,
      enabled: true,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
      originalSource: `builtin:${plugin.id}@${plugin.version}`,
    });
  }

  // Official plugins excluded from this build are removed from Solo's private install records.
  for (const excluded of ['kimi-cu', 'kimi-datasource', 'kimix-website-publish', 'code-image-generation']) byId.delete(excluded);
  const file: InstalledFile = { version: 1, plugins: [...byId.values()] };
  const tmp = `${installedPath}.solo-tmp`;
  await writeFile(tmp, JSON.stringify(file, null, 2), 'utf8');
  await rename(tmp, installedPath);
}
