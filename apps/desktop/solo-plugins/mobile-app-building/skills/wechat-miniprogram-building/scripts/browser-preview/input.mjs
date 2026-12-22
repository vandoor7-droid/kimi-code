export const editingKeys = new Set(['Backspace','Delete','Enter','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End']);
export function validInput(m) {
  if (!m || typeof m !== 'object') return false;
  if (m.type === 'cancel') return true;
  if (m.type === 'text') return typeof m.text === 'string' && m.text.length <= 1024;
  if (m.type === 'key') return editingKeys.has(m.key) && (m.shift === undefined || typeof m.shift === 'boolean');
  if (!['begin','move','end','wheel'].includes(m.type)) return false;
  if (![m.x,m.y].every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) return false;
  return m.type !== 'wheel' || [m.dx,m.dy].every(v => Number.isFinite(v) && Math.abs(v) <= 2000);
}

export class InputQueue {
  constructor(backend) { this.backend = backend; this.pending = []; this.worker = null; this.closed = false; }
  push(msg) {
    if (this.closed || !validInput(msg)) return Promise.reject(Error('Input unavailable or invalid'));
    if (this.pending.length + (this.worker ? 1 : 0) >= 32) {
      if (!['end', 'cancel'].includes(msg.type)) return Promise.reject(Error('Input queue full'));
      // Release must survive backpressure without opening an unbounded queue.
      // Prefer dropping an unapplied move. Consecutive releases can share one
      // queued operation, with cancellation taking precedence over a tap end.
      let index = this.pending.findLastIndex(item => item.msg.type === 'move');
      if (index < 0 && ['end', 'cancel'].includes(this.pending.at(-1)?.msg.type)) {
        const last = this.pending.at(-1);
        if (msg.type === 'cancel') last.msg = msg;
        return last.promise;
      }
      if (index < 0) index = this.pending.length - 1;
      this.pending.splice(index, 1)[0].reject(Error('Queued input dropped to release gesture'));
    }
    const item = { msg };
    item.promise = new Promise((resolve, reject) => Object.assign(item, { resolve, reject }));
    this.pending.push(item);
    this.start();
    return item.promise;
  }
  start() {
    if (this.worker || this.closed || !this.pending.length) return;
    this.worker = this.drain().finally(() => { this.worker = null; this.start(); });
  }
  async drain() {
    while (!this.closed && this.pending.length) {
      const item = this.pending.shift();
      try { item.resolve(await this.backend.input(item.msg)); }
      catch (error) { item.reject(error); }
    }
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const item of this.pending.splice(0)) item.reject(Error('Input disconnected'));
    return this.closing = (async () => {
      await this.worker;
      if (this.backend.cancelSafely) await this.backend.cancelSafely();
      else await this.backend.cancel();
    })();
  }
}
