import type { WebSearchResult } from '#/features/web/tools/web-search/web-search';

export type SearchFailureKind =
  | 'auth'
  | 'rate_limited'
  | 'http'
  | 'network'
  | 'invalid_response'
  | 'timeout';

export class SearchAttemptError extends Error {
  constructor(
    readonly engineId: string,
    readonly kind: SearchFailureKind,
    readonly status?: number,
  ) {
    super(status === undefined ? `${engineId}: ${kind}` : `${engineId}: ${kind} (HTTP ${String(status)})`);
    this.name = 'SearchAttemptError';
  }
}

export const SEARCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export function throwForStatus(engineId: string, status: number): void {
  if (status >= 200 && status < 300) return;
  if (status === 429) throw new SearchAttemptError(engineId, 'rate_limited', status);
  if (status === 401 || status === 403) throw new SearchAttemptError(engineId, 'auth', status);
  throw new SearchAttemptError(engineId, 'http', status);
}

export async function readJsonRecord(
  response: Response,
  engineId: string,
): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new SearchAttemptError(engineId, 'invalid_response');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SearchAttemptError(engineId, 'invalid_response');
  }
  return value as Record<string, unknown>;
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(parseInt(code, 16)));
}

export function stripHtml(text: string): string {
  return decodeHtmlEntities(text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'msclkid',
  'yclid',
  'mc_cid',
  'mc_eid',
]);

export function normalizeResultUrl(raw: string): string | undefined {
  const decoded = decodeHtmlEntities(raw.trim());
  const candidate = decoded.startsWith('//') ? `https:${decoded}` : decoded;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  url.hash = '';
  for (const key of url.searchParams.keys()) {
    if (key.startsWith('utm_') || TRACKING_PARAMS.has(key)) url.searchParams.delete(key);
  }
  return url.toString();
}

export function extractDuckDuckGoUrl(href: string): string | undefined {
  const decoded = decodeHtmlEntities(href);
  const redirect = decoded.match(/[?&]uddg=([^&]+)/);
  if (redirect !== null) {
    const encoded = redirect[1];
    if (encoded === undefined) return undefined;
    try {
      return decodeURIComponent(encoded);
    } catch {
      return undefined;
    }
  }
  return decoded;
}

export function uniqueResults(results: WebSearchResult[], limit = 10): WebSearchResult[] {
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const item of results) {
    const url = normalizeResultUrl(item.url);
    if (url === undefined || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: stripHtml(item.title).slice(0, 300),
      url,
      snippet: stripHtml(item.snippet).slice(0, 300),
      ...(item.date === undefined ? {} : { date: item.date }),
      ...(item.siteName === undefined ? {} : { siteName: item.siteName }),
    });
    if (out.length >= limit) break;
  }
  return out;
}
