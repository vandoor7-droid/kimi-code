import { describe, expect, it, vi } from 'vitest';

type FetchInput = Parameters<typeof fetch>[0];

import {
  CompositeWebSearchProvider,
  hasEnabledCommunitySearchChannel,
  selectWebSearchCandidates,
} from '#/features/web/app/webSearch/compositeWebSearchProvider';
import {
  DEFAULT_WEB_SEARCH_CONFIG,
  normalizeWebSearchConfig,
  type WebSearchConfig,
} from '#/features/web/config/webSearchConfig';

const BING_HTML = [
  '<li class="b_algo"><h2><a href="https://example.com/a?x=1&amp;utm_source=spam#part">Alpha Title</a></h2>',
  '<p>Alpha snippet</p></li>',
  '<li class="b_algo"><h2><a href="https://example.com/a?x=1">Duplicate</a></h2>',
  '<p>Duplicate snippet</p></li>',
  '<li class="b_algo"><h2><a href="https://example.org/b">Beta Title</a></h2>',
  '<p>Beta snippet</p></li>',
].join('');

function freeBing(extra: Partial<WebSearchConfig> = {}): WebSearchConfig {
  return {
    free: { engines: { bing: { enabled: true }, anysearch: { enabled: false } } },
    order: ['bing'],
    ...extra,
  };
}

function requestUrl(input: FetchInput | undefined): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  const url = (input as { url?: unknown } | undefined)?.url;
  return typeof url === 'string' ? url : '';
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/html' } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function provider(
  config: WebSearchConfig,
  fetchImpl: typeof fetch,
  extra: Partial<ConstructorParameters<typeof CompositeWebSearchProvider>[0]> = {},
): CompositeWebSearchProvider {
  return new CompositeWebSearchProvider({ getConfig: () => config, fetchImpl, getEnv: () => undefined, ...extra });
}

describe('web search configuration and routing', () => {
  it('defaults to the live-verified keyless engines, official off, and paid fallback off', () => {
    const getEnv = vi.fn(() => 'secret');
    expect(normalizeWebSearchConfig(undefined)).toEqual(DEFAULT_WEB_SEARCH_CONFIG);
    expect(DEFAULT_WEB_SEARCH_CONFIG.free?.enabled).toBe(true);
    expect(DEFAULT_WEB_SEARCH_CONFIG.official?.enabled).toBe(false);
    expect(DEFAULT_WEB_SEARCH_CONFIG.allowPaidFallback).toBe(false);
    expect(selectWebSearchCandidates(DEFAULT_WEB_SEARCH_CONFIG, getEnv).map((candidate) => candidate.id)).toEqual([
      'bing',
      'anysearch',
    ]);
    expect(hasEnabledCommunitySearchChannel(DEFAULT_WEB_SEARCH_CONFIG, getEnv)).toBe(true);
    expect(getEnv).not.toHaveBeenCalled();
  });

  it('does not read keys for disabled keyed channels and never routes them', () => {
    const getEnv = vi.fn((name: string) => (name === 'TAVILY_API_KEY' ? 'tvly-secret' : undefined));
    const config: WebSearchConfig = {
      free: { enabled: false },
      keyed: { engines: { exa: { enabled: true } } },
      order: ['exa'],
    };
    expect(selectWebSearchCandidates(config, getEnv)).toEqual([]);
    expect(getEnv).toHaveBeenCalledTimes(1);
    expect(getEnv).toHaveBeenCalledWith('EXA_API_KEY');
    expect(hasEnabledCommunitySearchChannel(config, getEnv)).toBe(false);
  });

  it('uses an enabled and configured keyed channel with its own bearer key', async () => {
    const fetchMock = vi.fn(async (_input: FetchInput, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer exa-secret');
      return jsonResponse({ results: [{ title: 'Exa hit', url: 'https://example.com/exa', summary: 'Exa snippet' }] });
    });
    const getEnv = vi.fn((name: string) => (name === 'EXA_API_KEY' ? 'exa-secret' : undefined));
    const config: WebSearchConfig = {
      keyed: { engines: { exa: { enabled: true }, tavily: { enabled: false } } },
      order: ['exa', 'tavily'],
    };
    const search = provider(config, fetchMock as unknown as typeof fetch, { getEnv });
    const results = await search.search('hello');
    expect(results).toEqual([{ title: 'Exa hit', url: 'https://example.com/exa', snippet: 'Exa snippet' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestUrl(fetchMock.mock.calls[0]?.[0])).toBe('https://api.exa.ai/search');
    expect(getEnv.mock.calls.map(([name]) => name)).toEqual(['EXA_API_KEY']);
  });
});

describe('CompositeWebSearchProvider', () => {
  it('rejects with no request when the free group is disabled and official is off', async () => {
    const fetchMock = vi.fn();
    const resolveOfficial = vi.fn();
    const config = freeBing({ free: { enabled: false, engines: { bing: { enabled: true } } } });
    const search = provider(config, fetchMock as unknown as typeof fetch, { resolveOfficial });
    await expect(search.search('hello')).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolveOfficial).not.toHaveBeenCalled();
  });

  it('parses Bing results, strips tracking and fragments, and deduplicates URLs', async () => {
    const fetchMock = vi.fn(async (_input: FetchInput, _init?: RequestInit) => htmlResponse(BING_HTML));
    const search = provider(freeBing(), fetchMock as unknown as typeof fetch);
    const results = await search.search('alpha beta');
    expect(results).toEqual([
      { title: 'Alpha Title', url: 'https://example.com/a?x=1', snippet: 'Alpha snippet' },
      { title: 'Beta Title', url: 'https://example.org/b', snippet: 'Beta snippet' },
    ]);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.redirect).toBe('manual');
    expect(new Headers(init.headers).get('authorization')).toBeNull();
  });

  it('follows the configured order and falls back after an empty result', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = requestUrl(input);
      calls.push(url);
      return url.includes('duckduckgo') ? htmlResponse('<html></html>') : htmlResponse(BING_HTML);
    });
    const config: WebSearchConfig = {
      free: { engines: { bing: { enabled: true }, ddg: { enabled: true } } },
      order: ['ddg', 'bing'],
    };
    const results = await provider(config, fetchMock as unknown as typeof fetch).search('hello');
    expect(results).toHaveLength(2);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('html.duckduckgo.com');
    expect(calls[1]).toContain('www.bing.com/search');
  });

  it('does not auto-fallback from a failed free engine to a paid channel by default', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = requestUrl(input);
      if (url.includes('bing.com')) return htmlResponse('', 429);
      return jsonResponse({ results: [{ title: 'Paid hit', url: 'https://example.com/paid', summary: 'paid' }] });
    });
    const getEnv = (name: string) => (name === 'EXA_API_KEY' ? 'exa-secret' : undefined);
    const config: WebSearchConfig = {
      free: { engines: { bing: { enabled: true }, anysearch: { enabled: false } } },
      keyed: { engines: { exa: { enabled: true } } },
      order: ['bing', 'exa'],
    };
    const blocked = provider(config, fetchMock as unknown as typeof fetch, { getEnv });
    await expect(blocked.search('hello')).rejects.toThrow(/bing=rate_limited/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    const allowed = provider({ ...config, allowPaidFallback: true }, fetchMock as unknown as typeof fetch, { getEnv });
    const results = await allowed.search('hello');
    expect(results[0]?.title).toBe('Paid hit');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('allows an explicitly enabled paid channel to be primary and still fall back to free', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = requestUrl(input);
      calls.push(url);
      if (url.includes('tavily.com')) return jsonResponse({ error: 'upstream detail' }, 500);
      return htmlResponse(BING_HTML);
    });
    const getEnv = (name: string) => (name === 'TAVILY_API_KEY' ? 'tvly-secret' : undefined);
    const config: WebSearchConfig = {
      free: { engines: { bing: { enabled: true } } },
      keyed: { engines: { tavily: { enabled: true } } },
      order: ['tavily', 'bing'],
    };
    const results = await provider(config, fetchMock as unknown as typeof fetch, { getEnv }).search('hello');
    expect(results.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('api.tavily.com');
    expect(calls[1]).toContain('www.bing.com/search');
  });

  it('keeps official resolution completely lazy and off by default', async () => {
    const fetchMock = vi.fn();
    const resolveOfficial = vi.fn();
    const disabled = provider(freeBing({ official: { enabled: false } }), fetchMock as unknown as typeof fetch, {
      resolveOfficial,
    });
    await expect(disabled.search('hello')).rejects.toThrow(/bing/);
    expect(resolveOfficial).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(htmlResponse(''));
    const officialSearch = vi.fn(async () => [{ title: 'Official', url: 'https://example.com/official', snippet: 'ok' }]);
    const enabled = provider(freeBing({ free: { enabled: false }, official: { enabled: true } }), fetchMock as unknown as typeof fetch, {
      resolveOfficial: () => ({ search: officialSearch }),
    });
    await expect(enabled.search('hello')).resolves.toEqual([
      { title: 'Official', url: 'https://example.com/official', snippet: 'ok' },
    ]);
    expect(officialSearch).toHaveBeenCalledTimes(1);
  });

  it('propagates caller abort without fallback', async () => {
    const controller = new AbortController();
    let started: (() => void) | undefined;
    const fetchStarted = new Promise<void>((resolve) => { started = resolve; });
    const fetchMock = vi.fn(
      async (_input: FetchInput, init?: RequestInit) => {
        started?.();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      },
    );
    const config: WebSearchConfig = {
      free: { engines: { bing: { enabled: true }, ddg: { enabled: true } } },
      order: ['bing', 'ddg'],
    };
    const search = provider(config, fetchMock as unknown as typeof fetch);
    const pending = search.search('hello', { signal: controller.signal });
    await fetchStarted;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('classifies timeout and cools the engine down without calling fetch again', async () => {
    let now = 1_000;
    const fetchMock = vi.fn(
      (_input: FetchInput, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const search = provider(freeBing(), fetchMock as unknown as typeof fetch, {
      timeoutMs: 10,
      cooldownMs: 60_000,
      now: () => now,
    });
    await expect(search.search('hello')).rejects.toThrow(/bing=timeout/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now += 1_000;
    await expect(search.search('hello')).rejects.toThrow(/bing=timeout/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    now += 60_000;
    fetchMock.mockResolvedValueOnce(htmlResponse(BING_HTML));
    await expect(search.search('hello')).resolves.toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('classifies malformed JSON and falls back to the next engine', async () => {
    const fetchMock = vi.fn(async (input: FetchInput) => {
      const url = requestUrl(input);
      if (url.includes('anysearch')) return new Response('{not-json', { status: 200 });
      return htmlResponse(BING_HTML);
    });
    const config: WebSearchConfig = {
      free: { engines: { anysearch: { enabled: true }, bing: { enabled: true } } },
      order: ['anysearch', 'bing'],
    };
    const results = await provider(config, fetchMock as unknown as typeof fetch).search('hello');
    expect(results).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps keys and upstream response bodies out of final error messages', async () => {
    const secret = 'exa-super-secret';
    const fetchMock = vi.fn(async () =>
      new Response('upstream echoed ' + secret, { status: 401, headers: { 'content-type': 'text/plain' } }),
    );
    const getEnv = (name: string) => (name === 'EXA_API_KEY' ? secret : undefined);
    const config: WebSearchConfig = {
      keyed: { engines: { exa: { enabled: true } } },
      order: ['exa'],
    };
    const search = provider(config, fetchMock as unknown as typeof fetch, { getEnv });
    let message = '';
    try {
      await search.search('private query text');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('exa=auth');
    expect(message).not.toContain(secret);
    expect(message).not.toContain('private query text');
    expect(message).not.toContain('upstream echoed');
  });
});
