import { SearchAttemptError, readJsonRecord, throwForStatus, uniqueResults } from '../http';
import type { EngineAdapter } from '../types';

const ANYSEARCH_URL = 'https://api.anysearch.com/v1/search';

export const searchAnysearch: EngineAdapter = async (query, { signal, fetchImpl }) => {
  const response = await fetchImpl(ANYSEARCH_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, max_results: 10 }),
    signal,
    redirect: 'manual',
  });
  throwForStatus('anysearch', response.status);
  const data = await readJsonRecord(response, 'anysearch');
  if (data['code'] !== 0) throw new SearchAttemptError('anysearch', 'invalid_response');
  const payload = data['data'];
  if (typeof payload !== 'object' || payload === null) return [];
  const raw = (payload as Record<string, unknown>)['results'];
  if (!Array.isArray(raw)) return [];
  const results = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record['url'] !== 'string') continue;
    results.push({
      title: typeof record['title'] === 'string' ? record['title'] : '',
      url: record['url'],
      snippet: typeof record['snippet'] === 'string' ? record['snippet'].slice(0, 300) : '',
    });
  }
  return uniqueResults(results);
};
