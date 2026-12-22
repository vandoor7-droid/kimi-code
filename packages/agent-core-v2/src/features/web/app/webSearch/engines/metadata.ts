export type WebSearchEngineGroup = 'free' | 'keyed';

export interface WebSearchEngineMetadata {
  readonly id: string;
  readonly label: string;
  readonly group: WebSearchEngineGroup;
  readonly attribute: 'keyless' | 'keyed';
  readonly envVar?: string;
  readonly defaultEnabled: boolean;
}

export const WEB_SEARCH_ENGINES: readonly WebSearchEngineMetadata[] = [
  { id: 'bing', label: 'Bing HTML', group: 'free', attribute: 'keyless', defaultEnabled: true },
  { id: 'ddg', label: 'DuckDuckGo HTML', group: 'free', attribute: 'keyless', defaultEnabled: false },
  { id: 'ddg-lite', label: 'DuckDuckGo Lite', group: 'free', attribute: 'keyless', defaultEnabled: false },
  { id: 'anysearch', label: 'AnySearch (anonymous)', group: 'free', attribute: 'keyless', defaultEnabled: true },
  { id: 'exa', label: 'Exa', group: 'keyed', attribute: 'keyed', envVar: 'EXA_API_KEY', defaultEnabled: false },
  { id: 'tavily', label: 'Tavily', group: 'keyed', attribute: 'keyed', envVar: 'TAVILY_API_KEY', defaultEnabled: false },
];

export const WEB_SEARCH_ENGINE_BY_ID = new Map(WEB_SEARCH_ENGINES.map((engine) => [engine.id, engine]));
