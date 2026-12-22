import { SearchAttemptError, readJsonRecord, throwForStatus, uniqueResults } from '../http';
import type { EngineAdapter } from '../types';

const EXA_URL = 'https://api.exa.ai/search';

export const searchExa: EngineAdapter = async (query, { signal, fetchImpl, apiKey }) => {
  if (apiKey === undefined || apiKey.length === 0) throw new SearchAttemptError('exa', 'auth');
  const response = await fetchImpl(EXA_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({ query, type: 'auto', numResults: 10 }),
    signal,
    redirect: 'manual',
  });
  throwForStatus('exa', response.status);
  const data = await readJsonRecord(response, 'exa');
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
      snippet: typeof record['summary'] === 'string' ? record['summary'] : '',
    });
  }
  return uniqueResults(results);
};
