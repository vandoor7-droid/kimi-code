// Runs in the bound IDE host. Keep page identity independent of overlaid UI.
// No wx API interception, callbacks, framework state or per-control selectors.
export function simulatorSurface(request, doc = document, scope = window) {
  const key = Symbol.for('kimi.preview.hostGestures');
  const store = scope[key];
  const emit = (node, type, point, buttons) => node.dispatchEvent(
    type.startsWith('pointer')
      ? new scope.PointerEvent(type, {bubbles:true, cancelable:true, composed:true,
        pointerId:1, pointerType:'mouse', isPrimary:true, button:0, buttons,
        clientX:point.x, clientY:point.y})
      : new scope.MouseEvent(type, {bubbles:true, cancelable:true, composed:true,
        view:scope, button:0, buttons, clientX:point.x, clientY:point.y}),
  );
  const release = () => {
    const held = store?.get(request.session);
    store?.delete(request.session);
    if (held) {
      // Release only the original node: never hit-test a new project/layer.
      emit(held.node, 'pointercancel', held.point, 0);
      emit(held.node, 'mouseup', held.point, 0);
    }
  };
  if (request.action === 'cancel') { release(); return {stage:'gestureCancelled'}; }
  const sims = [...doc.querySelectorAll('.simulator')].filter(e =>
    e.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}));
  if (sims.length !== 1) throw Error('Simulator unavailable');
  const sim = sims[0], s = sim.getBoundingClientRect();
  const rect = r => ({x:r.x, y:r.y, width:r.width, height:r.height});
  if (s.width < 100 || s.height < 100 || s.x < 0 || s.y < 0 ||
      s.right > scope.innerWidth + 1 || s.bottom > scope.innerHeight + 1)
    throw Error('Simulator geometry unavailable');
  const views = [...sim.querySelectorAll('webview')].filter(v => {
    try { const u = new URL(v.src); return u.protocol === 'http:' &&
      u.hostname === '127.0.0.1' && u.pathname.startsWith('/__pageframe__/') &&
      v.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}); } catch { return false; }
  });
  // elementsFromPoint retains the page below a modal. Hidden retained pages
  // and the appservice webview cannot become the active rendering target.
  const view = doc.elementsFromPoint(s.x+s.width/2, s.y+s.height/2).find(e => views.includes(e));
  const webContentsId = view && typeof view.getWebContentsId === 'function' ? view.getWebContentsId() : null;
  if (!view || view.isLoading() || !Number.isInteger(webContentsId) ||
      (request.url && view.src !== request.url) ||
      (request.webContentsId !== undefined && webContentsId !== request.webContentsId))
    throw Error('Simulator page unavailable');
  const g = view.getBoundingClientRect();
  if (g.width < 1 || g.height < 1 || g.x < s.x-1 || g.y < s.y-1 ||
      g.right > s.right+1 || g.bottom > s.bottom+1) throw Error('Simulator geometry unavailable');
  // An IDE dialog outside the simulator cannot masquerade as app pixels.
  for (const [x,y] of [[.5,.5],[.1,.1],[.9,.1],[.1,.9],[.9,.9]]) {
    if (!sim.contains(doc.elementFromPoint(s.x+s.width*x,s.y+s.height*y)))
      throw Error('Simulator obscured');
  }
  const geometry = {url:view.src, webContentsId, sim:rect(s), guest:rect(g),
    shellViewport:{width:scope.innerWidth,height:scope.innerHeight}};
  if (!request.action || request.action === 'geometry') return geometry;
  const signature = JSON.stringify(geometry);
  if (request.expected && request.expected !== signature) { release(); return {stage:'geometryChanged'}; }
  if (request.action === 'focus') {
    const node = doc.activeElement;
    if (node === view) return {route:doc.elementFromPoint(g.x+g.width/2,g.y+g.height/2) === view ? 'guest' : 'unavailable'};
    if (!node || !sim.contains(node) || node.closest('[data-simulator-mask]') ||
        !node.matches('input,textarea,[contenteditable="true"]') ||
        !node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return {route:'unavailable'};
    const r = node.getBoundingClientRect();
    if (!node.contains(doc.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) return {route:'unavailable'};
    return {route:'host'};
  }
  const p = request.point;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < s.x || p.y < s.y ||
      p.x >= s.right || p.y >= s.bottom) { release(); return {route:'unavailable'}; }
  const node = doc.elementFromPoint(p.x,p.y);
  const route = !node || !sim.contains(node) || node.closest('[data-simulator-mask]')
    ? 'unavailable' : node === view ? 'guest' : node.closest('webview') ? 'unavailable' : 'host';
  if (request.action === 'route') return {route};
  if (route !== 'host') { release(); return {stage:'gestureCancelled'}; }
  // The host branch diverging from the page is the gesture's layer. A newly
  // displayed layer must not receive the remainder of an earlier gesture.
  let layer = node;
  while (layer.parentElement && layer.parentElement !== sim && !layer.parentElement.contains(view))
    layer = layer.parentElement;
  if (request.action === 'begin') {
    release();
    const sessions = scope[key] ||= new Map();
    const held = {node, layer, view, signature, point:p, origin:p, moved:false};
    sessions.set(request.session,held);
    const pointerDefault = emit(node,'pointerdown',p,1);
    const mouseDefault = emit(node,'mousedown',p,1);
    if (pointerDefault && mouseDefault) {
      const editable = node.closest('input,textarea,[contenteditable="true"]');
      if (editable && sim.contains(editable)) editable.focus({preventScroll:true});
    }
    return {stage:'protocolAcknowledged'};
  }
  const held = store?.get(request.session);
  if (!held || !held.node.isConnected || !held.layer.isConnected || held.view !== view ||
      held.signature !== signature || !held.layer.contains(node)) {
    release(); return {stage:'gestureCancelled'};
  }
  held.point=p;
  held.moved ||= Math.hypot(p.x-held.origin.x,p.y-held.origin.y)>6;
  if (request.action === 'move') {
    emit(node,'pointermove',p,1); emit(node,'mousemove',p,1);
  } else if (request.action === 'end') {
    store.delete(request.session);
    emit(node,'pointerup',p,0); emit(node,'mouseup',p,0);
    if (!held.moved && held.node.isConnected) {
      let target=held.node;
      while (target && !target.contains(node)) target=target.parentElement;
      if (target && held.layer.contains(target)) emit(target,'click',p,0);
    }
  }
  return {stage:'protocolAcknowledged'};
}
