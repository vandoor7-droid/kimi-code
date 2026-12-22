import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const VERSION = '3.3.4'
const SERVER_SHA256 = '8588238c9a5a00aa542906b6ec7e6d5541d9ffb9b5d0f6e1bc0e365e2303079e'
const SERVER_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}/scrcpy-server-v${VERSION}`
const MAX_PACKET = 4 * 1024 * 1024

function exec(adb, args, timeout = 30_000, signal) {
  return new Promise((resolve, reject) => {
    execFile(adb, args, { timeout, signal, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(new Error((stderr || error.message).trim())) : resolve(stdout.trim()),
    )
  })
}

export function findAdb() {
  if (process.env.AAO_ADB) return process.env.AAO_ADB
  for (const sdk of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), '.android-app-building/toolchain/sdk'),
    join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk')]) {
    if (!sdk) continue
    const path = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
    if (existsSync(path)) return path
  }
  return process.platform === 'win32' ? 'adb.exe' : 'adb'
}

export async function assertAndroidDevice(adb, serial, signal) {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(serial) || serial.startsWith('-')) {
    throw new Error('An explicit valid Android serial is required')
  }
  const state = await exec(adb, ['-s', serial, 'get-state'], 10_000, signal)
  if (state !== 'device') throw new Error(`Android device ${serial} is ${state}`)
  const emulator = await exec(adb, ['-s', serial, 'shell', 'getprop', 'ro.kernel.qemu'], 10_000, signal)
  if (emulator !== '1') throw new Error(`Android device ${serial} is not an emulator`)
}

async function serverJar(signal) {
  const directory = join(homedir(), '.cache', 'kimi-mobile-preview')
  const file = process.env.KIMI_SCRCPY_SERVER || join(directory, `scrcpy-server-v${VERSION}`)
  async function verified(path) {
    try {
      const bytes = await readFile(path)
      return createHash('sha256').update(bytes).digest('hex') === SERVER_SHA256
    } catch { return false }
  }
  if (await verified(file)) return file
  if (process.env.KIMI_SCRCPY_SERVER) throw new Error('KIMI_SCRCPY_SERVER has the wrong SHA-256')
  await mkdir(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  try {
    const response = await fetch(SERVER_URL, { signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) })
    if (!response.ok || !response.body) throw new Error(`scrcpy download failed: HTTP ${response.status}`)
    await pipeline(response.body, createWriteStream(temporary), { signal })
    if (!(await verified(temporary))) throw new Error('scrcpy download checksum mismatch')
    await rename(temporary, file)
    return file
  } finally { await rm(temporary, { force: true }).catch(() => {}) }
}

function connectSocket(port, dummy) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port })
    socket.setNoDelay(true)
    const timer = setTimeout(() => socket.destroy(new Error('scrcpy connection timed out')), 2000)
    const fail = (error) => { clearTimeout(timer); reject(error) }
    // Keep the startup listener after resolve until the long-lived listeners
    // are installed. A socket can fail between handshake and stream setup.
    socket.on('error', fail)
    socket.once('close', () => fail(new Error('scrcpy connection closed')))
    const ready = () => {
      clearTimeout(timer)
      resolve(socket)
    }
    if (!dummy) socket.once('connect', ready)
    else socket.once('data', (chunk) => {
      if (chunk[0] !== 0) return socket.destroy(new Error('Invalid scrcpy handshake'))
      socket.pause()
      if (chunk.length > 1) socket.unshift(chunk.subarray(1))
      ready()
    })
  })
}

// scrcpy sends the codec header once, but rotation/resizing sends a new Annex-B
// SPS. Read its visible dimensions so screenshot-only clients get the same
// control coordinates as video clients, without guessing from screencap size.
export function h264VideoSize(bytes) {
  const starts = []
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0 &&
        (bytes[i + 2] === 1 || (bytes[i + 2] === 0 && bytes[i + 3] === 1))) {
      const start = i + (bytes[i + 2] === 1 ? 3 : 4)
      starts.push({ prefix: i, start }); i = start - 1
    }
  }
  const sps = starts.findIndex(({ start }) => (bytes[start] & 31) === 7)
  if (sps < 0) throw new Error('H.264 configuration has no SPS')
  const nal = bytes.subarray(starts[sps].start + 1, starts[sps + 1]?.prefix ?? bytes.length)
  const rbsp = []
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) continue
    rbsp.push(nal[i])
  }
  let offset = 0
  const read = (count) => {
    if (offset + count > rbsp.length * 8) throw new Error('Truncated H.264 SPS')
    let value = 0
    for (let i = 0; i < count; i++, offset++) value = value * 2 + ((rbsp[offset >> 3] >> (7 - (offset & 7))) & 1)
    return value
  }
  const ue = () => {
    let zeros = 0
    while (!read(1)) if (++zeros > 24) throw new Error('Invalid H.264 Exp-Golomb value')
    return 2 ** zeros - 1 + read(zeros)
  }
  const se = () => { const n = ue(); return n & 1 ? (n + 1) / 2 : -n / 2 }
  const profile = read(8); read(16); ue()
  let chroma = 1, separate = 0
  if ([44, 83, 86, 100, 110, 118, 122, 128, 134, 135, 138, 139, 144, 244].includes(profile)) {
    chroma = ue()
    if (chroma > 3) throw new Error('Invalid H.264 chroma format')
    if (chroma === 3) separate = read(1)
    ue(); ue(); read(1)
    if (read(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (read(1)) {
        let last = 8, next = 8
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next) next = (last + se() + 256) % 256
          last = next || last
        }
      }
    }
  }
  ue()
  const order = ue()
  if (order === 0) ue()
  else if (order === 1) {
    read(1); se(); se()
    const count = ue()
    if (count > 255) throw new Error('Invalid H.264 picture order cycle')
    for (let i = 0; i < count; i++) se()
  } else if (order !== 2) throw new Error('Invalid H.264 picture order')
  ue(); read(1)
  const columns = ue() + 1, rows = ue() + 1, frameOnly = read(1)
  if (!frameOnly) read(1)
  read(1)
  let left = 0, right = 0, top = 0, bottom = 0
  if (read(1)) { left = ue(); right = ue(); top = ue(); bottom = ue() }
  const arrayType = separate ? 0 : chroma
  const cropX = arrayType === 1 || arrayType === 2 ? 2 : 1
  const cropY = (arrayType === 1 ? 2 : 1) * (2 - frameOnly)
  const width = columns * 16 - (left + right) * cropX
  const height = rows * 16 * (2 - frameOnly) - (top + bottom) * cropY
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) throw new Error('Invalid H.264 dimensions')
  return { width, height }
}

export class ScrcpyParser {
  buffer = Buffer.alloc(0)
  header = false
  width = 0
  height = 0
  constructor(onPacket) { this.onPacket = onPacket }
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    if (!this.header) {
      if (this.buffer.length < 12) return
      if (this.buffer.readUInt32BE(0) !== 0x68323634) throw new Error('Android stream is not H.264')
      this.width = this.buffer.readUInt32BE(4)
      this.height = this.buffer.readUInt32BE(8)
      this.buffer = this.buffer.subarray(12)
      this.header = true
    }
    while (this.buffer.length >= 12) {
      const size = this.buffer.readUInt32BE(8)
      if (!size || size > MAX_PACKET) throw new Error('Invalid scrcpy packet size')
      if (this.buffer.length < 12 + size) return
      const flags = this.buffer.readBigUInt64BE(0)
      const config = Boolean(flags & (1n << 63n))
      const data = this.buffer.subarray(12, 12 + size)
      if (config) {
        // Unknown geometry must invalidate prior dimensions, not keep sending
        // touches for a previous orientation. Video decoding can still proceed.
        try { ({ width: this.width, height: this.height } = h264VideoSize(data)) }
        catch { this.width = 0; this.height = 0 }
      }
      this.onPacket({
        data,
        timestamp: flags & ((1n << 62n) - 1n),
        config,
        ...(config ? { videoSize: { width: this.width, height: this.height } } : {}),
        key: Boolean(flags & (1n << 62n)),
      })
      this.buffer = this.buffer.subarray(12 + size)
    }
  }
}

export function encodeInput(message, width, height, apiLevel = 24) {
  if (message.type === 'key') {
    const keys = { Home: 3, Back: 4, Recents: 187, Lock: 26, VolumeUp: 24, VolumeDown: 25,
      Enter: 66, Backspace: 67, Escape: 4, Tab: 61,
      ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22 }
    const code = keys[message.key]
    if (!code) return null
    const data = Buffer.alloc(28)
    data.writeUInt32BE(code, 2)
    data[15] = 1
    data.writeUInt32BE(code, 16)
    return data
  }
  if (message.type === 'text' && typeof message.text === 'string' && message.text.length <= 4096) {
    const utf8 = Buffer.from(message.text)
    if (!utf8.length || utf8.length > 4096) return null
    // Android key-character injection cannot represent arbitrary Unicode.
    // Use scrcpy's clipboard-and-paste message for non-ASCII input instead.
    if (/[^\x00-\x7f]/.test(message.text)) {
      if (!Number.isInteger(apiLevel) || apiLevel < 24) return null
      const data = Buffer.alloc(14 + utf8.length)
      data[0] = 9 // SET_CLIPBOARD; sequence 0 means no acknowledgement.
      data[9] = 1 // Paste into the focused native field.
      data.writeUInt32BE(utf8.length, 10)
      utf8.copy(data, 14)
      return data
    }
    const data = Buffer.alloc(5 + utf8.length)
    data[0] = 1
    data.writeUInt32BE(utf8.length, 1)
    utf8.copy(data, 5)
    return data
  }
  if (message.type !== 'touch' || !['down', 'move', 'up', 'cancel'].includes(message.phase) ||
      !Number.isFinite(message.x) || !Number.isFinite(message.y) ||
      message.x < 0 || message.x > 1 || message.y < 0 || message.y > 1 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 8192 || height > 8192) return null
  const data = Buffer.alloc(32)
  data[0] = 2
  data[1] = { down: 0, up: 1, move: 2, cancel: 3 }[message.phase]
  data.writeBigUInt64BE(0xffffffffffffffffn, 2)
  data.writeUInt32BE(Math.min(width - 1, Math.round(message.x * width)), 10)
  data.writeUInt32BE(Math.min(height - 1, Math.round(message.y * height)), 14)
  data.writeUInt16BE(width, 18)
  data.writeUInt16BE(height, 20)
  const pressed = message.phase === 'down' || message.phase === 'move'
  data.writeUInt16BE(pressed ? 0xffff : 0, 22)
  data.writeUInt32BE(message.phase === 'move' ? 0 : 1, 24)
  data.writeUInt32BE(pressed ? 1 : 0, 28)
  return data
}

// Clipboard updates and paste must finish in order: scrcpy's asynchronous
// paste flag lets the next update replace text before the field consumes it.
export class AndroidInputQueue {
  constructor(write, paste, onError, abortPaste = () => {}) {
    this.write = write
    this.paste = paste
    this.onError = onError
    this.abortPaste = abortPaste
    this.queue = []
    this.sequence = 0n
    this.reply = Buffer.alloc(0)
  }
  send(data) {
    if (this.stopped) return false
    const move = data[0] === 2 && data[1] === 2
    const terminal = data[0] === 2 && (data[1] === 1 || data[1] === 3)
    const last = this.queue.at(-1)
    if (move && last?.[0] === 2 && last[1] === 2) {
      this.queue[this.queue.length - 1] = data; return true
    }
    if (this.queue.length >= 32) {
      if (move) return true // The final up/cancel carries its current position.
      if (!terminal || this.queue.length >= 34) {
        const error = new Error('Android input queue is full')
        this.stop(error); this.onError(error); return false
      }
    }
    this.queue.push(data)
    this.startDrain()
    return true
  }
  startDrain() {
    if (this.drainingPromise || this.stopped) return
    this.drainingPromise = this.drain().finally(() => {
      this.drainingPromise = null
      if (this.queue.length && !this.stopped) this.startDrain()
    })
  }
  receive(part) {
    if (this.stopped) return
    this.reply = Buffer.concat([this.reply, part])
    while (this.reply.length >= 9) {
      if (this.reply[0] !== 1) {
        const error = new Error('Unexpected scrcpy control reply')
        this.stop(error); this.onError(error); return
      }
      const sequence = this.reply.readBigUInt64BE(1)
      this.reply = this.reply.subarray(9)
      if (this.pending?.sequence === sequence) this.pending.resolve()
    }
  }
  async drain() {
    if (this.draining || this.stopped) return
    this.draining = true
    try {
      while (this.queue.length && !this.stopped) {
        const data = this.queue.shift()
        if (data[0] !== 9) { this.write(data); continue }
        const sequence = ++this.sequence
        data.writeBigUInt64BE(sequence, 1)
        data[9] = 0 // Paste only after the clipboard acknowledgement.
        let timer
        try {
          await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Android clipboard acknowledgement timed out')), 5000)
            this.pending = { sequence, resolve, reject }
            this.write(data)
          })
        } finally { clearTimeout(timer); this.pending = null }
        if (!this.stopped) await this.paste()
      }
    } catch (error) { if (!this.stopped) { this.stop(error); this.onError(error) } }
    finally { this.draining = false }
  }
  stop(error = new Error('Android input stopped')) {
    this.stopped = true
    this.queue.length = 0
    this.pending?.reject(error)
    this.abortPaste()
    return this.drainingPromise
  }
}

export async function startAndroid({ serial, adb, onPacket, onError, signal }) {
  await assertAndroidDevice(adb, serial, signal)
  const apiLevel = Number(await exec(adb, ['-s', serial, 'shell', 'getprop', 'ro.build.version.sdk'], 10_000, signal)
    .catch(() => ''))
  signal?.throwIfAborted()
  const jar = await serverJar(signal)
  signal?.throwIfAborted()
  const scid = (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, '0')
  const remote = `/data/local/tmp/kimi-mobile-preview-${scid}.jar`
  let port, processHandle, video, control, inputs, cleanupPromise, stopped = false
  const pasteAbort = new AbortController()
  let width = 0, height = 0
  const cleanup = () => cleanupPromise ??= (async () => {
    stopped = true
    pasteAbort.abort()
    await inputs?.stop()
    video?.destroy()
    control?.destroy()
    processHandle?.kill()
    // A cancelled `adb forward tcp:0` may create a forward before its port is
    // returned. Find only this random scid's forward so cancellation cannot
    // leave a device binding behind or remove another session's binding.
    let ports = port ? [port] : []
    try {
      const forwards = await exec(adb, ['forward', '--list'], 5000)
      for (const line of forwards.split('\n')) {
        const match = line.match(/^([^\s]+) tcp:(\d+) localabstract:scrcpy_([0-9a-f]{8})$/)
        if (match && match[1] === serial && match[3] === scid) ports.push(Number(match[2]))
      }
    } catch { /* Best effort: known port and remote jar are still cleaned. */ }
    ports = [...new Set(ports)]
    await Promise.allSettled([
      ...ports.map((value) => exec(adb, ['-s', serial, 'forward', '--remove', `tcp:${value}`], 5000)),
      exec(adb, ['-s', serial, 'shell', 'rm', '-f', remote], 5000),
    ])
  })()
  try {
    await exec(adb, ['-s', serial, 'push', jar, remote], 20_000, signal)
    signal?.throwIfAborted()
    port = Number(await exec(adb, ['-s', serial, 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`], 10_000, signal))
    signal?.throwIfAborted()
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ADB forward port')
    processHandle = spawn(adb, ['-s', serial, 'shell', `CLASSPATH=${remote}`, 'app_process', '/',
      'com.genymobile.scrcpy.Server', VERSION, `scid=${scid}`, 'log_level=warn',
      'audio=false', 'control=true', 'tunnel_forward=true', 'send_device_meta=false',
      'clipboard_autosync=false', 'max_size=1280', 'max_fps=30',
      'video_bit_rate=4000000', 'video_codec=h264', 'video_codec_options=i-frame-interval=1'],
    { stdio: ['ignore', 'pipe', 'pipe'] })
    let diagnostic = ''
    for (const pipe of [processHandle.stdout, processHandle.stderr]) {
      pipe.on('data', (part) => { diagnostic = (diagnostic + part.toString()).slice(-2000) })
    }
    processHandle.once('error', (error) => { if (!stopped) onError(error) })
    processHandle.once('exit', () => { if (!stopped) onError(new Error(diagnostic.trim() || 'scrcpy exited')) })
    const deadline = Date.now() + 10_000
    while (!video && Date.now() < deadline && !signal?.aborted) {
      try { video = await connectSocket(port, true) }
      catch { await new Promise((resolve) => setTimeout(resolve, 100)) }
    }
    signal?.throwIfAborted()
    if (!video) throw new Error('scrcpy video startup timed out')
    control = await connectSocket(port, false)
    signal?.throwIfAborted()
    inputs = new AndroidInputQueue((data) => control.write(data),
      () => exec(adb, ['-s', serial, 'shell', 'input', 'keyevent', '279'], 10_000,
        signal ? AbortSignal.any([signal, pasteAbort.signal]) : pasteAbort.signal), onError,
      () => pasteAbort.abort())
    control.on('data', (part) => inputs.receive(part))
    const parser = new ScrcpyParser((packet) => {
      onPacket(packet)
    })
    video.on('data', (part) => { try { parser.push(part) } catch (error) { onError(error) } })
    for (const socket of [video, control]) {
      socket.on('error', (error) => { if (!stopped) onError(error) })
      socket.on('close', () => { if (!stopped) onError(new Error('scrcpy connection closed')) })
    }
    if (video.destroyed || control.destroyed) throw new Error('scrcpy connection closed during startup')
    video.resume()
    return {
      get videoSize() { return { width: parser.width, height: parser.height } },
      unicodeInputAvailable: Number.isInteger(apiLevel) && apiLevel >= 24,
      send(message) {
        if (stopped || !control?.writable || control.writableLength > 64 * 1024) return false
        if (message.type === 'touch') {
          width = message.width
          height = message.height
        }
        const data = encodeInput(message, width, height, apiLevel)
        if (!data) return false
        return inputs.send(data)
      },
      stop: cleanup,
    }
  } catch (error) { await cleanup(); throw error }
}
