import WebSocket from 'ws';

export async function targets(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid debugging port');
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw Error('Developer tools debugging endpoint unavailable');
  const list = await res.json();
  if (!Array.isArray(list)) throw Error('Invalid debugging response');
  return list;
}

export class CDP {
  constructor(url, timeout = 3000) {
    const u = new URL(url);
    if (u.protocol !== 'ws:' || u.hostname !== '127.0.0.1') throw Error('Debugging connection must be loopback');
    this.url = url; this.timeout = timeout; this.pending = new Map(); this.id = 0; this.closed = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = this.ws = new WebSocket(this.url, { perMessageDeflate: false, maxPayload: 16 * 1024 * 1024 });
      const timer = setTimeout(() => { ws.terminate(); reject(Error('Debugging connection timed out')); }, this.timeout);
      ws.once('open', () => { clearTimeout(timer); resolve(); });
      ws.on('error', () => { clearTimeout(timer); reject(Error('Debugging connection failed')); this.fail(); });
      ws.on('close', () => { clearTimeout(timer); reject(Error('Debugging connection closed')); this.fail(); });
      ws.on('message', data => this.parseMessage(data));
    });
  }
  parseMessage(data) {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if(!msg||typeof msg!=='object'||Array.isArray(msg))return;
    const p = this.pending.get(msg.id);
    if (p) {
      clearTimeout(p.timer); this.pending.delete(msg.id);
      msg.error ? p.reject(Error(`Debugging command failed: ${p.method}`)) : p.resolve(msg.result);
      return;
    }
  }
  send(method, params = {}, { timeout = this.timeout } = {}) {
    if (this.closed || this.ws?.readyState !== WebSocket.OPEN) return Promise.reject(Error('Debugging connection closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error(`Debugging command timed out: ${method}`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      const failure = () => {
        if (!this.pending.has(id)) return;
        clearTimeout(timer); this.pending.delete(id); reject(Error('Debugging send failed'));
      };
      try { this.ws.send(JSON.stringify({ id, method, params }), error => { if (error) failure(); }); }
      catch { failure(); }
    });
  }
  fail() {
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Error('Debugging connection closed')); }
    this.pending.clear();
  }
  close() { this.fail(); this.ws?.terminate(); }
}

export async function evaluate(client, expression) {
  const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    // Preserve only our qualified adapter failures. Never expose arbitrary
    // runtime messages, source paths or debugger stacks in the viewer.
    const firstLine=r.exceptionDetails.exception?.description?.split('\n')[0];
    const known = {
      'Error: Simulator unavailable': 'simulator-not-ready',
      'Error: Simulator page unavailable': 'simulator-page-not-ready',
      'Error: Simulator obscured': 'simulator-obscured',
      'Error: Simulator tabBar obscured': 'simulator-obscured',
      'Error: Simulator geometry unavailable': 'simulator-geometry-unavailable',
    };
    if (known[firstLine])
      throw Object.assign(Error(firstLine.slice(7)),{reasonCode:known[firstLine]});
    throw Error('Developer tools runtime evaluation failed');
  }
  return r.result?.value;
}
