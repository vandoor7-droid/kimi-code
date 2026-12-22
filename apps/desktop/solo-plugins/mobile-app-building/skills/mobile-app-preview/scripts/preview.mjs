#!/usr/bin/env node
/** Local, task-scoped browser preview. Startup never boots or installs an app;
 * the explicit Open app control can foreground the verified iOS app. */
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, realpathSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertAndroidDevice, findAdb, startAndroid } from './scrcpy.mjs'
import { provisionIosViewer } from './viewer-dependency.mjs'
import { startupLease, waitForExit, nativeOperation } from './lifecycle.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = dirname(dirname(SELF))
const STATES = process.env.KIMI_MOBILE_PREVIEW_STATE_DIR ||
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'kimi-mobile-preview')
const MAX_INPUT = 8192
const MAX_VIDEO_BUFFER = 4 * 1024 * 1024

function fail(message) { throw new Error(message) }
export function nativePython(env = process.env) {
  const python = env.MOBILE_APP_PYTHON
  if (!python || !isAbsolute(python)) {
    fail('Native fallback requires MOBILE_APP_PYTHON with the launcher Python absolute path; start through node_runtime.py')
  }
  return python
}
export function startupFailureMessage(error) {
  if (error.code === 'ERR_MODULE_NOT_FOUND' &&
      error.message.startsWith("Cannot find package 'serve-sim'")) {
    const quotedRoot = `'${ROOT.replaceAll("'", "'\\''")}'`
    const recoveryScript = join(ROOT, '..', 'ios-app-building', 'scripts', 'preview-running.py')
    return `PREVIEW_SETUP_REQUIRED Install the pinned viewer dependency once: npm ci --prefix ${quotedRoot} --ignore-scripts. Then retry preview for the already verified app through ${recoveryScript} (--help lists the required app, device and owner arguments); no rebuild is needed. If setup fails, preserve the artifact and use the native viewer.`
  }
  return error.message
}
function parseArgs(argv) {
  const command = argv.shift()
  const options = {}
  while (argv.length) {
    const option = argv.shift()
    if (!option?.startsWith('--') || !argv.length) fail(`Invalid option ${option}`)
    options[option.slice(2)] = argv.shift()
  }
  return { command, options }
}
function sessionId(platform, device) {
  return createHash('sha256').update(`${platform}\0${device}`).digest('hex').slice(0, 24)
}
function statePath(platform, device) { return join(STATES, `${sessionId(platform, device)}.json`) }
async function ensurePrivateStates() {
  let existing
  try { existing = await lstat(STATES) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (existing?.isSymbolicLink()) fail(`Preview state directory must not be a symlink: ${STATES}`)
  if (existing && !existing.isDirectory()) fail(`Preview state path is not a directory: ${STATES}`)
  if (!existing) await mkdir(STATES, { recursive: true, mode: 0o700 })
  const current = await lstat(STATES)
  if (current.isSymbolicLink() || !current.isDirectory()) fail(`Preview state directory must not be a symlink: ${STATES}`)
  if (typeof process.getuid === 'function' && current.uid !== process.getuid()) {
    fail(`Preview state directory is owned by another user: ${STATES}`)
  }
  await chmod(STATES, 0o700)
}
function previewIdentity(options) {
  if (typeof options.owner !== 'string' || !isAbsolute(options.owner) || options.owner.length > 4096) {
    fail('start/check requires --owner with a stable absolute project or build path')
  }
  return {
    ownerHash: createHash('sha256').update(canonicalOwnerPath(options.owner)).digest('hex'),
    developerDir: options.platform === 'ios' ? (process.env.DEVELOPER_DIR || '') : '',
  }
}
// Match Python Path.resolve(strict=False), including an existing symlinked
// ancestor when the project itself has not been created yet.
export function canonicalOwnerPath(owner) {
  let current = resolve(owner)
  const missing = []
  for (;;) {
    try { return join(realpathSync(current), ...missing.reverse()) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      const parent = dirname(current)
      if (parent === current) throw error
      missing.push(basename(current))
      current = parent
    }
  }
}
export function matchesPreview(existing, artifact, bundleId, ownerHash, developerDir) {
  return existing.artifact?.sha256 === artifact?.sha256 &&
    existing.bundleId === bundleId && existing.ownerHash === ownerHash &&
    existing.developerDir === developerDir
}
function validate(options) {
  if (!['ios', 'android'].includes(options.platform)) fail('--platform must be ios or android')
  if (!options.device || options.device.startsWith('-') || !/^[A-Za-z0-9_.:-]{1,128}$/.test(options.device)) {
    fail('--device must be an explicit simulator UDID or Android serial')
  }
  if (options.platform === 'ios' && !/^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/.test(options.device)) {
    fail('iOS requires an exact simulator UDID')
  }
  if (options.port && (!/^\d+$/.test(options.port) || Number(options.port) < 1 || Number(options.port) > 65535)) {
    fail('--port must be 1..65535')
  }
  if (options['bundle-id'] && (options.platform !== 'ios' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(options['bundle-id']) || options['bundle-id'].includes('..'))) {
    fail('--bundle-id must be an iOS bundle identifier')
  }
}
function exec(command, args, env = process.env, timeout = 10_000) {
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { env, timeout, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error((stderr || error.message).trim())) : resolvePromise(stdout),
    )
  })
}
async function assertIosDevice(device, env) {
  if (process.platform !== 'darwin') fail('Local iOS Simulator preview requires macOS and Xcode')
  const output = JSON.parse(await exec('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], env))
  if (!Object.entries(output.devices ?? {}).some(([runtime, items]) =>
    /iOS/i.test(runtime) && items.some((item) => item.udid === device && item.state === 'Booted'))) {
    fail(`iOS Simulator ${device} is not booted`)
  }
}
export async function iosHelperAvailable(path, expected) {
  if (!path) return false
  try {
    const state = JSON.parse(await readFile(path, 'utf8'))
    return state.pid === expected.pid && state.device === expected.device &&
      state.port === expected.port
  } catch { return false }
}
export async function scopedIosGrid({ helperOrigin, internalPath, device, publicOrigin, publicRoot }) {
  // The upstream grid resolves device chrome for every returned simulator.
  // Resolve chrome one device at a time under a shared deadline. Upstream's
  // device query prioritizes but does not filter: other streaming devices can
  // precede ours, so limit=1 alone would lose a valid target in shared sessions.
  const url = new URL(`${internalPath}/grid/api`, helperOrigin)
  url.searchParams.set('device', device)
  url.searchParams.set('limit', '1')
  const signal = AbortSignal.timeout(4000)
  let grid
  for (let offset = 0; ; offset++) {
    url.searchParams.set('offset', String(offset))
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(`grid: HTTP ${response.status}`)
    grid = await response.json()
    if (grid.devices.some((item) => item.device === device) ||
        !grid.devices.length || offset + 1 >= grid.total) break
  }
  const devices = grid.devices.filter((item) => item.device === device).map((item) => ({
    ...item,
    helper: item.helper ? {
      ...item.helper,
      url: `${publicOrigin}${publicRoot}/ios/helper/${device}`,
      streamUrl: `${publicOrigin}${publicRoot}/ios/helper/${device}/stream.mjpeg`,
      wsUrl: `${publicOrigin.replace(/^http/, 'ws')}${publicRoot}/ios/helper/${device}/ws`,
      port: new URL(publicOrigin).port ? Number(new URL(publicOrigin).port) : 80,
    } : null,
  }))
  return { ...grid, devices, total: devices.length, offset: 0, limit: devices.length }
}
async function artifactInfo(platform, path) {
  if (!path) return null
  const actual = await realpath(path)
  const info = await stat(actual)
  if (!info.isFile() || (platform === 'ios' ? !actual.endsWith('.zip') : !actual.endsWith('.apk'))) {
    fail(`Expected a ${platform === 'ios' ? 'simulator ZIP' : 'APK'} file for --artifact`)
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(actual)) hash.update(chunk)
  return { path: actual, name: basename(actual), size: info.size, sha256: hash.digest('hex') }
}
async function snapshotArtifact(platform, device, artifact) {
  if (!artifact) return null
  const path = join(STATES, `${sessionId(platform, device)}-${randomBytes(8).toString('hex')}.artifact`)
  try {
    await copyFile(artifact.path, path)
    await chmod(path, 0o600)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    if (hash.digest('hex') !== artifact.sha256) fail('Artifact changed during snapshot')
    return { ...artifact, path: await realpath(path), sourcePath: artifact.path }
  } catch (error) { await rm(path, { force: true }); throw error }
}
async function readState(platform, device, strict = false) {
  try {
    const state = JSON.parse(await readFile(statePath(platform, device), 'utf8'))
    if (strict && (!state || typeof state !== 'object' || Array.isArray(state))) {
      fail('Invalid preview ownership state')
    }
    return state
  }
  catch (error) {
    if (strict && error.code !== 'ENOENT') fail('Cannot read preview ownership; retry before starting a preview')
    return null
  }
}
async function health(state) {
  try {
    const response = await fetch(`http://127.0.0.1:${state.port}/p/${state.token}/health`, {
      signal: AbortSignal.timeout(1500),
    })
    const data = await response.json()
    return response.ok && data.pid === state.pid && data.platform === state.platform &&
      data.device === state.device ? data : null
  } catch { return null }
}
async function assertAndroidReservation(platform, device, ownerHash) {
  if (platform !== 'android') return
  let record
  try { record = JSON.parse(await readFile(`${statePath(platform, device)}.owner`, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return
    fail('Cannot read persistent Android device ownership')
  }
  if (!record || record.device !== device || !/^[a-f0-9]{64}$/.test(record.ownerHash) ||
      typeof record.adb !== 'string' || !isAbsolute(record.adb)) {
    fail('Invalid persistent Android device ownership')
  }
  let stale = false
  try {
    const listing = await exec(record.adb, ['devices'])
    if (listing.includes('List of devices attached')) {
      const attached = new Map(listing.split('\n').slice(1).map((line) => line.trim().split(/\s+/))
        .filter((fields) => fields.length >= 2))
      stale = !attached.has(device)
      if (attached.get(device) === 'device') {
        const boot = (await exec(record.adb, ['-s', device, 'shell', 'cat', '/proc/sys/kernel/random/boot_id'])).trim()
        stale = Boolean(/^[0-9a-fA-F-]{36}$/.test(boot) && record.bootId && boot !== record.bootId)
      }
    }
  } catch { /* Failed/unauthorized queries retain the reservation. */ }
  if (!stale && record.ownerHash !== ownerHash) {
    fail('Another project owns this Android device; choose an unused device/AVD or release its reservation from the owning project')
  }
}
async function activePreview(platform, device, ownerHash) {
  const existing = await readState(platform, device, true)
  if (!existing) return { existing: null, live: null }
  if (!Number.isSafeInteger(existing.pid) || existing.pid <= 0 ||
      !Number.isSafeInteger(existing.port) || existing.port < 1 || existing.port > 65535 ||
      typeof existing.token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(existing.token) ||
      existing.platform !== platform || existing.device !== device) {
    fail('Invalid preview ownership state; retry before starting a preview')
  }
  if (existing.cleanupIncomplete) {
    fail('PREVIEW_CLEANUP_INCOMPLETE Previous native helper cleanup did not complete; inspect the retained session before replacing it')
  }
  const live = await health(existing)
  if (!live) {
    let alive = true
    try { process.kill(existing.pid, 0) }
    catch (error) { if (error.code === 'ESRCH') alive = false }
    if (alive) {
      if (existing.ownerHash !== ownerHash) {
        fail('Another preview owns this device; its health is unavailable but its process is still running. Stop it explicitly before starting a preview')
      }
      fail('Preview health is unavailable but its process is still running; retry or stop it explicitly before starting a preview')
    }
  }
  return { existing, live }
}
async function stopExisting(state) {
  await fetch(`http://127.0.0.1:${state.port}/p/${state.token}/stop`,
    { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {})
  for (let i = 0; i < 50 && (await health(state) || processAlive(state.pid)); i++) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
  }
  if (await health(state) || processAlive(state.pid)) {
    fail('Previous preview process did not stop; retry before starting a new one')
  }
  const retained = await readState(state.platform, state.device)
  if (retained?.pid === state.pid && retained?.token === state.token && retained.cleanupIncomplete) {
    fail('PREVIEW_CLEANUP_INCOMPLETE Native helper cleanup did not complete; session receipt and artifact retained for inspection')
  }
}
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true }
  catch (error) { return error.code !== 'ESRCH' }
}
function canReplaceOwnedAndroidPreview(existing, platform, ownerHash) {
  return platform === 'android' && existing.ownerHash === ownerHash
}
async function check(options) {
  validate(options)
  await ensurePrivateStates()
  const { ownerHash, developerDir } = previewIdentity(options)
  await assertAndroidReservation(options.platform, options.device, ownerHash)
  const artifact = await artifactInfo(options.platform, options.artifact)
  const { existing, live } = await activePreview(options.platform, options.device, ownerHash)
  const changed = live && (options['new-artifact'] === 'true' ||
    !matchesPreview(existing, artifact, options['bundle-id'] || null, ownerHash, developerDir))
  if (changed && !canReplaceOwnedAndroidPreview(existing, options.platform, ownerHash)) {
    fail('Another preview owns this device with a different project, app, artifact, or Xcode; stop it explicitly before installing')
  }
  console.log(JSON.stringify({ mobilePreview: { status: changed ? 'replaceable' : live ? (live.ready ? 'reusable' : 'device-offline') : 'available',
    platform: options.platform, device: options.device } }))
}
async function acquireDeviceLease(platform, device, ownerHash, delegated = process.env.KIMI_MOBILE_DEVICE_LEASE) {
  const path = `${statePath(platform, device)}.lock`
  const record = { pid: process.pid, ownerHash, token: randomBytes(24).toString('hex') }
  if (delegated) {
    const current = JSON.parse(await readFile(path, 'utf8'))
    if (current.token !== delegated || current.ownerHash !== ownerHash) {
      fail('Device lease does not belong to this project')
    }
    try { process.kill(current.pid, 0) }
    catch (error) { if (error.code !== 'EPERM') fail('Device lease owner is no longer running') }
    return { release: async () => {}, token: delegated }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      return { token: record.token, release: async () => {
        const current = JSON.parse(await readFile(path, 'utf8'))
        if (current.token === record.token) await rm(path, { force: true })
      } }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const reclaim = `${path}.reclaim`
      try {
        await writeFile(reclaim, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
      } catch (claimError) {
        if (claimError.code === 'EEXIST') fail('Device lease recovery is in progress; retry after it completes')
        throw claimError
      }
      try {
        let current
        try {
          const raw = await readFile(path, 'utf8')
          current = JSON.parse(raw)
          if (typeof current === 'number') current = { pid: current }
        } catch (readError) {
          if (readError.code === 'ENOENT') continue
          fail('Device lease is being written or is invalid; retry after the active operation finishes')
        }
        if (!Number.isSafeInteger(current.pid) || current.pid <= 0) fail('Invalid device lease; inspect it before retrying')
        try {
          process.kill(current.pid, 0)
          fail('A device operation is already in progress; retry after it completes')
        } catch (pidError) {
          if (pidError.code !== 'ESRCH') throw pidError
        }
        // Re-read only after acquiring the recovery gate. Two reclaimers must
        // never remove a replacement lease based on an earlier dead PID.
        await rm(path, { force: true })
      } finally {
        await rm(reclaim, { force: true })
      }
    }
  }
  fail('A device operation is already in progress; retry after it completes')
}
async function start(options) {
  validate(options)
  const configuredBudget = Number(process.env.MOBILE_APP_PREVIEW_START_TIMEOUT_MS || 60_000)
  if (!Number.isFinite(configuredBudget) || configuredBudget <= 0) fail('Invalid preview startup budget')
  const startupDeadline = Date.now() + Math.min(60_000, configuredBudget)
  const remainingStartup = (cap) => {
    const remaining = startupDeadline - Date.now()
    if (remaining <= 0) fail('Browser preview startup budget exhausted; use native fallback')
    return Math.min(cap, remaining)
  }
  const { platform, device } = options
  const { ownerHash, developerDir } = previewIdentity(options)
  // The device remains the exclusive resource, while owner prevents two
  // projects with the same bundle ID from silently sharing a preview URL.
  const sourceArtifact = await artifactInfo(platform, options.artifact)
  await ensurePrivateStates()
  const releaseLease = await acquireDeviceLease(platform, device, ownerHash)
  let artifact, retainArtifact = false, child
  let iosViewerEntry
  try {
  await assertAndroidReservation(platform, device, ownerHash)
  const { existing, live: existingHealth } = await activePreview(platform, device, ownerHash)
  if (existingHealth?.restarting) fail('Preview is restarting this simulator; retry after it finishes')
  if (existingHealth && !existingHealth.ready &&
      matchesPreview(existing, sourceArtifact, options['bundle-id'] || null, ownerHash, developerDir)) {
    if (platform === 'ios' && options.recover === 'true') {
      const response = await fetch(`http://127.0.0.1:${existing.port}/p/${existing.token}/restart`, {
        method: 'POST', headers: { Origin: `http://127.0.0.1:${existing.port}`,
          'X-Kimi-Device-Lease': releaseLease.token },
        signal: AbortSignal.timeout(360_000),
      })
      if (!response.ok || !(await health(existing))?.ready) {
        fail(`Simulator recovery failed; the original preview URL is still available: ${response.ok ? 'device remained offline' : await response.text()}`)
      }
      console.log(JSON.stringify({ mobilePreview: { status: 'ready', platform, device,
        url: `http://127.0.0.1:${existing.port}/p/${existing.token}/`, artifact: existing.artifact?.sourcePath ?? null } }))
      return
    }
    if (platform === 'ios') fail('Existing browser preview is unavailable; use native fallback. Simulator restart requires explicit recovery')
    // Android cannot reuse a dead scrcpy stream; recreate only our own session.
    await stopExisting(existing)
  } else if (existingHealth) {
    if (!matchesPreview(existing, sourceArtifact, options['bundle-id'] || null, ownerHash, developerDir)) {
      if (!canReplaceOwnedAndroidPreview(existing, platform, ownerHash)) {
        fail('Another preview owns this device with a different project, app, artifact, or Xcode; stop it explicitly first')
      }
      await stopExisting(existing)
    } else {
      console.log(JSON.stringify({ mobilePreview: { status: 'already-running', platform, device,
        url: `http://127.0.0.1:${existing.port}/p/${existing.token}/`, artifact: existing.artifact?.sourcePath ?? null } }))
      return
    }
  }
  if (platform === 'ios') {
    await assertIosDevice(device, process.env)
    iosViewerEntry = await provisionIosViewer(ROOT, { timeout: remainingStartup(20_000) })
  }
  else await assertAndroidDevice(options.adb || findAdb(), device)
  artifact = await snapshotArtifact(platform, device, sourceArtifact)
  const token = randomBytes(24).toString('base64url')
  const data = { platform, device, title: options.title || device, artifact,
    bundleId: options['bundle-id'] || null,
    ownerHash, owner: canonicalOwnerPath(options.owner),
    token, requestedPort: Number(options.port || 0), adb: options.adb || findAdb(),
    developerDir, iosViewerEntry }
  const log = join(STATES, `${sessionId(platform, device)}.log`)
  const { openSync, closeSync } = await import('node:fs')
  const fd = openSync(log, 'a', 0o600)
  const childEnv = { ...process.env, ...(data.developerDir ? { DEVELOPER_DIR: data.developerDir } : {}) }
  // The long-lived viewer must not inherit a short-lived installer's lease.
  delete childEnv.KIMI_MOBILE_DEVICE_LEASE
  // Windows libuv puts non-detached children in a job killed on parent exit.
  // Disconnect IPC after readiness, then unref only the launcher's child handle.
  child = spawn(process.execPath, [SELF, 'serve'], {
    detached: true, windowsHide: true, stdio: ['ignore', fd, fd, 'ipc'],
    env: childEnv,
  })
  closeSync(fd)
  let result
  try {
    result = await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error(`Preview startup timed out; see ${log}`)) }, remainingStartup(45_000))
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited (${code}); see ${log}`)) })
      child.once('message', (message) => {
        clearTimeout(timer)
        if (!message.ok) return reject(new Error(`${message.error}; see ${log}`))
        child.send({ type: 'handoff' }, error => error ? reject(error) : resolvePromise(message))
      })
      child.send(data)
    })
  } catch (error) {
    if (child.connected) child.disconnect()
    if (child.exitCode === null) child.kill()
    try { await waitForExit(child) } catch (cleanupError) { retainArtifact = true; throw cleanupError }
    throw error
  }
  if (child.connected) child.disconnect()
  child.unref()
  console.log(JSON.stringify({ mobilePreview: { status: 'ready', platform, device,
    url: result.url, artifact: artifact?.sourcePath ?? null, pid: child.pid } }))
  } catch (error) {
    if (artifact && !retainArtifact && child?.exitCode !== 2) await rm(artifact.path, { force: true }).catch(() => {})
    throw error
  } finally { await releaseLease.release() }
}

function writeFrame(socket, opcode, payload) {
  if (socket.destroyed) return
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  let header
  if (body.length < 126) header = Buffer.from([0x80 | opcode, body.length])
  else if (body.length <= 65535) {
    header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(body.length, 2)
  } else {
    header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127
    header.writeBigUInt64BE(BigInt(body.length), 2)
  }
  socket.write(Buffer.concat([header, body]))
}

// A browser can reconnect while simctl is shutting down. Keep those requests
// away from serve-sim's lazy NativeHid/NativeCapture session registry until the
// selected device has finished booting; existing input sockets must also close.
export class IosSessionGate {
  paused = false
  sockets = new Set()
  pause() {
    this.paused = true
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
  }
  resume() { this.paused = false }
  allowHttp(res) {
    if (!this.paused) return true
    res.writeHead(503, { 'Retry-After': '1' }).end('Simulator is restarting')
    return false
  }
  allowSocket(socket) {
    if (this.paused) { socket.destroy(); return false }
    this.sockets.add(socket)
    socket.once('close', () => this.sockets.delete(socket))
    return true
  }
}
function acceptWebSocket(req, socket, head, onMessage, onClose) {
  const key = req.headers['sec-websocket-key']
  if (typeof key !== 'string' || Buffer.from(key, 'base64').length !== 16 ||
      req.headers['sec-websocket-version'] !== '13' ||
      !/websocket/i.test(req.headers.upgrade || '') ||
      !/upgrade/i.test(req.headers.connection || '')) return socket.destroy()
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  let buffer = Buffer.from(head)
  const receive = (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    if (buffer.length > MAX_INPUT + 1024) return socket.destroy()
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 15
      const masked = Boolean(buffer[1] & 128)
      let length = buffer[1] & 127, offset = 2
      if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4 }
      else if (length === 127) return socket.destroy()
      if (!masked || length > MAX_INPUT || !(buffer[0] & 0x80)) return socket.destroy()
      if (buffer.length < offset + 4 + length) return
      const mask = buffer.subarray(offset, offset + 4)
      const data = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length))
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4]
      buffer = buffer.subarray(offset + 4 + length)
      if (opcode === 8) { socket.end(); return }
      if (opcode === 9) writeFrame(socket, 10, data)
      else if (opcode === 1) onMessage(data.toString('utf8'))
      else return socket.destroy()
    }
  }
  socket.on('data', receive)
  socket.on('close', onClose)
  socket.on('error', () => socket.destroy())
  if (head.length) receive(Buffer.alloc(0))
}

function iosControlSocket(req, socket, head, device, token, origin) {
  let authorized = false
  const subscriptions = new Map()
  const screenshots = new Set()
  const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`
  const reply = (value) => writeFrame(socket, 1, JSON.stringify(value))
  acceptWebSocket(req, socket, head, (text) => {
    let message
    try { message = JSON.parse(text) } catch { return socket.destroy() }
    if (!authorized) {
      if (message?.token !== token) return socket.destroy()
      authorized = true
      return reply({ ready: true })
    }
    if (Number.isSafeInteger(message?.unsub)) {
      subscriptions.get(message.unsub)?.abort()
      subscriptions.delete(message.unsub)
      return
    }
    if (Number.isSafeInteger(message?.sub) && message.sub >= 0 && typeof message.path === 'string') {
      if (subscriptions.size >= 8 && !subscriptions.has(message.sub)) return reply({ sub: message.sub, end: true })
      subscriptions.get(message.sub)?.abort()
      let url
      try { url = new URL(message.path, origin) } catch { return reply({ sub: message.sub, end: true }) }
      const allowed = new Set(['api/events', 'appstate', 'ax', 'api/event-log/events'])
      if (url.origin !== origin || !allowed.has(url.pathname.replace(`/p/${token}/ios/`, '')) ||
          !url.pathname.startsWith(`/p/${token}/ios/`) ||
          (url.searchParams.has('device') && url.searchParams.get('device') !== device)) {
        return reply({ sub: message.sub, end: true })
      }
      const controller = new AbortController()
      subscriptions.set(message.sub, controller)
      fetch(url, { signal: controller.signal }).then(async (response) => {
        if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`)
        const decoder = new TextDecoder()
        for await (const chunk of response.body) {
          if (socket.destroyed || controller.signal.aborted) break
          const data = decoder.decode(chunk, { stream: true })
          if (data) reply({ sub: message.sub, data })
        }
      }).catch(() => {}).finally(() => {
        if (subscriptions.get(message.sub) === controller) subscriptions.delete(message.sub)
        if (!socket.destroyed && !controller.signal.aborted) reply({ sub: message.sub, end: true })
      })
      return
    }
    if (typeof message?.id !== 'number' || !Number.isSafeInteger(message.id)) {
      return
    }
    const command = message.command
    let executable, args, outputPath
    if (command === `xcrun simctl launch ${device} com.apple.springboard`) {
      executable = 'xcrun'; args = ['simctl', 'launch', device, 'com.apple.springboard']
    } else {
      const rotate = typeof command === 'string' &&
        /^serve-sim rotate (portrait|landscape-left|portrait-upside-down|landscape-right) -d ([A-Fa-f0-9-]+)$/.exec(command)
      if (rotate && rotate[2] === device) {
        executable = join(ROOT, 'node_modules', '.bin', 'serve-sim')
        args = ['rotate', rotate[1], '-d', device]
      }
      const screenshot = typeof command === 'string' &&
        /^F="\$HOME\/Desktop\/serve-sim-screenshot-([0-9TZ-]{1,32})\.png"; xcrun simctl io '([A-Fa-f0-9-]+)' screenshot(?: --display=(primary|primary-1))? "\$F" && printf '%s' "\$F"$/.exec(command)
      if (screenshot && screenshot[2] === device) {
        outputPath = join(homedir(), 'Desktop', `serve-sim-screenshot-${screenshot[1]}.png`)
        executable = 'xcrun'
        args = ['simctl', 'io', device, 'screenshot', ...(screenshot[3] ? [`--display=${screenshot[3]}`] : []), outputPath]
      }
    }
    const reveal = [...screenshots].find((path) => command === `open -R ${shellQuote(path)}`)
    if (reveal) { executable = 'open'; args = ['-R', reveal] }
    const thumbId = typeof command === 'string' &&
      /^sips -Z 320 .+ --out '\/tmp\/serve-sim-screenshot-thumb-([a-f0-9-]{36})\.png' >\/dev\/null 2>&1 && base64 -i .+; rm -f .+$/.exec(command)
    if (thumbId) {
      const thumb = `/tmp/serve-sim-screenshot-thumb-${thumbId[1]}.png`
      const source = [...screenshots].find((path) => command ===
        `sips -Z 320 ${shellQuote(path)} --out ${shellQuote(thumb)} >/dev/null 2>&1 && base64 -i ${shellQuote(thumb)}; rm -f ${shellQuote(thumb)}`)
      if (source) {
        const privateThumb = join(STATES, `thumb-${randomBytes(8).toString('hex')}.png`)
        execFile('sips', ['-Z', '320', source, '--out', privateThumb], { timeout: 10_000 }, async (error, _stdout, stderr) => {
          let image = ''
          if (!error) image = (await readFile(privateThumb).catch(() => Buffer.alloc(0))).toString('base64')
          await rm(privateThumb, { force: true }).catch(() => {})
          if (!socket.destroyed) reply({ id: message.id, stdout: image, stderr: stderr || error?.message || '', exitCode: error ? 1 : 0 })
        })
        return
      }
    }
    if (!executable) return reply({ id: message.id, stdout: '', stderr: 'This action is unavailable in the isolated preview', exitCode: 1 })
    execFile(executable, args, { timeout: 10_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error && outputPath) {
        screenshots.add(outputPath)
        if (screenshots.size > 10) screenshots.delete(screenshots.values().next().value)
      }
      if (!socket.destroyed) reply({ id: message.id, stdout: error ? '' : (outputPath || stdout || ''), stderr: stderr || error?.message || '', exitCode: error ? 1 : 0 })
    })
  }, () => { for (const controller of subscriptions.values()) controller.abort(); subscriptions.clear() })
}

async function serve(data) {
  const { platform, device, token, artifact, bundleId } = data
  const root = `/p/${token}`
  let android, helper, helperState, middleware, client, config, firstFrame
  let recording, recordStarting = false, recordStartingChild, savedRecording
  let gop = [], gopBytes = 0
  let internalGridPath, isolated, closing, restarting = false
  const startupAbort = new AbortController()
  let startupComplete = false
  let nativeFallback, nativeTask
  const cancelStartup = () => {
    startupAbort.abort()
    if (startupComplete) close().catch(error => process.stderr.write(`${error.message}\n`))
  }
  const lease = startupLease(process, cancelStartup)
  if (!process.connected) startupAbort.abort()
  const serverSockets = new Set(), helperSockets = new Set()
  const iosSessionGate = new IosSessionGate()
  const firstFrameReady = new Promise((resolvePromise) => { firstFrame = resolvePromise })
  const stopRecording = async () => {
    if (!recording) return savedRecording
    const current = recording
    current.child.kill('SIGINT')
    const code = await Promise.race([current.exited, new Promise((resolvePromise) =>
      setTimeout(() => resolvePromise('timeout'), 10_000))])
    recording = null
    if (code === 'timeout') {
      current.child.kill('SIGKILL')
      throw new Error('Recording did not finalize')
    }
    if (code !== 0) throw new Error(`Recording exited with code ${code}`)
    const info = await stat(current.path)
    if (!info.isFile() || !info.size) throw new Error('Recording produced no video')
    savedRecording = { path: current.path, name: basename(current.path), size: info.size }
    return savedRecording
  }
  const close = () => closing ??= (async () => {
    startupAbort.abort()
    nativeTask?.cancel()
    let cleanupError
    await nativeFallback?.catch(error => {
      if (error?.code === 'NATIVE_FALLBACK_CLEANUP_INCOMPLETE') cleanupError = error
    })
    lease.dispose()
    client?.destroy()
    recordStartingChild?.kill('SIGINT')
    await stopRecording().catch(() => {})
    await android?.stop()
    for (const socket of serverSockets) socket.destroy()
    for (const socket of helperSockets) socket.destroy()
    if (server.listening) await new Promise((resolvePromise) => server.close(resolvePromise))
    if (helper?.listening) await new Promise((resolvePromise) => helper.close(resolvePromise))
    if (cleanupError) {
      const file = statePath(platform, device)
      const current = await readState(platform, device)
      if (current?.pid === process.pid && current?.token === token) {
        const temporary = `${file}.${process.pid}.cleanup.tmp`
        await writeFile(temporary, JSON.stringify({ ...current, cleanupIncomplete: true }), { mode: 0o600 })
        await rename(temporary, file)
      }
      process.stderr.write('PREVIEW_CLEANUP_INCOMPLETE Native helper was force-stopped; session evidence retained\n')
      process.exit(2)
    }
    if (helperState) await rm(dirname(dirname(helperState)), { force: true, recursive: true }).catch(() => {})
    const file = statePath(platform, device)
    const current = await readState(platform, device)
    if (current?.pid === process.pid && current?.token === token) await rm(file, { force: true })
    if (artifact) await rm(artifact.path, { force: true }).catch(() => {})
    process.exit(0)
  })()
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname
    if (closing) return res.writeHead(503).end('Preview stopping')
    if (!path.startsWith(`${root}/`) && path !== root) return res.writeHead(404).end()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (path === `${root}/ios-input.js` && platform === 'ios') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      return res.end(await readFile(join(ROOT, 'web/ios-input.js'), 'utf8'))
    }
    if (path === root || path === `${root}/`) {
      const html = await readFile(join(ROOT, 'web', 'index.html'), 'utf8')
      const rawLang = req.headers['accept-language']?.split(',')[0]?.split(';')[0]?.trim()
      const lang = rawLang && rawLang !== '*' ? rawLang : undefined
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      const config = JSON.stringify({ platform, device, title: data.title, root, lang,
        unicodeInputAvailable: android?.unicodeInputAvailable ?? false,
        canOpenApp: platform === 'ios' && Boolean(bundleId),
        artifact: artifact ? { name: artifact.name, size: artifact.size } : null }).replaceAll('<', '\\u003c')
      return res.end(html.replace('__PREVIEW_CONFIG__', config)
        .replace('<script src="__IOS_INPUT_SCRIPT__"></script>', platform === 'ios'
          ? `<script src="${root}/ios-input.js"></script>` : ''))
    }
    if (path === `${root}/health`) {
      res.setHeader('Content-Type', 'application/json')
      const viewerReady = platform !== 'ios' || Boolean(helper?.listening &&
        await iosHelperAvailable(helperState, { pid: process.pid, device, port: helper.address().port }))
      const ready = platform === 'ios'
        ? !restarting && viewerReady &&
          await assertIosDevice(device, process.env).then(() => true, () => false)
        : Boolean(config)
      return res.end(JSON.stringify({ pid: process.pid, platform, device, ready, restarting,
        verificationScope: 'transport-and-device', interaction: 'unverified',
        reason: !viewerReady ? 'viewer-session-unavailable' : null }))
    }
    // Older viewer pages remain compatible; previews no longer expire on inactivity.
    if (path === `${root}/heartbeat` && req.method === 'POST') return res.writeHead(204).end()
    if (path === `${root}/native-fallback` && req.method === 'POST') {
      if (req.headers.origin !== `http://127.0.0.1:${server.address().port}`) return res.writeHead(403).end()
      if (restarting || !data.owner) return res.writeHead(409).end('Native fallback is not available for this session')
      if (platform === 'android' && config && req.headers['x-kimi-preview-failure'] === 'transport')
        return res.writeHead(409).end('Capture is healthy; another viewer may own input')
      // One attempt per preview session, including failed activation. Repeated
      // health checks must not keep stealing focus or repairing the browser.
      nativeFallback ??= (async () => {
        const python = nativePython()
        const args = [join(ROOT, 'scripts/native_fallback.py'), '--platform', platform,
          '--device', device, '--owner', data.owner, '--watch-parent']
        if (bundleId) args.push('--bundle-id', bundleId)
        if (platform === 'ios') args.push('--developer-dir', data.developerDir)
        if (artifact) args.push('--artifact', artifact.path, '--sha256', artifact.sha256)
        nativeTask = nativeOperation(python, args, {...process.env, AAO_ADB:data.adb}, platform === 'android' ? 750_000 : 45_000,
          Number(process.env.MOBILE_NATIVE_FALLBACK_CLEANUP_GRACE_MS || 30_000))
        const output = await nativeTask.done
        // Preserve the helper's distinction between an open request and an
        // actually verified visible device; never upgrade it to success here.
        return JSON.parse(output.trim().split('\n').at(-1))
      })()
      try { res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(await nativeFallback)) }
      catch { return res.writeHead(503).end('Native foreground activation unavailable; use the selected native window') }
    }
    if (platform === 'ios' && path === `${root}/restart` && req.method === 'POST') {
      if (req.headers.origin !== `http://127.0.0.1:${server.address().port}`) return res.writeHead(403).end()
      if (restarting || recording || recordStarting) return res.writeHead(409).end('Simulator restart is already in progress or recording is active')
      let restartLease
      try {
        restartLease = await acquireDeviceLease(platform, device, data.ownerHash, req.headers['x-kimi-device-lease'] || null)
      } catch (error) { return res.writeHead(409).end(error.message) }
      restarting = true
      iosSessionGate.pause()
      try {
        const internalUrl = `http://127.0.0.1:${helper.address().port}${internalGridPath}/grid/api`
        const wasBooted = await assertIosDevice(device, process.env).then(() => true, () => false)
        if (wasBooted) {
          const response = await fetch(`${internalUrl}/shutdown`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kimi-Preview-Token': token },
            body: JSON.stringify({ udid: device }), signal: AbortSignal.timeout(35_000),
          })
          if (!response.ok) throw new Error(`Simulator shutdown failed: ${await response.text()}`)
        } else {
          // Reading the grid prunes a capture session left behind by a device
          // that went offline before the user pressed Restart.
          await fetch(internalUrl, { signal: AbortSignal.timeout(5000) })
        }
        for (const socket of helperSockets) socket.destroy()
        await exec('xcrun', ['simctl', 'boot', device], process.env, 30_000)
        await exec('xcrun', ['simctl', 'bootstatus', device], process.env, 180_000)
          .catch(async (error) => { await assertIosDevice(device, process.env).catch(() => { throw error }) })
        if (bundleId) await exec('xcrun', ['simctl', 'launch', device, bundleId], process.env, 30_000)
        await writeFile(helperState, JSON.stringify({ pid: process.pid, port: helper.address().port, device,
          url: `http://127.0.0.1:${helper.address().port}`,
          streamUrl: `http://127.0.0.1:${helper.address().port}/helper/${device}/stream.mjpeg`,
          wsUrl: `ws://127.0.0.1:${helper.address().port}/helper/${device}/ws` }), { mode: 0o600 })
        await assertIosDevice(device, process.env)
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify({ ready: true }))
      } catch (error) { return res.writeHead(502).end(error.message) }
      finally { iosSessionGate.resume(); restarting = false; await restartLease.release() }
    }
    if (platform === 'ios' && path === `${root}/open-app` && req.method === 'POST' && bundleId) {
      if (req.headers.origin !== `http://127.0.0.1:${server.address().port}`) return res.writeHead(403).end()
      if (!iosSessionGate.allowHttp(res)) return
      try {
        await exec('xcrun', ['simctl', 'launch', device, bundleId])
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify({ opened: true }))
      } catch (error) { return res.writeHead(502).end(error.message) }
    }
    if (platform === 'ios' && path.startsWith(`${root}/record/`)) {
      const origin = `http://127.0.0.1:${server.address().port}`
      if (req.method === 'POST' && req.headers.origin !== origin) return res.writeHead(403).end()
      if (path === `${root}/record/status` && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json')
        return res.end(JSON.stringify({ recording: Boolean(recording), download: savedRecording ? `${root}/record/file` : null,
          name: savedRecording?.name ?? null }))
      }
      if (path === `${root}/record/start` && req.method === 'POST') {
        if (!iosSessionGate.allowHttp(res)) return
        if (recording || recordStarting) return res.writeHead(409).end('Recording already active')
        recordStarting = true
        let child, recordPath, exited
        try {
          recordPath = join(homedir(), 'Desktop', `kimi-preview-${Date.now()}-${randomBytes(4).toString('hex')}.mov`)
          child = spawn('xcrun', ['simctl', 'io', device, 'recordVideo', '--codec=h264', recordPath],
            { stdio: ['ignore', 'ignore', 'pipe'] })
          recordStartingChild = child
          exited = new Promise((resolvePromise) => child.once('exit', resolvePromise))
          let diagnostic = ''
          const started = new Promise((resolvePromise, reject) => {
            child.once('error', reject)
            child.stderr.on('data', (chunk) => {
              diagnostic = (diagnostic + chunk.toString()).slice(-1000)
              if (diagnostic.includes('Recording started')) resolvePromise()
            })
            child.once('exit', (code) => reject(new Error(diagnostic || `Recorder exited (${code})`)))
          })
          await Promise.race([started, new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Recorder startup timed out')), 10_000))])
          if (child.exitCode !== null) throw new Error(diagnostic || 'Recorder exited before capture began')
          recording = { child, path: recordPath, exited }
          savedRecording = null
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ recording: true }))
        } catch (error) {
          child?.kill('SIGINT')
          if (exited) await Promise.race([exited, new Promise((resolvePromise) =>
            setTimeout(resolvePromise, 1000))])
          if (child && child.exitCode === null) child.kill('SIGKILL')
          if (recordPath) await rm(recordPath, { force: true }).catch(() => {})
          return res.writeHead(500).end(error.message)
        } finally { recordStarting = false; recordStartingChild = null }
      }
      if (path === `${root}/record/stop` && req.method === 'POST') {
        try {
          const file = await stopRecording()
          if (!file) return res.writeHead(409).end('No recording active')
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify({ recording: false, download: `${root}/record/file`, name: file.name }))
        } catch (error) { return res.writeHead(500).end(error.message) }
      }
      if (path === `${root}/record/file` && req.method === 'GET' && savedRecording) {
        try {
          if (await realpath(savedRecording.path) !== savedRecording.path) throw new Error('Recording changed')
          const info = await stat(savedRecording.path)
          if (!info.isFile() || info.size !== savedRecording.size) throw new Error('Recording changed')
          res.setHeader('Content-Type', 'video/quicktime')
          res.setHeader('Content-Length', info.size)
          res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(savedRecording.name)}`)
          const source = createReadStream(savedRecording.path)
          source.on('error', () => res.destroy())
          return source.pipe(res)
        } catch (error) { return res.writeHead(409).end(error.message) }
      }
      return res.writeHead(404).end()
    }
    if (path === `${root}/stop` && req.method === 'POST') {
      res.writeHead(204).end(); setImmediate(() => close().catch(() => process.exit(1))); return
    }
    if (path === `${root}/artifact` && req.method === 'GET' && artifact) {
      try {
        if (await realpath(artifact.path) !== artifact.path) throw new Error('Artifact changed')
        const info = await stat(artifact.path)
        if (!info.isFile() || info.size !== artifact.size) throw new Error('Artifact changed')
        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Content-Length', info.size)
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`)
        const source = createReadStream(artifact.path)
        source.on('error', () => res.destroy())
        return source.pipe(res)
      } catch (error) { return res.writeHead(409).end(error.message) }
    }
    if ((path === `${root}/screenshot` || path === `${root}/frame.png`) && platform === 'android') {
      try {
        const image = await new Promise((resolvePromise, reject) => {
          const child = execFile(data.adb, ['-s', device, 'exec-out', 'screencap', '-p'],
            { encoding: null, timeout: 10_000, maxBuffer: 20 * 1024 * 1024 },
            (error, stdout) => error ? reject(error) : resolvePromise(stdout))
          child.on('error', reject)
        })
        res.setHeader('Content-Type', 'image/png')
        if (path.endsWith('/screenshot')) res.setHeader('Content-Disposition', `attachment; filename="${device}-screenshot.png"`)
        return res.end(image)
      } catch (error) { return res.writeHead(500).end(error.message) }
    }
    if (platform === 'ios' && path.startsWith(`${root}/ios`)) {
      if (url.searchParams.has('device') && url.searchParams.get('device') !== device) return res.writeHead(403).end()
      if (path.startsWith(`${root}/ios/helper/`) &&
          !path.startsWith(`${root}/ios/helper/${device}/`)) return res.writeHead(403).end()
      if (!iosSessionGate.allowHttp(res)) return
      if ([`${root}/ios/exec`, `${root}/ios/exec/`].includes(path) ||
          path.startsWith(`${root}/ios/devtools`)) return res.writeHead(403).end()
      if (path === `${root}/ios/grid/api`) {
        try {
          const grid = await scopedIosGrid({ helperOrigin: `http://127.0.0.1:${helper.address().port}`,
            internalPath: internalGridPath, device,
            publicOrigin: `http://127.0.0.1:${server.address().port}`, publicRoot: root })
          res.setHeader('Content-Type', 'application/json')
          return res.end(JSON.stringify(grid))
        } catch (error) { return res.writeHead(502).end(error.message) }
      }
      // serve-sim draws the device bezel from these read-only image endpoints.
      // Keep the rest of /grid private (notably start/shutdown and device lists).
      if (path.startsWith(`${root}/ios/grid/`) &&
          path !== `${root}/ios/grid/api/devicekit-chrome` &&
          path !== `${root}/ios/grid/api/device-placeholder-asset`) return res.writeHead(403).end()
      return Promise.resolve(middleware(req, res, () => res.writeHead(404).end())).catch(() => res.destroy())
    }
    res.writeHead(404).end()
  })
  server.on('connection', (socket) => { serverSockets.add(socket); socket.on('close', () => serverSockets.delete(socket)) })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const path = url.pathname
    const origin = req.headers.origin
    if (process.env.KIMI_PREVIEW_DEBUG) process.stderr.write(`upgrade ${path} origin=${origin}\n`)
    if (origin !== `http://127.0.0.1:${server.address().port}`) return socket.destroy()
    if (platform === 'ios' && path.startsWith(`${root}/ios/`)) {
      if (url.searchParams.has('device') && url.searchParams.get('device') !== device) return socket.destroy()
      if (!iosSessionGate.allowSocket(socket)) return
      if (path === `${root}/ios/exec-ws`) return iosControlSocket(req, socket, head, device, token,
        `http://127.0.0.1:${server.address().port}`)
      if (path === `${root}/ios/helper/${device}/ws`) return middleware.handleUpgrade(req, socket, head)
      return socket.destroy()
    }
    if (path !== `${root}/ws` || platform !== 'android') return socket.destroy()
    client?.destroy()
    client = socket
    let waitKey = true
    acceptWebSocket(req, socket, head, (text) => {
      try { android?.send(JSON.parse(text)) } catch { socket.destroy() }
    }, () => { if (client === socket) client = null })
    if (android?.videoSize && !socket.destroyed) {
      writeFrame(socket, 1, JSON.stringify({ type: 'video-size', ...android.videoSize }))
    }
    if (config && !socket.destroyed) writeFrame(socket, 2, packetBuffer(config))
    if (gop.length && !socket.destroyed) {
      for (const packet of gop) writeFrame(socket, 2, packetBuffer(packet))
      waitKey = false
    }
    // The first keyframe after reconnect starts a decodable stream.
    socket.waitForKeyframe = () => waitKey
    socket.sawKeyframe = () => { waitKey = false }
  })
  for (const name of ['SIGTERM', 'SIGINT']) process.on(name, cancelStartup)
  try {
    await ensurePrivateStates()
    startupAbort.signal.throwIfAborted()
    if (platform === 'ios') {
      isolated = join(STATES, `serve-sim-${sessionId(platform, device)}-${token}`)
      await mkdir(isolated, { recursive: true, mode: 0o700 })
      process.env.TMPDIR = `${isolated}/`
      const viewerModule = await import(data.iosViewerEntry ? pathToFileURL(data.iosViewerEntry).href : 'serve-sim/middleware')
      // Provisioning selects the explicit ESM export, including on early Node 20.
      const simMiddleware = viewerModule.simMiddleware || viewerModule.default?.simMiddleware
      if (typeof simMiddleware !== 'function') throw new Error('Pinned iOS viewer middleware is unavailable')
      const helperMiddleware = simMiddleware({ basePath: '/', device, proxyHelpers: true })
      internalGridPath = `/internal-${token}`
      const gridMiddleware = simMiddleware({ basePath: internalGridPath, device })
      helper = http.createServer((req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname
        if (path === `${internalGridPath}/grid/api` && req.method === 'GET') {
          return Promise.resolve(gridMiddleware(req, res)).catch(() => res.destroy())
        }
        if (path === `${internalGridPath}/grid/api/shutdown` && req.method === 'POST' &&
            req.headers['x-kimi-preview-token'] === token) {
          return Promise.resolve(gridMiddleware(req, res)).catch(() => res.destroy())
        }
        if (path.startsWith(`${internalGridPath}/`)) return res.writeHead(403).end()
        if (!path.startsWith(`/helper/${device}/`)) return res.writeHead(404).end()
        if (!iosSessionGate.allowHttp(res)) return
        Promise.resolve(helperMiddleware(req, res)).catch(() => res.destroy())
      })
      helper.on('connection', (socket) => { helperSockets.add(socket); socket.on('close', () => helperSockets.delete(socket)) })
      helper.on('upgrade', (req, socket, head) => {
        if (process.env.KIMI_PREVIEW_DEBUG) process.stderr.write(`helper upgrade ${req.url} origin=${req.headers.origin}\n`)
        if (new URL(req.url, 'http://127.0.0.1').pathname !== `/helper/${device}/ws`) return socket.destroy()
        if (req.headers.origin !== `http://127.0.0.1:${server.address()?.port}`) return socket.destroy()
        if (!iosSessionGate.allowSocket(socket)) return
        helperMiddleware.handleUpgrade(req, socket, head)
      })
      await new Promise((resolvePromise, reject) => helper.listen(0, '127.0.0.1', (error) =>
        error ? reject(error) : resolvePromise()))
      const helperPort = helper.address().port
      helperState = join(isolated, 'serve-sim', `server-${device}.json`)
      await mkdir(dirname(helperState), { recursive: true })
      await writeFile(helperState, JSON.stringify({ pid: process.pid, port: helperPort, device,
        url: `http://127.0.0.1:${helperPort}`,
        streamUrl: `http://127.0.0.1:${helperPort}/helper/${device}/stream.mjpeg`,
        wsUrl: `ws://127.0.0.1:${helperPort}/helper/${device}/ws` }), { mode: 0o600 })
      middleware = simMiddleware({ basePath: `${root}/ios`, device, proxyHelpers: true,
        execToken: token, initialState: { panes: [], fit: true } })
    } else {
      let androidStarting = true, startupError
      android = await startAndroid({ serial: device, adb: data.adb, signal: startupAbort.signal,
        onPacket(packet) {
          if (packet.config) { config = packet; gop = []; gopBytes = 0 }
          else {
            firstFrame()
            if (packet.key) { gop = [packet]; gopBytes = packet.data.length }
            else if (gop.length) {
              gop.push(packet); gopBytes += packet.data.length
              if (gop.length > 60 || gopBytes > MAX_VIDEO_BUFFER) { gop = []; gopBytes = 0 }
            }
          }
          if (!client || client.destroyed) return
          if (packet.config && packet.videoSize)
            writeFrame(client, 1, JSON.stringify({ type: 'video-size', ...packet.videoSize }))
          if (!packet.config && client.waitForKeyframe()) {
            if (!packet.key) return
            client.sawKeyframe()
          }
          if (client.writableLength > MAX_VIDEO_BUFFER) return client.destroy()
          writeFrame(client, 2, packetBuffer(packet))
        },
        onError(error) {
          process.stderr.write(`${error.message}\n`)
          if (androidStarting) startupError = error
          else {
            // Keep the scoped HTTP fallback available after scrcpy dies. The
            // browser cannot foreground native through an already exited host.
            config = null; gop = []; gopBytes = 0;
            client?.destroy();
            android?.stop().catch(()=>{});
          }
        },
      })
      androidStarting = false
      if (startupError) throw startupError
      let frameTimer, abortFrame
      try {
        startupAbort.signal.throwIfAborted()
        await Promise.race([firstFrameReady, new Promise((_, reject) => { frameTimer = setTimeout(() => reject(new Error('No Android video frame')), 8000) }),
          new Promise((_, reject) => { abortFrame = () => reject(new Error('Preview startup cancelled')); startupAbort.signal.addEventListener('abort', abortFrame, { once: true }) })])
      } finally { clearTimeout(frameTimer); if (abortFrame) startupAbort.signal.removeEventListener('abort', abortFrame) }
    }
    startupAbort.signal.throwIfAborted()
    await new Promise((resolvePromise, reject) => server.listen(data.requestedPort, '127.0.0.1', (error) =>
      error ? reject(error) : resolvePromise()))
    const port = server.address().port
    const state = { pid: process.pid, port, platform, device, token, artifact, bundleId,
      ownerHash: data.ownerHash, developerDir: data.developerDir }
    const file = statePath(platform, device)
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
    await rename(temporary, file)
    startupComplete = true
    if (startupAbort.signal.aborted) return close()
    const url = `http://127.0.0.1:${port}${root}/`
    lease.ready()
    if (process.connected) process.send({ ok: true, url }, error => { if (error) cancelStartup() })
    else await close()
  } catch (error) {
    process.stderr.write(`${error.stack || error}\n`)
    await android?.stop()
    for (const socket of serverSockets) socket.destroy()
    for (const socket of helperSockets) socket.destroy()
    if (helper?.listening) await new Promise((resolvePromise) => helper.close(resolvePromise))
    if (server.listening) await new Promise((resolvePromise) => server.close(resolvePromise))
    if (isolated) await rm(isolated, { recursive: true, force: true }).catch(() => {})
    if (artifact) await rm(artifact.path, { force: true }).catch(() => {})
    lease.dispose()
    if (process.connected) process.send({ ok: false, error: startupFailureMessage(error) }, () => {})
    process.exitCode = 1
  }
}

function packetBuffer(packet) {
  const result = Buffer.alloc(9 + packet.data.length)
  result[0] = (packet.config ? 1 : 0) | (packet.key ? 2 : 0)
  result.writeBigUInt64BE(packet.timestamp, 1)
  packet.data.copy(result, 9)
  return result
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2))
  if (command === 'serve') {
    if (!process.send) fail('The preview server must be started through its launcher')
    const data = await new Promise((resolvePromise) => process.once('message', resolvePromise))
    validate(data)
    return serve(data)
  }
  if (!['start', 'check', 'status', 'stop'].includes(command)) fail('Usage: preview.mjs start|check|status|stop --platform ios|android --device ID [--owner ABSOLUTE_PATH] [--artifact FILE]')
  validate(options)
  if (command === 'start') return start(options)
  if (command === 'check') return check(options)
  await ensurePrivateStates()
  const state = await readState(options.platform, options.device)
  const live = state && !state.cleanupIncomplete && await health(state)
  const ownerHash = options.owner ? previewIdentity(options).ownerHash : null
  if (command === 'status') return console.log(JSON.stringify({ mobilePreview: live ?
    ownerHash === state.ownerHash ?
      { status: live.ready ? 'ready' : live.reason || 'device-offline',
        url: `http://127.0.0.1:${state.port}/p/${state.token}/`, ...live } :
      { status: 'busy', platform: options.platform, device: options.device } :
    state?.cleanupIncomplete ?
      { status: 'cleanup-incomplete', cleanupIncomplete: true, platform: options.platform, device: options.device } :
      { status: 'stopped', platform: options.platform, device: options.device } }))
  if (state?.cleanupIncomplete) {
    fail('PREVIEW_CLEANUP_INCOMPLETE Native helper cleanup did not complete; session receipt and artifact retained for inspection')
  }
  if (live) {
    if (options.force !== 'true' && (!ownerHash || ownerHash !== state.ownerHash)) {
      fail('Preview belongs to another project; stop requires its --owner path or --force true')
    }
    await stopExisting(state)
  } else if (state && processAlive(state.pid)) {
    fail('Preview health is unavailable but its process is still running; cannot confirm it stopped')
  }
  console.log(JSON.stringify({ mobilePreview: { status: 'stopped', platform: options.platform, device: options.device } }))
}
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(SELF)) {
  main().catch((error) => { console.error(`PREVIEW_FAIL ${startupFailureMessage(error)}`); process.exitCode = 1 })
}
