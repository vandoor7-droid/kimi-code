import {
  SEARCH_USER_AGENT,
  extractDuckDuckGoUrl,
  normalizeResultUrl,
  stripHtml,
  throwForStatus,
  uniqueResults,
} from '../http';
import type { EngineAdapter } from '../types';

const DDG_HTML_URL = 'https://html.duckduckgo.com/html/';

export const searchDuckDuckGo: EngineAdapter = async (query, { signal, fetchImpl }) => {
  const params = new URLSearchParams({ q: query, adlt: '-1' });
  const response = await fetchImpl(`${DDG_HTML_URL}?${params.toString()}`, {
    method: 'GET',
    headers: { 'user-agent': SEARCH_USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal,
    redirect: 'manual',
  });
  throwForStatus('ddg', response.status);
  const html = await response.text();
  const blocks = html.match(/<div class="result results_links[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/g) ?? [];
  const results = [];
  for (const block of blocks) {
    const href = block.match(/<a[^>]*class="result__a"[^>]*href="([^"]*)"/)?.[1];
    if (href === undefined) continue;
    const url = normalizeResultUrl(extractDuckDuckGoUrl(href) ?? '');
    if (url === undefined) continue;
    const title = block.match(/<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '';
    const snippet = block.match(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '';
    results.push({ title: stripHtml(title), url, snippet: stripHtml(snippet) });
  }
  return uniqueResults(results);
};
