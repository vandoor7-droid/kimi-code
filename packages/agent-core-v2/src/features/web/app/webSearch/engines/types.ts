import type { WebSearchResult } from '#/features/web/tools/web-search/web-search';

export interface EngineSearchContext {
  readonly signal: AbortSignal;
  readonly fetchImpl: typeof fetch;
  readonly apiKey?: string;
}

export type EngineAdapter = (query: string, context: EngineSearchContext) => Promise<WebSearchResult[]>;
