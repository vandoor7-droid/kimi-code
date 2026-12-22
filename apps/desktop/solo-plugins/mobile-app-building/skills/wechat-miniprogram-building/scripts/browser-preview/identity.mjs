import { realpathSync } from 'node:fs';

export function projectRoot(list, project) {
  const found = list.filter(t => {
    try {
      const raw = new URL(t.url).searchParams.get('projectpath');
      return t.type === 'page' && raw && realpathSync(raw) === project;
    } catch { return false; }
  });
  if (found.length !== 1) throw Object.assign(
    Error('Expected exactly one developer tools window for this project'),
    {reasonCode:found.length ? 'project-window-ambiguous' : 'project-not-open'},
  );
  return found[0];
}

export function runtimeOrigin(webviews) {
  const found = new Set(webviews.flatMap(src => {
    try {
      const u = new URL(src);
      return u.protocol === 'http:' && u.hostname === '127.0.0.1' && /^\/(?:__pageframe__|appservice)\//.test(u.pathname) ? [u.origin] : [];
    } catch { return []; }
  }));
  if (found.size !== 1) throw Error('Project simulator runtime is unavailable or ambiguous');
  return [...found][0];
}

export function runtimeTargets(list, origin) {
  return list.filter(t => { try { return new URL(t.url).origin === origin; } catch { return false; } });
}

export function routeTarget(list, route) {
  if (typeof route !== 'string' || !route || route.includes('..')) throw Error('Current mini-program page unavailable');
  const found = list.filter(t => {
    try { return decodeURIComponent(new URL(t.url).pathname) === `/__pageframe__/${route}`; } catch { return false; }
  });
  if (found.length !== 1) throw Error('Current mini-program rendering page unavailable or ambiguous');
  return found[0];
}
