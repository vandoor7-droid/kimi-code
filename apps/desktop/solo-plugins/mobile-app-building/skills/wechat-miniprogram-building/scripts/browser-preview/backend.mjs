import { realpathSync } from 'node:fs';
import { CDP, targets, evaluate } from './cdp.mjs';
import { projectRoot, runtimeOrigin, runtimeTargets, routeTarget } from './identity.mjs';

export class Backend {
  constructor(project, port) { this.project = realpathSync(project); this.port = port; this.closed = false; this.clients = new Map(); }
  async connect(target) {
    if(this.closed)throw Error('Preview stopped');
    let c = this.clients.get(target.id);
    if (c?.closed) { this.clients.delete(target.id); c = null; }
    if (!c) { c = new CDP(target.webSocketDebuggerUrl); await c.connect(); if(this.closed){c.close();throw Error('Preview stopped');} this.clients.set(target.id, c); }
    return c;
  }
  async refresh() {
    if (!this.refreshing) this.refreshing = this.refreshOnce().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async refreshOnce() {
    if (this.closed) throw Error('Preview stopped');
    const list = await targets(this.port);
    const root = projectRoot(list, this.project);
    const rootClient = await this.connect(root);
    const srcs = await evaluate(rootClient, "Array.from(document.querySelectorAll('webview')).map(v=>v.src || v.getAttribute('src'))");
    const scoped = runtimeTargets(list, runtimeOrigin(srcs));
    const services = scoped.filter(t => new URL(t.url).pathname.startsWith('/appservice/') && t.title === '小程序逻辑层');
    let routes;
    for (const service of services) {
      const c = await this.connect(service);
      const value = await evaluate(c, "typeof getCurrentPages === 'function' ? getCurrentPages().map(p=>p.route) : null");
      if (Array.isArray(value) && value.length) {
        if (routes && JSON.stringify(routes) !== JSON.stringify(value)) throw Error('Ambiguous mini-program runtime');
        routes = value;
      }
    }
    const target = routeTarget(scoped, routes?.at(-1));
    if (target.id !== this.target?.id || !this.client || this.client.closed) {
      await this.cancel().catch(() => {});
      const client = await this.connect(target);
      await client.send('Page.enable');
      this.target = target; this.client = client;
    }
    const metrics = await this.client.send('Page.getLayoutMetrics');
    const vp = metrics.cssLayoutViewport || metrics.layoutViewport;
    this.viewport = { width: vp.clientWidth, height: vp.clientHeight };
    const ids = new Set(list.map(t => t.id));
    for (const [id, c] of this.clients) if (!ids.has(id)) { c.close(); this.clients.delete(id); }
  }
  async capture() {
    await this.refresh();
    const r = await this.client.send('Page.captureScreenshot', { format: 'jpeg', quality: 65 });
    return Buffer.from(r.data, 'base64');
  }
  async cancel() {}
  async close() { this.closed = true; try { await this.cancel(); } catch {} for (const c of this.clients.values()) c.close(); this.clients.clear(); }
}
