import {
  SEARCH_USER_AGENT,
  stripHtml,
  throwForStatus,
  uniqueResults,
} from '../http';
import type { EngineAdapter } from '../types';

const BING_URL = 'https://www.bing.com/search';
const BING_REDIRECT_HOSTS = new Set(['www.bing.com', 'cn.bing.com', 'bing.com']);

function extractBingUrl(href: string): string {
  const decoded = href.replace(/&amp;/g, '&');
  if (!/^https?:\/\/(www\.)?bing\.com\/ck\/a/i.test(decoded)) return decoded;
  try {
    const u = new URL(decoded).searchParams.get('u');
    if (u === null) return decoded;
    const encoded = u.startsWith('a1') ? u.slice(2) : u;
    const padding = '='.repeat((4 - (encoded.length % 4)) % 4);
    const value = Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/') + padding, 'base64').toString('utf8');
    return /^https?:\/\//i.test(value) ? value : decoded;
  } catch {
    return decoded;
  }
}

export const searchBing: EngineAdapter = async (query, { signal, fetchImpl }) => {
  const params = new URLSearchParams({ q: query, adlt: 'off' });
  let url = `${BING_URL}?${params.toString()}`;
  let response = await fetchImpl(url, {
    method: 'GET',
    headers: { 'user-agent': SEARCH_USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal,
    redirect: 'manual',
  });
  for (let hop = 0; hop < 3; hop += 1) {
    const location = response.headers.get('location');
    if (location === null || ![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = new URL(location, url);
    if (next.protocol !== 'https:' || !BING_REDIRECT_HOSTS.has(next.hostname)) break;
    url = next.toString();
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { 'user-agent': SEARCH_USER_AGENT, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
      signal,
      redirect: 'manual',
    });
  }
  throwForStatus('bing', response.status);
  const html = await response.text();
  const blocks = html.match(/<li class="b_algo"[\s\S]*?<\/li>/g) ?? [];
  const results = [];
  for (const block of blocks) {
    const href = block.match(/<a[^>]*href="(https?:\/\/[^"]+)"/)?.[1];
    if (href === undefined) continue;
    const title = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/)?.[1] ?? '';
    const snippet = block.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? '';
    results.push({ title: stripHtml(title), url: extractBingUrl(href), snippet: stripHtml(snippet) });
  }
  return uniqueResults(results);
};
