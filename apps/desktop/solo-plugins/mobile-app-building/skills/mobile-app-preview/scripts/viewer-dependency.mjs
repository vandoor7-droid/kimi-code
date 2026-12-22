/** Provision the pinned iOS viewer once; never install SDKs or mutate a device. */
import { execFile } from 'node:child_process'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

import { npmCommand } from './npm-command.mjs'

const execute = promisify(execFile)

async function esmEntry(packageRoot, manifest) {
  const exported = manifest.exports?.['./middleware']
  const target = typeof exported === 'string' ? exported : exported?.import
  if (typeof target !== 'string' || !target.startsWith('./')) throw new Error('Viewer ESM export unavailable')
  const entry = await realpath(resolve(packageRoot, target))
  if (!entry.startsWith((await realpath(packageRoot)) + sep)) throw new Error('Viewer entry escapes package')
  return entry
}

export async function ensureIosViewer(root, { timeout = 20_000, install = execute } = {}) {
  root = await realpath(resolve(root))
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const version = manifest.dependencies?.['serve-sim']
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('iOS viewer dependency must be pinned')
  const packageRoot = join(root, 'node_modules', 'serve-sim')
  async function ready() {
    try {
      const installed = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
      const native = await stat(join(packageRoot, 'dist/native/serve-sim-native.node'))
      const entry = await esmEntry(packageRoot, installed)
      return installed.version === version && native.isFile() &&
        entry.startsWith(packageRoot + sep) && (await stat(entry)).isFile()
    } catch { return false }
  }
  // A valid pinned cache needs no installer and must not wait on an obsolete
  // setup lock. This does not remove the lock or mutate another installation.
  if (await ready()) return
  // The plugin has one dependency directory shared by all task devices. Do not
  // let concurrent npm ci calls replace one another's incomplete installation.
  const lock = join(root, '.ios-viewer-setup.lock')
  const deadline = Date.now() + timeout
  let acquired = false
  try {
    while (!acquired) {
      try { await mkdir(lock, { mode: 0o700 }); acquired = true }
      catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (Date.now() >= deadline) throw new Error('Viewer setup is busy; retry after the other task finishes')
        await delay(Math.min(200, Math.max(1, deadline - Date.now())))
      }
    }
    if (await ready()) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Viewer setup timed out')
    const command = npmCommand(['ci', '--prefix', root, '--ignore-scripts', '--no-audit', '--no-fund'])
    await install(command.file, command.args, {
      timeout: Math.min(120_000, remaining), maxBuffer: 256 * 1024,
      windowsHide: true,
    })
    if (!await ready()) throw new Error('Pinned iOS viewer is still unavailable after npm ci')
  } catch (error) {
    throw new Error(`PREVIEW_SETUP_REQUIRED Pinned viewer setup failed (${error.code || error.message}); preserve the verified app and use the native viewer. Do not start another installer while setup is busy.`)
  } finally {
    // Never remove another task's lock or guess that a stale lock is safe to steal.
    if (acquired) await rm(lock, { recursive: true, force: true })
  }
}

/** Keep lazy native addons/assets outside the replaceable managed plugin dir.
 * An installed plugin can be upgraded while its delivered preview stays alive.
 * A lockfile/content-addressed dependency directory survives that replacement.
 */
export async function provisionIosViewer(root, { cacheRoot = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'mobile-app-building', 'ios-viewer'), ...options } = {}) {
  const files = await Promise.all(['package.json', 'package-lock.json'].map(async name =>
    [name, await readFile(join(root, name), 'utf8')]))
  const digest = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 24)
  const cached = join(cacheRoot, `${process.platform}-${process.arch}-${digest}`)
  await mkdir(cached, { recursive: true, mode: 0o700 })
  for (const [name, content] of files) {
    const target = join(cached, name)
    try {
      if (await readFile(target, 'utf8') !== content) throw new Error('Viewer cache manifest changed; preserve the running preview and inspect this cache')
    }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      // Publish complete manifests atomically: a second task must never read a
      // newly created but still empty file while the first task writes it.
      const temporary = `${target}.${randomUUID()}.tmp`
      try { await writeFile(temporary, content, { flag: 'wx', mode: 0o600 }); await rename(temporary, target) }
      finally { await rm(temporary, { force: true }) }
    }
  }
  await ensureIosViewer(cached, options)
  const packageRoot = join(cached, 'node_modules', 'serve-sim')
  return esmEntry(packageRoot, JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')))
}
