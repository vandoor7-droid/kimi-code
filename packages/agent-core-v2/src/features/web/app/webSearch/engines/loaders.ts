import type { EngineAdapter } from './types';

const LOADERS: Readonly<Record<string, () => Promise<EngineAdapter>>> = {
  bing: async () => (await import('./providers/bing')).searchBing,
  ddg: async () => (await import('./providers/ddg')).searchDuckDuckGo,
  'ddg-lite': async () => (await import('./providers/ddg-lite')).searchDuckDuckGoLite,
  anysearch: async () => (await import('./providers/anysearch')).searchAnysearch,
  exa: async () => (await import('./providers/exa')).searchExa,
  tavily: async () => (await import('./providers/tavily')).searchTavily,
};

export async function loadEngineAdapter(id: string): Promise<EngineAdapter | undefined> {
  const load = LOADERS[id];
  return load === undefined ? undefined : load();
}
