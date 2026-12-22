#!/usr/bin/env node
// dock_render.mjs — visual QA for a .docx through doc-k, the engine behind
// the Kimi Word preview: every page rendered as a PNG, a contact sheet,
// page count, near-blank pages and doc-k's fidelity audit.
//
//   node dock_render.mjs <file.docx> <out-dir>
//
// Zero npm dependencies. A headless Chromium-family browser (Playwright's
// cached Chromium, else an installed Chrome / Edge / Chromium) is driven
// over the DevTools protocol on a pipe (--remote-debugging-pipe), so no
// WebSocket or Playwright package is needed; the doc-k embed SDK and penpal
// are vendored under ../../vendor/doc-k-embed/. The document is shown in the
// FINAL view (revisions applied, comment rail hidden) — what a reader sees.
//
// Exit codes: 0 ok | 2 usage | 4 E_NO_BROWSER | 5 E_EMBED_UNREACHABLE
//             | 6 E_RENDER_FAILED. The first stderr line carries the code.

import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VENDOR = path.resolve(HERE, '..', '..', 'vendor', 'doc-k-embed')
const EMBED_URLS = process.env.KIMI_DOCK_EMBED_URL
  ? [process.env.KIMI_DOCK_EMBED_URL]
  : ['https://www.kimi.com/pages/dock/embed', 'https://www.kimi.ai/pages/dock/embed']
const VIEW_W = 1000
const VIEW_H = 1600
const MAX_PAGES = Number(process.env.KIMI_DOCK_RENDER_MAX_PAGES || 60)
const LOAD_TIMEOUT_MS = Number(process.env.KIMI_DOCK_RENDER_TIMEOUT_MS || 60000)
const SHEET_COLS = 4
const SHEET_THUMB_W = 300

const activeChildren = new Set()
// Deferred cleanup warning: the first stderr line is reserved for the
// E_ code on failure (the harness parses it), so a profile-cleanup note
// collected in a finally is printed only after the result/error lines.
let cleanupNote = null

class RenderError extends Error {
  constructor(code, exit, message, hint) {
    super(message)
    this.code = code
    this.exit = exit
    this.hint = hint
  }
}

// ---------- browser discovery (same search order as kimi-pdf's helper) ----------

function isExecutable(p) {
  try {
    fs.accessSync(p, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/** Console tools on Windows answer in the OEM code page (cp936 & co), not
 * UTF-8 — a Chinese username in a per-user install path is mojibake under
 * naive decoding and the candidate is silently dropped. Try UTF-8, then
 * the CJK superset; small-icu Node without gb18030 falls through to a
 * lossy but non-throwing decode. */
function decodeConsole(buf) {
  for (const enc of ['utf-8', 'gb18030']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(buf)
    } catch {
      // try the next code page
    }
  }
  return buf.toString('utf8')
}

function playwrightCacheDirs() {
  const dirs = []
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) dirs.push(...process.env.PLAYWRIGHT_BROWSERS_PATH.split(path.delimiter))
  const home = os.homedir()
  if (process.platform === 'darwin') dirs.push(path.join(home, 'Library', 'Caches', 'ms-playwright'))
  else if (process.platform === 'win32') dirs.push(path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright'))
  else {
    dirs.push(path.join(home, '.cache', 'ms-playwright'))
    for (const user of ['root', 'kimi', 'ubuntu', 'sandbox', 'user', 'app']) {
      dirs.push(user === 'root' ? '/root/.cache/ms-playwright' : `/home/${user}/.cache/ms-playwright`)
    }
  }
  return [...new Set(dirs.filter(Boolean))]
}

function playwrightExecutables(cacheDir) {
  let entries = []
  try {
    entries = fs.readdirSync(cacheDir)
  } catch {
    return []
  }
  const rel = {
    darwin: [
      ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
      ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
      ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
      ['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'],
    ],
    win32: [
      ['chrome-headless-shell-win64', 'chrome-headless-shell.exe'],
      ['chrome-win', 'chrome.exe'],
      ['chrome-win64', 'chrome.exe'],
    ],
    linux: [
      ['chrome-headless-shell-linux64', 'chrome-headless-shell'],
      ['chrome-linux', 'headless_shell'],
      ['chrome-linux', 'chrome'],
      ['chrome-linux64', 'chrome'],
    ],
  }[process.platform] || []
  // newest revision first; headless shells before full Chromium builds
  const dirs = entries
    .filter((e) => /^(chromium_headless_shell|chromium)-\d+$/.test(e))
    .sort((a, b) => {
      const shell = (x) => (x.startsWith('chromium_headless_shell') ? 0 : 1)
      const rev = (x) => Number(x.split('-').pop())
      return shell(a) - shell(b) || rev(b) - rev(a)
    })
  const found = []
  for (const d of dirs) {
    for (const parts of rel) {
      const p = path.join(cacheDir, d, ...parts)
      if (isExecutable(p)) found.push(p)
    }
  }
  return found
}

function systemExecutables() {
  const out = []
  if (process.platform === 'darwin') {
    out.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    )
  } else if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)
    for (const root of roots) {
      out.push(
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
      )
    }
    // Canonical install locations from the registry's App Paths: covers
    // shells whose env block lost PROGRAMFILES(X86) & co, and per-user
    // installs that register only under HKCU. reg.exe is addressed by
    // full System32 path (a bare `reg` can resolve to a workspace-local
    // exe), every call is time-bounded (a stalled lookup must not freeze
    // the process — the watchdog cannot fire while execFileSync blocks
    // the event loop), and the output is decoded code-page-aware.
    const regExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
    for (const hive of ['HKLM', 'HKCU']) {
      for (const name of ['msedge.exe', 'chrome.exe']) {
        try {
          const buf = execFileSync(regExe, ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`, '/ve'], { encoding: 'buffer', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
          const m = decodeConsole(buf).match(/REG_SZ\s+(.+\.exe)/i)
          if (m) out.push(m[1].trim())
        } catch {
          // key absent, reg unavailable or timed out
        }
      }
    }
  } else {
    out.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/lib/chromium/chromium',
      '/snap/bin/chromium',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
    )
    for (const cmd of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge']) {
      try {
        const p = execFileSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
        if (p) out.push(p)
      } catch {
        // not on PATH
      }
    }
  }
  return out.filter(isExecutable)
}

export function findBrowser() {
  const explicit = process.env.KIMI_WORD_BROWSER
  if (explicit) {
    if (isExecutable(explicit)) return explicit
    throw new RenderError('E_NO_BROWSER', 4, `KIMI_WORD_BROWSER=${explicit} is not an executable browser`)
  }
  for (const dir of playwrightCacheDirs()) {
    const [first] = playwrightExecutables(dir)
    if (first) return first
  }
  const [sys] = systemExecutables()
  if (sys) return sys
  throw new RenderError(
    'E_NO_BROWSER',
    4,
    'no Chromium-family browser found (Playwright Chromium, Chrome, Edge or Chromium)',
    'Visual QA is unavailable here — do not retry and do not install a browser; say so in one line and deliver on the validation gate.',
  )
}

// ---------- CDP over --remote-debugging-pipe ----------

function launch(executable, userDataDir) {
  const shell = /headless[-_]shell/i.test(path.basename(executable))
  const args = [
    ...(shell ? [] : ['--headless=new']),
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-gpu',
    '--hide-scrollbars',
    '--mute-audio',
    '--password-store=basic',
    '--use-mock-keychain',
    `--window-size=${VIEW_W},${VIEW_H}`,
    ...(typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : []),
    'about:blank',
  ]
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true })
  activeChildren.add(() => child.exitCode === null && child.kill())
  let stderrTail = ''
  child.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000)
  })
  const writer = child.stdio[3]
  const reader = child.stdio[4]
  let nextId = 0
  const pending = new Map()
  const listeners = []
  let buffer = Buffer.alloc(0)
  reader.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    let end
    while ((end = buffer.indexOf(0)) !== -1) {
      const raw = buffer.subarray(0, end).toString('utf8')
      buffer = buffer.subarray(end + 1)
      let msg
      try {
        msg = JSON.parse(raw)
      } catch {
        continue
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`))
        else p.resolve(msg.result)
      } else if (msg.method) {
        for (const l of listeners) l(msg)
      }
    }
  })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  child.on('exit', () => {
    for (const p of pending.values()) p.reject(new Error(`browser exited: ${stderrTail.slice(-400)}`))
    pending.clear()
  })
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject, method })
      writer.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0')
    })
  const on = (fn) => listeners.push(fn)
  const waitFor = (pred, ms, what) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms)
      listeners.push((msg) => {
        if (pred(msg)) {
          clearTimeout(t)
          resolve(msg)
        }
      })
    })
  const close = async () => {
    try {
      await Promise.race([send('Browser.close'), new Promise((r) => setTimeout(r, 2000))])
    } catch {
      // already gone
    }
    if (child.exitCode === null) child.kill()
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))])
  }
  return { send, on, waitFor, close }
}

// ---------- docx facts the audit needs (tiny zip reader, no deps) ----------

/** Text of one zip entry, or null (not found / ZIP64 / unsupported method). */
export function readZipText(buf, name) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return null
  const entries = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  for (let k = 0; k < entries && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28)
    const elen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const lho = buf.readUInt32LE(p + 42)
    if (buf.toString('utf8', p + 46, p + 46 + nlen) === name) {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28)
      const data = buf.subarray(start, start + csize)
      if (method === 0) return data.toString('utf8')
      if (method === 8) return zlib.inflateRawSync(data).toString('utf8')
      return null
    }
    p += 46 + nlen + elen + clen
  }
  return null
}

const SEPARATOR_NOTE = /^(separator|continuationSeparator|continuationNotice)$/

/** Does a notes part hold real notes (anything beyond the separator boilerplate)? null = unknown. */
export function hasRealNotes(xml, tag) {
  if (xml === null) return null
  const re = new RegExp(`<w:${tag}\\b([^>]*)>`, 'g')
  for (const m of xml.matchAll(re)) {
    const type = /w:type="([^"]+)"/.exec(m[1])?.[1]
    if (!type || !SEPARATOR_NOTE.test(type)) return true
  }
  return false
}

/**
 * doc-k flags a notes part as content-loss even when it only carries the
 * separator boilerplate every generator (docx-js, Word) writes — every
 * docx-js document would read "lossy". Drop those findings when the part has
 * no real notes and recompute the verdict; record what was suppressed.
 */
export function adjustAudit(audit, docxBuf) {
  if (!audit) return { audit, suppressed: [] }
  const suppressed = []
  const drop = new Set()
  for (const [part, tag] of [['word/endnotes.xml', 'endnote'], ['word/footnotes.xml', 'footnote']]) {
    const hits = audit.findings.filter((f) => f.part === part && f.category === 'content-loss')
    if (hits.length && hasRealNotes(readZipText(docxBuf, part), tag) === false) {
      hits.forEach((f) => drop.add(f))
      suppressed.push({ part, count: hits.reduce((n, f) => n + f.count, 0), reason: 'only separator notes (no real notes), nothing is lost' })
    }
  }
  if (!drop.size) return { audit, suppressed }
  const findings = audit.findings.filter((f) => !drop.has(f))
  const byCategory = { ...audit.summary.byCategory }
  for (const f of drop) byCategory[f.category] = Math.max(0, (byCategory[f.category] || 0) - f.count)
  const verdict = byCategory['content-loss'] > 0 ? 'lossy'
    : byCategory.degraded > 0 || byCategory['interactivity-loss'] > 0 ? 'degraded'
      : byCategory['metadata-loss'] > 0 ? 'metadata-only' : 'lossless'
  return { audit: { findings, summary: { ...audit.summary, byCategory, verdict } }, suppressed }
}

// ---------- local host page ----------

const HOST_HTML = `<!doctype html><html><head><meta charset="utf-8">
<script type="importmap">{"imports":{"penpal":"/penpal.mjs"}}</script>
<style>html,body{margin:0;background:#fff}#host{width:${VIEW_W}px;height:${VIEW_H}px}</style></head>
<body><div id="host"></div>
<script type="module">
import { createDockEmbed } from '/embed-sdk.js'
window.__dockReady = true
const within = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(what + ' timed out after ' + ms + 'ms')), ms)),
])
window.renderDock = async (embedUrl, timeoutMs) => {
  // fail fast when the embed origin is unreachable (offline / blocked):
  // otherwise the SDK waits for its iframe handshake forever
  await within(fetch(embedUrl, { mode: 'no-cors', cache: 'no-store' }), 8000, 'reaching ' + embedUrl)
  const host = document.getElementById('host')
  host.replaceChildren()
  const embed = await within(createDockEmbed(host, {
    url: embedUrl, editable: false, reviewView: 'final', commentRail: false, sidebar: false, toolbar: false,
  }), timeoutMs, 'doc-k handshake')
  const loaded = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('doc-k did not finish layout in time')), timeoutMs)
    embed.on('load', (meta) => { clearTimeout(t); resolve(meta) })
    embed.on('error', (e) => { clearTimeout(t); reject(new Error('doc-k error: ' + (e && (e.message || e.code) || JSON.stringify(e)))) })
  })
  const buf = await (await fetch('/doc.docx')).arrayBuffer()
  await embed.setDocument({ docxSrc: buf, fileName: 'doc.docx' })
  const meta = await loaded
  const audit = await embed.getDocxAudit()
  window.__embed = embed
  return { pages: meta.pages, audit: audit ? { summary: audit.summary, findings: audit.findings } : null }
}
window.contactSheet = async (files, cols, thumbW) => {
  const imgs = await Promise.all(files.map((f) => new Promise((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('load ' + f)); i.src = '/out/' + f
  })))
  const gap = 16, label = 22
  const thumbH = Math.max(...imgs.map((i) => Math.round(i.height * thumbW / i.width)))
  const rows = Math.ceil(imgs.length / cols)
  const c = document.createElement('canvas')
  c.width = cols * thumbW + (cols + 1) * gap
  c.height = rows * (thumbH + label) + (rows + 1) * gap
  const g = c.getContext('2d')
  g.fillStyle = '#e9e9ec'; g.fillRect(0, 0, c.width, c.height)
  g.font = '14px sans-serif'; g.textBaseline = 'top'
  imgs.forEach((img, k) => {
    const x = gap + (k % cols) * (thumbW + gap), y = gap + Math.floor(k / cols) * (thumbH + label + gap)
    const h = Math.round(img.height * thumbW / img.width)
    g.fillStyle = '#333'; g.fillText('p' + (k + 1), x, y)
    g.drawImage(img, x, y + label, thumbW, h)
    g.strokeStyle = '#999'; g.strokeRect(x + 0.5, y + label + 0.5, thumbW - 1, h - 1)
  })
  return c.toDataURL('image/png').split(',')[1]
}
</script></body></html>`

function startServer(docxPath, outDir) {
  const files = {
    '/': ['text/html; charset=utf-8', () => HOST_HTML],
    '/embed-sdk.js': ['text/javascript; charset=utf-8', () => fs.readFileSync(path.join(VENDOR, 'embed-sdk.js'))],
    '/penpal.mjs': ['text/javascript; charset=utf-8', () => fs.readFileSync(path.join(VENDOR, 'penpal.mjs'))],
    '/doc.docx': ['application/octet-stream', () => fs.readFileSync(docxPath)],
  }
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0])
    try {
      if (files[url]) {
        const [type, body] = files[url]
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
        res.end(body())
        return
      }
      if (url.startsWith('/out/') && /^[\w.-]+\.png$/.test(url.slice(5))) {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.end(fs.readFileSync(path.join(outDir, url.slice(5))))
        return
      }
    } catch {
      // fall through to 404
    }
    res.writeHead(404)
    res.end()
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

// ---------- render ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function evaluate(cdp, sessionId, expression, extra = {}) {
  const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...extra }, sessionId)
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    throw new Error(d.exception?.description || d.exception?.value || d.text || 'evaluation failed')
  }
  return r.result.value
}

const PAGE_PROBE = (idx) => `(async () => {
  const p = document.querySelector('.dock-page[data-page-idx="${idx}"]')
  if (!p) return null
  p.scrollIntoView({ block: 'start' })
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  await Promise.all([...p.querySelectorAll('img')].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 3000) })))
  const r = p.getBoundingClientRect()
  return {
    x: r.left, y: r.top, width: r.width, height: r.height,
    text: (p.innerText || '').replace(/\\s+/g, '').length,
    media: p.querySelectorAll('img, canvas, svg image').length,
    charts: p.querySelectorAll('svg').length,
  }
})()`

async function render(docxPath, outDir) {
  const t0 = Date.now()
  const browser = findBrowser()
  fs.mkdirSync(outDir, { recursive: true })
  for (const f of fs.readdirSync(outDir)) {
    if (/^page-\d+\.png$|^contact-sheet\.png$|^report\.json$/.test(f)) fs.rmSync(path.join(outDir, f))
  }
  const server = await startServer(docxPath, outDir)
  const hostUrl = `http://127.0.0.1:${server.address().port}/`
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-word-dock-'))
  const cdp = launch(browser, userDataDir)
  // out-of-process iframes attach before they navigate (url still empty), so
  // keep every iframe session and ask each one where it is later
  const iframeSessions = []
  cdp.on((msg) => {
    if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
      iframeSessions.push(msg.params.sessionId)
    }
  })
  try {
    // our own tab: the startup about:blank tab is not reliably there yet
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId: S } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
    await cdp.send('Page.enable', {}, S)
    await cdp.send('Runtime.enable', {}, S)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: VIEW_W, height: VIEW_H, deviceScaleFactor: 1, mobile: false }, S)
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, S)
    const loaded = cdp.waitFor((m) => m.method === 'Page.loadEventFired' && m.sessionId === S, 20000, 'host page load')
    await cdp.send('Page.navigate', { url: hostUrl }, S)
    await loaded
    for (let i = 0; i < 50 && !(await evaluate(cdp, S, 'window.__dockReady === true')); i++) await sleep(100)

    let result = null
    let embedUrl = null
    const failures = []
    for (const url of EMBED_URLS) {
      try {
        result = await evaluate(cdp, S, `window.renderDock(${JSON.stringify(url)}, ${LOAD_TIMEOUT_MS})`)
        embedUrl = url
        break
      } catch (e) {
        failures.push(`${url}: ${e.message}`)
      }
    }
    if (!result) {
      throw new RenderError('E_EMBED_UNREACHABLE', 5, `doc-k embed page could not render the document (${failures.join(' | ')})`,
        'Visual QA is unavailable here (network or doc-k) — do not retry; say so in one line and deliver on the validation gate.')
    }
    // Evaluate inside the doc-k iframe. With site isolation it is an
    // out-of-process frame with its own CDP session; headless shells keep it
    // in-process, where an isolated world on the main session reaches it.
    let inFrame = null
    for (let i = 0; i < 20 && !inFrame; i++) {
      let F = null
      for (const sid of iframeSessions) {
        const href = await evaluate(cdp, sid, 'location.href').catch(() => '')
        if (String(href).includes('/pages/dock/embed')) {
          F = sid
          break
        }
      }
      if (F) {
        await cdp.send('Runtime.enable', {}, F)
        inFrame = (expr) => evaluate(cdp, F, expr)
        break
      }
      const { frameTree } = await cdp.send('Page.getFrameTree', {}, S)
      const walk = (n) => (n.frame.url.includes('/pages/dock/embed') ? n.frame : (n.childFrames || []).map(walk).find(Boolean))
      const frame = walk(frameTree)
      if (frame) {
        const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'kimi-word-qa' }, S)
        inFrame = (expr) => evaluate(cdp, S, expr, { contextId: executionContextId })
        break
      }
      await sleep(100)
    }
    if (!inFrame) throw new Error('could not reach the doc-k frame')

    const total = result.pages
    const count = Math.min(total, MAX_PAGES)
    const pages = []
    for (let k = 0; k < count; k++) {
      const probe = await inFrame(PAGE_PROBE(k))
      if (!probe) break
      const clip = {
        x: Math.max(0, probe.x),
        y: Math.max(0, probe.y),
        width: Math.min(probe.width, VIEW_W - Math.max(0, probe.x)),
        height: Math.min(probe.height, VIEW_H - Math.max(0, probe.y)),
        scale: 1,
      }
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip }, S)
      const file = `page-${String(k + 1).padStart(2, '0')}.png`
      fs.writeFileSync(path.join(outDir, file), Buffer.from(shot.data, 'base64'))
      pages.push({
        page: k + 1,
        file,
        textChars: probe.text,
        media: probe.media + probe.charts,
        nearBlank: probe.text < 30 && probe.media + probe.charts === 0,
        clipped: probe.height > VIEW_H,
      })
    }
    const cols = Math.min(SHEET_COLS, pages.length)
    const thumbW = pages.length === 1 ? 720 : pages.length === 2 ? 560 : pages.length <= 4 ? 420 : SHEET_THUMB_W
    const sheet = await evaluate(cdp, S, `window.contactSheet(${JSON.stringify(pages.map((p) => p.file))}, ${cols}, ${thumbW})`)
    fs.writeFileSync(path.join(outDir, 'contact-sheet.png'), Buffer.from(sheet, 'base64'))

    const { audit, suppressed } = adjustAudit(result.audit, fs.readFileSync(docxPath))
    const report = {
      file: path.resolve(docxPath),
      engine: `doc-k ${embedUrl} (final view)`,
      browser,
      pages: total,
      rendered: pages.length,
      ms: Date.now() - t0,
      nearBlankPages: pages.filter((p) => p.nearBlank).map((p) => p.page),
      fidelity: audit
        ? {
            verdict: audit.summary.verdict,
            byCategory: audit.summary.byCategory,
            // the reader-relevant losses first; metadata-only findings are noise here
            suppressed,
            findings: audit.findings
              .filter((f) => f.category !== 'metadata-loss')
              .sort((a, b) => ['high', 'medium', 'low', 'review'].indexOf(a.severity) - ['high', 'medium', 'low', 'review'].indexOf(b.severity))
              .slice(0, 20)
              .map((f) => ({ category: f.category, severity: f.severity, part: f.part, element: f.element, count: f.count, note: f.note })),
          }
        : null,
      contactSheet: 'contact-sheet.png',
      pageFiles: pages,
    }
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2))
    return report
  } finally {
    await cdp.close()
    server.close()
    // Windows: Chrome's helper processes can outlive the killed parent and
    // keep the profile locked — a failed cleanup must never turn a
    // successful render into exit 6. A few patient retries, then the dir
    // is left for the OS to sweep.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true })
        break
      } catch (e) {
        if (attempt === 3) {
          cleanupNote = `note: browser profile dir ${userDataDir} is still locked (${e.code || e.message}) — left for the OS to sweep; the render is unaffected\n`
        } else {
          await new Promise((r) => setTimeout(r, 400))
        }
      }
    }
  }
}

function summarize(report, outDir) {
  const lines = []
  lines.push(`dock render OK: ${report.pages} page(s), ${report.rendered} rendered, ${(report.ms / 1000).toFixed(1)}s — ${report.engine}`)
  if (report.rendered < report.pages) lines.push(`  only the first ${report.rendered} pages were rendered (KIMI_DOCK_RENDER_MAX_PAGES)`)
  if (report.fidelity) {
    const c = report.fidelity.byCategory
    lines.push(`  fidelity: ${report.fidelity.verdict} (content-loss ${c['content-loss']}, degraded ${c.degraded}, interactivity-loss ${c['interactivity-loss']}, metadata-loss ${c['metadata-loss']})`)
    for (const f of report.fidelity.findings.filter((x) => x.category === 'content-loss' || x.severity === 'high').slice(0, 8)) {
      lines.push(`    ${f.category}/${f.severity} ${f.element || f.part} x${f.count}${f.note ? ' — ' + f.note : ''}`)
    }
  }
  lines.push(`  near-blank pages: ${report.nearBlankPages.length ? report.nearBlankPages.join(', ') : 'none'}`)
  lines.push(`  contact sheet (read this first): ${path.join(outDir, 'contact-sheet.png')}`)
  lines.push(`  pages: ${path.join(outDir, 'page-NN.png')}   report: ${path.join(outDir, 'report.json')}`)
  return lines.join('\n')
}

async function main() {
  const [docx, out] = process.argv.slice(2)
  if (!docx || !out || process.argv.length !== 4) {
    process.stderr.write('usage: node dock_render.mjs <file.docx> <out-dir>\n')
    process.exit(2)
  }
  if (!fs.existsSync(docx)) {
    process.stderr.write(`E_RENDER_FAILED: file not found: ${docx}\n`)
    process.exit(6)
  }
  // hard ceiling: whatever hangs (browser, network, doc-k), the gate returns
  const ceiling = LOAD_TIMEOUT_MS * 2 + 60000
  const watchdog = setTimeout(() => {
    process.stderr.write(`E_RENDER_FAILED: render did not finish within ${Math.round(ceiling / 1000)}s\n`)
    process.stderr.write('Visual QA is unavailable here — do not retry; say so in one line and deliver on the validation gate.\n')
    for (const kill of activeChildren) kill()
    process.exit(6)
  }, ceiling)
  watchdog.unref()
  try {
    const report = await render(docx, path.resolve(out))
    process.stdout.write(summarize(report, path.resolve(out)) + '\n')
    if (cleanupNote) process.stderr.write(cleanupNote)
  } catch (e) {
    const err = e instanceof RenderError ? e
      : new RenderError('E_RENDER_FAILED', 6, e.message, 'Visual QA is unavailable here — do not retry; say so in one line and deliver on the validation gate.')
    process.stderr.write(`${err.code}: ${err.message}\n`)
    if (err.hint) process.stderr.write(`${err.hint}\n`)
    if (cleanupNote) process.stderr.write(cleanupNote)
    process.exit(err.exit)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
