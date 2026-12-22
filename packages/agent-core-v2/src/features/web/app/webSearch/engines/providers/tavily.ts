import { SearchAttemptError, readJsonRecord, throwForStatus, uniqueResults } from '../http';
import type { EngineAdapter } from '../types';

const TAVILY_URL = 'https://api.tavily.com/search';

export const searchTavily: EngineAdapter = async (query, { signal, fetchImpl, apiKey }) => {
  if (apiKey === undefined || apiKey.length === 0) throw new SearchAttemptError('tavily', 'auth');
  const response = await fetchImpl(TAVILY_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ query, max_results: 10, search_depth: 'basic' }),
    signal,
    redirect: 'manual',
  });
  throwForStatus('tavily', response.status);
  const data = await readJsonRecord(response, 'tavily');
  const raw = data['results'];
  if (!Array.isArray(raw)) return [];
  const results = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record['url'] !== 'string') continue;
    results.push({
      title: typeof record['title'] === 'string' ? record['title'] : '',
      url: record['url'],
      snippet: typeof record['content'] === 'string' ? record['content'].slice(0, 300) : '',
    });
  }
  return uniqueResults(results);
};
