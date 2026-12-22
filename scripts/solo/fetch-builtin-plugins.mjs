import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktopRoot = path.join(repoRoot, 'apps', 'desktop');
const lock = JSON.parse(readFileSync(path.join(repoRoot, 'solo', 'plugins.lock.json'), 'utf8'));
const cacheRoot = path.join(desktopRoot, '.solo-plugin-cache');
const outputRoot = path.join(desktopRoot, 'solo-plugins');
mkdirSync(cacheRoot, { recursive: true });

function findManifestRoot(dir, depth = 0) {
  if (depth > 4) return undefined;
  if (existsSync(path.join(dir, 'kimi.plugin.json'))) return dir;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === '__MACOSX') continue;
    const found = findManifestRoot(path.join(dir, entry.name), depth + 1);
    if (found) return found;
  }
  return undefined;
}

const records = [];
for (const plugin of lock.plugins) {
  const zipPath = path.join(cacheRoot, `${plugin.id}-${plugin.version}.zip`);
  const target = path.join(outputRoot, plugin.id);
  if (!existsSync(zipPath)) {
    const response = await fetch(plugin.source);
    if (!response.ok) throw new Error(`Download failed for ${plugin.id}: HTTP ${response.status}`);
    writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
  }
  const bytes = readFileSync(zipPath);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== plugin.sha256) throw new Error(`SHA-256 mismatch for ${plugin.id}: ${digest} != ${plugin.sha256}`);
  if (existsSync(path.join(target, 'kimi.plugin.json'))) {
    console.log(`plugin ${plugin.id}@${plugin.version} already staged`);
    records.push({ id: plugin.id, version: plugin.version });
    continue;
  }
  const extractDir = path.join(cacheRoot, `extract-${plugin.id}`);
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-xf', zipPath, '-C', extractDir], { stdio: 'inherit' });
  const manifestRoot = findManifestRoot(extractDir);
  if (!manifestRoot) throw new Error(`No kimi.plugin.json in ${plugin.id}`);
  rmSync(target, { recursive: true, force: true });
  cpSync(manifestRoot, target, { recursive: true });
  rmSync(extractDir, { recursive: true, force: true });
  console.log(`staged ${plugin.id}@${plugin.version}`);
  records.push({ id: plugin.id, version: plugin.version });
}
writeFileSync(path.join(outputRoot, 'staged.json'), JSON.stringify({ version: 1, plugins: records }, null, 2) + '\n');
