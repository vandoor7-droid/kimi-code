import {
  SEARCH_USER_AGENT,
  extractDuckDuckGoUrl,
  normalizeResultUrl,
  stripHtml,
  throwForStatus,
  uniqueResults,
} from '../http';
import type { EngineAdapter } from '../types';

const DDG_LITE_URL = 'https://lite.duckduckgo.com/lite/';

export const searchDuckDuckGoLite: EngineAdapter = async (query, { signal, fetchImpl }) => {
  const params = new URLSearchParams({ q: query, adlt: '-1' });
  const response = await fetchImpl(`${DDG_LITE_URL}?${params.toString()}`, {
    method: 'GET',
    headers: { 'user-agent': SEARCH_USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal,
    redirect: 'manual',
  });
  throwForStatus('ddg-lite', response.status);
  const html = await response.text();
  const links = html.match(/<a[^>]*class=['"]result-link['"][^>]*>[\s\S]*?<\/a>/g) ?? [];
  const snippets = html.match(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g) ?? [];
  const results = [];
  for (let index = 0; index < links.length; index += 1) {
    const tag = links[index];
    if (tag === undefined) continue;
    const href = tag.match(/href="([^"]*)"/)?.[1];
    if (href === undefined) continue;
    const url = normalizeResultUrl(extractDuckDuckGoUrl(href) ?? '');
    if (url === undefined) continue;
    const title = tag.match(/class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '';
    const snippet = snippets[index]?.match(/class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/)?.[1] ?? '';
    results.push({ title: stripHtml(title), url, snippet: stripHtml(snippet) });
  }
  return uniqueResults(results);
};
