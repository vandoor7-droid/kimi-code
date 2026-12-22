import { execFile } from 'node:child_process'

// A detached viewer belongs to its launcher until an explicit handoff.
export function startupLease(channel, cancel) {
  let handedOff = false, ready = false
  const disconnected = () => { if (!handedOff) cancel() }
  const message = value => { if (ready && value?.type === 'handoff') handedOff = true }
  channel.on('disconnect', disconnected)
  channel.on('message', message)
  return {
    ready() { ready = true },
    dispose() { channel.off('disconnect', disconnected); channel.off('message', message) },
  }
}

export function waitForExit(child, timeout = 20000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const exited = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { child.off('exit', exited); reject(new Error('Preview cleanup did not finish; session resources retained')) }, timeout)
    child.once('exit', exited)
  })
}

// The helper watches this pipe. Cooperative cleanup settles after helper exit;
// an expired grace instead reports an explicit, bounded cleanup failure.
export function nativeOperation(command, args, env, timeout, cleanupGraceMs = 30_000) {
  const grace = Number.isFinite(cleanupGraceMs) && cleanupGraceMs > 0 ? cleanupGraceMs : 30_000
  let child, timer, cleanupTimer, rejectDone
  let cancelled = false, forced = false, settled = false
  const finishCleanupFailure = () => {
    if (settled) return
    settled = true
    clearTimeout(timer); clearTimeout(cleanupTimer)
    rejectDone(Object.assign(new Error('Native fallback cleanup incomplete'), { code: 'NATIVE_FALLBACK_CLEANUP_INCOMPLETE' }))
  }
  const cancel = () => {
    if (cancelled || settled) return
    cancelled = true
    child?.stdin?.end()
    cleanupTimer ??= setTimeout(() => {
      if (settled) return
      forced = true
      try { child.kill('SIGKILL') } catch {}
      child.stdin?.destroy()
      child.stdout?.destroy()
      child.stderr?.destroy()
      finishCleanupFailure()
    }, grace)
  }
  const done = new Promise((resolve, reject) => {
    rejectDone = reject
    child = execFile(command, args, { env, maxBuffer: 2 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (settled) return
      clearTimeout(timer); clearTimeout(cleanupTimer)
      if (forced) { finishCleanupFailure(); return }
      settled = true
      if (cancelled) reject(new Error('Native fallback cancelled'))
      else if (error) reject(new Error((stderr || error.message).trim()))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => {})
    timer = setTimeout(cancel, timeout)
  })
  return { done, cancel }
}
