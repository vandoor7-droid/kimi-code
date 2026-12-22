import type { WebSearchProvider, WebSearchResult } from '#/features/web/tools/web-search/web-search';
import { normalizeWebSearchConfig, type WebSearchConfig } from '#/features/web/config/webSearchConfig';

import { loadEngineAdapter } from './engines/loaders';
import { WEB_SEARCH_ENGINE_BY_ID, WEB_SEARCH_ENGINES } from './engines/metadata';
import { SearchAttemptError, uniqueResults, type SearchFailureKind } from './engines/http';

export interface CompositeWebSearchProviderOptions {
  readonly getConfig: () => WebSearchConfig | undefined;
  readonly resolveOfficial?: () => WebSearchProvider | undefined;
  readonly getEnv?: (name: string) => string | undefined;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly cooldownMs?: number;
}

interface Candidate {
  readonly id: string;
  readonly paid: boolean;
  readonly apiKey?: string;
}

interface AttemptFailure {
  readonly id: string;
  readonly reason: SearchFailureKind | 'unavailable';
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_COOLDOWN_MS = 60_000;

function envValue(getEnv: (name: string) => string | undefined, name: string): string | undefined {
  const value = getEnv(name)?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function isEngineEnabled(config: WebSearchConfig, id: string): boolean {
  const meta = WEB_SEARCH_ENGINE_BY_ID.get(id);
  if (meta === undefined) return false;
  const toggle =
    meta.group === 'free'
      ? config.free?.engines?.[id]?.enabled
      : config.keyed?.engines?.[id]?.enabled;
  return toggle ?? meta.defaultEnabled;
}

export function selectWebSearchCandidates(
  rawConfig: WebSearchConfig | undefined,
  getEnv: (name: string) => string | undefined,
): Candidate[] {
  const config = normalizeWebSearchConfig(rawConfig);
  const ordered = [
    ...(config.order ?? []),
    ...WEB_SEARCH_ENGINES.map((engine) => engine.id),
    'official',
  ];
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const id of ordered) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === 'official') {
      if (config.official?.enabled === true) candidates.push({ id, paid: true });
      continue;
    }
    const meta = WEB_SEARCH_ENGINE_BY_ID.get(id);
    if (meta === undefined || !isEngineEnabled(config, id)) continue;
    if (meta.group === 'free') {
      if (config.free?.enabled === false) continue;
      candidates.push({ id, paid: false });
      continue;
    }
    if (meta.envVar === undefined) continue;
    const apiKey = envValue(getEnv, meta.envVar);
    if (apiKey === undefined) continue;
    candidates.push({ id, paid: true, apiKey });
  }
  return candidates;
}

export function hasEnabledCommunitySearchChannel(
  rawConfig: WebSearchConfig | undefined,
  getEnv: (name: string) => string | undefined,
): boolean {
  return selectWebSearchCandidates(rawConfig, getEnv).some((candidate) => candidate.id !== 'official');
}

function abortError(): Error {
  return new DOMException('The search was aborted.', 'AbortError');
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function failureReason(error: unknown): SearchFailureKind {
  if (error instanceof SearchAttemptError) return error.kind;
  if (error instanceof Error && error.name === 'AbortError') return 'timeout';
  return 'network';
}

export class CompositeWebSearchProvider implements WebSearchProvider {
  private readonly getEnv: (name: string) => string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly cooldownMs: number;
  private readonly cooldowns = new Map<string, { until: number; reason: 'rate_limited' | 'timeout' }>();

  constructor(private readonly options: CompositeWebSearchProviderOptions) {
    this.getEnv = options.getEnv ?? ((name) => process.env[name]);
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  }

  async search(
    query: string,
    options?: { toolCallId?: string; signal?: AbortSignal },
  ): Promise<WebSearchResult[]> {
    const config = normalizeWebSearchConfig(this.options.getConfig());
    const candidates = selectWebSearchCandidates(config, this.getEnv);
    if (candidates.length === 0) {
      throw new Error('Web search is not configured; no enabled and configured channels are available.');
    }
    const failures: AttemptFailure[] = [];
    let freeAttempted = false;

    for (const candidate of candidates) {
      if (isAborted(options?.signal)) throw abortError();
      if (candidate.paid && freeAttempted && config.allowPaidFallback !== true) continue;
      if (!candidate.paid) freeAttempted = true;
      const cooldown = this.cooldowns.get(candidate.id);
      if (cooldown !== undefined && cooldown.until > this.now()) {
        failures.push({ id: candidate.id, reason: cooldown.reason });
        continue;
      }

      let provider: WebSearchProvider | undefined;
      const apiKey = candidate.apiKey;
      if (candidate.id === 'official') {
        try {
          provider = this.options.resolveOfficial?.();
        } catch {
          failures.push({ id: 'official', reason: 'unavailable' });
          continue;
        }
        if (provider === undefined) {
          failures.push({ id: 'official', reason: 'unavailable' });
          continue;
        }
      } else {
        const adapter = await loadEngineAdapter(candidate.id);
        if (adapter === undefined) {
          failures.push({ id: candidate.id, reason: 'unavailable' });
          continue;
        }
        provider = {
          search: (text, searchOptions) =>
            adapter(text, {
              signal: searchOptions?.signal ?? new AbortController().signal,
              fetchImpl: this.fetchImpl,
              ...(apiKey === undefined ? {} : { apiKey }),
            }),
        };
      }

      if (isAborted(options?.signal)) throw abortError();
      const controller = new AbortController();
      let timedOut = false;
      const onAbort = (): void => controller.abort();
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
      try {
        const results = await provider.search(query, {
          ...(options?.toolCallId === undefined ? {} : { toolCallId: options.toolCallId }),
          signal: controller.signal,
        });
        if (isAborted(options?.signal)) throw abortError();
        if (results.length === 0) continue;
        return candidate.id === 'official' ? results : uniqueResults(results);
      } catch (error) {
        if (isAborted(options?.signal)) throw abortError();
        const reason = timedOut ? 'timeout' : failureReason(error);
        failures.push({ id: candidate.id, reason });
        if (reason === 'rate_limited' || reason === 'timeout') {
          this.cooldowns.set(candidate.id, { until: this.now() + this.cooldownMs, reason });
        }
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
      }
    }

    if (failures.length > 0) {
      const summary = failures.map((failure) => `${failure.id}=${failure.reason}`).join(', ');
      throw new Error(`All enabled web search channels failed (${summary}).`);
    }
    return [];
  }
}
