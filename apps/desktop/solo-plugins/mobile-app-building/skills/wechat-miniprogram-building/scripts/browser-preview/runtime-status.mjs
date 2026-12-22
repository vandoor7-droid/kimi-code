// A live pageframe can remain blank when the IDE's logic-layer bootstrap fails.
// Inspect only appservice targets belonging to the visible page's runtime.
// Do not infer failure from an empty page: that can be valid app content.
function hasBootstrapError(node) {
  if (node?.nodeType === 3 && node.nodeValue?.trim() === 'something wrong in electron appservice') return true;
  return Boolean(node?.contentDocument && hasBootstrapError(node.contentDocument))
    || (node?.children || []).some(hasBootstrapError);
}

export async function checkRuntime(list, pageUrl, connect) {
  const origin = new URL(pageUrl).origin;
  const services = list.filter(target => {
    try {
      const url = new URL(target.url);
      return url.origin === origin && url.pathname.startsWith('/appservice/');
    } catch { return false; }
  });
  for (const target of services) {
    const client = await connect(target);
    // DOM includes the appservice iframe even when the main world's document
    // has been replaced by the IDE's isolated-context proxy.
    const {root} = await client.send('DOM.getDocument', {depth: 6, pierce: true});
    if (hasBootstrapError(root)) throw Object.assign(
      Error('Developer Tools logic layer failed to start; resolve the IDE error before previewing'),
      {reasonCode: 'simulator-runtime-error', stage: 'runtime'},
    );
  }
}
