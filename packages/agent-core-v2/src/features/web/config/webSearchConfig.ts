import { z } from 'zod';

import { registerConfigSection } from '#/app/config/configSectionContributions';

export const WEB_SEARCH_SECTION = 'webSearch';

const EngineToggleSchema = z.object({ enabled: z.boolean().optional() }).strict();

export const WebSearchConfigSchema = z
  .object({
    free: z
      .object({
        enabled: z.boolean().optional(),
        engines: z.record(z.string(), EngineToggleSchema).optional(),
      })
      .strict()
      .optional(),
    keyed: z
      .object({
        engines: z.record(z.string(), EngineToggleSchema).optional(),
      })
      .strict()
      .optional(),
    official: z.object({ enabled: z.boolean().optional() }).strict().optional(),
    allowPaidFallback: z.boolean().optional(),
    order: z.array(z.string()).optional(),
  })
  .strict();

export type WebSearchConfig = z.infer<typeof WebSearchConfigSchema>;

export const DEFAULT_WEB_SEARCH_ORDER = ['bing', 'ddg', 'ddg-lite', 'anysearch', 'exa', 'tavily', 'official'];

export const DEFAULT_WEB_SEARCH_CONFIG: WebSearchConfig = {
  free: { enabled: true },
  official: { enabled: false },
  allowPaidFallback: false,
  order: DEFAULT_WEB_SEARCH_ORDER,
};

export function normalizeWebSearchConfig(value: WebSearchConfig | undefined): WebSearchConfig {
  return {
    free: {
      enabled: value?.free?.enabled ?? DEFAULT_WEB_SEARCH_CONFIG.free?.enabled ?? true,
      ...(value?.free?.engines === undefined ? {} : { engines: value.free.engines }),
    },
    ...(value?.keyed === undefined ? {} : { keyed: value.keyed }),
    official: { enabled: value?.official?.enabled ?? false },
    allowPaidFallback: value?.allowPaidFallback ?? false,
    order: value?.order ?? DEFAULT_WEB_SEARCH_ORDER,
  };
}

registerConfigSection(WEB_SEARCH_SECTION, WebSearchConfigSchema, {
  defaultValue: DEFAULT_WEB_SEARCH_CONFIG,
});
