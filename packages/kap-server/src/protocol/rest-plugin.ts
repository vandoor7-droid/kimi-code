import { z } from 'zod';

export const pluginGithubMetadataSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  ref: z.object({
    kind: z.enum(['branch', 'tag', 'sha']),
    value: z.string(),
  }),
  installed_sha: z.string().optional(),
});

export const pluginSummarySchema = z.object({
  id: z.string(),
  display_name: z.string(),
  description: z.string().optional(),
  short_description: z.string().optional(),
  long_description: z.string().optional(),
  version: z.string().optional(),
  enabled: z.boolean(),
  state: z.enum(['ok', 'error']),
  skill_count: z.number(),
  mcp_server_count: z.number(),
  enabled_mcp_server_count: z.number(),
  hook_count: z.number(),
  command_count: z.number(),
  has_errors: z.boolean(),
  managed: z.boolean().optional(),
  source: z.enum(['local-path', 'local-zip', 'zip-url', 'github']),
  origin: z.enum(['marketplace', 'custom', 'unknown']),
  catalog_id: z.string().optional(),
  installed_at: z.string(),
  original_source: z.string().optional(),
  github: pluginGithubMetadataSchema.optional(),
});
export type PluginSummaryWire = z.infer<typeof pluginSummarySchema>;

export const pluginMcpServerInfoSchema = z.object({
  name: z.string(),
  display_name: z.string().optional(),
  description: z.string().optional(),
  icon_url: z.string().optional(),
  runtime_name: z.string(),
  enabled: z.boolean(),
  transport: z.enum(['stdio', 'http', 'sse']),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  env_keys: z.array(z.string()).optional(),
  header_keys: z.array(z.string()).optional(),
});
export type PluginMcpServerInfoWire = z.infer<typeof pluginMcpServerInfoSchema>;

export const pluginSkillInfoSchema = z.object({
  name: z.string(),
  display_name: z.string().optional(),
  description: z.string().optional(),
});
export type PluginSkillInfoWire = z.infer<typeof pluginSkillInfoSchema>;

export const pluginHookInfoSchema = z.object({
  event: z.string(),
  matcher: z.string().optional(),
  command: z.string(),
  timeout_seconds: z.number().int().positive().optional(),
});
export type PluginHookInfoWire = z.infer<typeof pluginHookInfoSchema>;

export const pluginCapabilitiesSchema = z.object({
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
});
export type PluginCapabilitiesWire = z.infer<typeof pluginCapabilitiesSchema>;

export const pluginInfoSchema = pluginSummarySchema.extend({
  root: z.string(),
  updated_at: z.string().optional(),
  manifest_kind: z.enum(['kimi-plugin-root', 'kimi-plugin-dir']).optional(),
  manifest_path: z.string().optional(),
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
  shadowed_manifest_path: z.string().optional(),
  diagnostics: z.array(
    z.object({ severity: z.enum(['error', 'warn', 'info']), message: z.string() }),
  ),
});
export type PluginInfoWire = z.infer<typeof pluginInfoSchema>;

export const pluginInfoQuerySchema = z.object({
  locale: z.string().min(1).optional(),
});

const pluginArchiveSha256Schema = z.string().regex(/^[A-Fa-f0-9]{64}$/).optional();

export const previewPluginRequestSchema = z
  .object({
    marketplace_id: z.string().min(1),
    expected_version: z.string().min(1).optional(),
    expected_sha256: pluginArchiveSha256Schema,
    locale: z.string().min(1).optional(),
    marketplace_source: z.string().min(1).optional(),
  })
  .strict();

export const listPluginsResponseSchema = z.object({
  plugins: z.array(pluginSummarySchema),
});
export type ListPluginsResponse = z.infer<typeof listPluginsResponseSchema>;

export const installPluginRequestSchema = z.union([
  z.object({ source: z.string().min(1), expected_digest: z.string().regex(/^[0-9a-f]{12}(?:[0-9a-f]{52})?$/).optional() }).strict(),
  z
    .object({
      marketplace_id: z.string().min(1),
      expected_version: z.string().min(1).optional(),
      expected_sha256: pluginArchiveSha256Schema,
      marketplace_source: z.string().min(1).optional(),
    })
    .strict(),
]);
export type InstallPluginRequest = z.infer<typeof installPluginRequestSchema>;

export const pluginMarketplaceLocalizedTextSchema = z.object({
  display_name: z.string().optional(),
  cli_description: z.string().optional(),
  long_description: z.string().optional(),
  short_description: z.string().optional(),
});
export type PluginMarketplaceLocalizedTextWire = z.infer<
  typeof pluginMarketplaceLocalizedTextSchema
>;

export const pluginMarketplaceLocaleSchema = z.record(
  z.string(),
  z.union([z.string(), pluginMarketplaceLocalizedTextSchema]).optional(),
);

export const pluginMarketplaceDistributionSchema = z.object({
  category: z.enum(['official', 'third_party']),
  region: z.string().optional(),
  default_install: z.boolean().optional(),
  weight: z.number().optional(),
  user_level: z.unknown().optional(),
});

export const pluginMarketplaceEntrySchema = z.object({
  id: z.string(),
  classification: z.enum(['official', 'third_party']),
  tier: z.enum(['official', 'curated', 'third-party']),
  display_name: z.string(),
  description: z.string().optional(),
  short_description: z.string().optional(),
  long_description: z.string().optional(),
  homepage: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  version: z.string().optional(),
  source: z.string(),
  icon_url: z.string().optional(),
  sha256sum: z.string().optional(),
  filename: z.string().optional(),
  cli_description: z.string().optional(),
  locale: pluginMarketplaceLocaleSchema.optional(),
  default_locale: z.string().optional(),
  platforms: z.array(z.enum(['darwin', 'win32', 'linux', 'cloud'])).optional(),
  distribution: pluginMarketplaceDistributionSchema.optional(),
  billing: z.unknown().optional(),
  installed: z
    .object({
      version: z.string().optional(),
      enabled: z.boolean(),
    })
    .optional(),
  update_available: z.boolean().optional(),
  capability_id: z.string().optional(),
});
export type PluginMarketplaceEntryWire = z.infer<typeof pluginMarketplaceEntrySchema>;

export const pluginMarketplaceResponseSchema = z.object({
  entries: z.array(pluginMarketplaceEntrySchema),
});
export type PluginMarketplaceResponse = z.infer<typeof pluginMarketplaceResponseSchema>;

export const pluginIdParamSchema = z.object({
  tail: z.string().min(1),
});
export type PluginIdParam = z.infer<typeof pluginIdParamSchema>;

export const pluginMcpServerParamSchema = z.object({
  tail: z.string().min(1),
  server: z.string().min(1),
});

export const setPluginMcpServerEnabledRequestSchema = z.object({ enabled: z.boolean() }).strict();

export const clearPluginTrashResponseSchema = z.object({ removed: z.number().int().nonnegative() });

export const pluginReloadSummarySchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  errors: z.array(z.object({ id: z.string(), message: z.string() })),
});
export type PluginReloadSummaryWire = z.infer<typeof pluginReloadSummarySchema>;

export const pluginUpdateStatusSchema = z.object({
  id: z.string(),
  source: z.enum(['local-path', 'local-zip', 'zip-url', 'github']),
  current: z.object({ kind: z.enum(['branch', 'tag', 'sha']), value: z.string() }).optional(),
  latest: z.object({ kind: z.enum(['branch', 'tag', 'sha']), value: z.string() }),
  display_version: z.string(),
  update_available: z.boolean(),
});
export type PluginUpdateStatusWire = z.infer<typeof pluginUpdateStatusSchema>;

export const pluginUpdateStatusesResponseSchema = z.object({
  updates: z.array(pluginUpdateStatusSchema),
});
export type PluginUpdateStatusesResponse = z.infer<typeof pluginUpdateStatusesResponseSchema>;


export const inspectPluginSourceRequestSchema = z.object({ source: z.string().min(1), locale: z.string().min(1).optional() }).strict();
export type InspectPluginSourceRequest = z.infer<typeof inspectPluginSourceRequestSchema>;

export const pluginSourceInspectionSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  version: z.string().optional(),
  description: z.string().optional(),
  author_name: z.string().optional(),
  homepage: z.string().optional(),
  license: z.string().optional(),
  source: z.enum(['local-path', 'local-zip', 'zip-url', 'github']),
  source_label: z.string(),
  source_ref: z.string().optional(),
  digest: z.string().min(1),
  already_installed: z.boolean(),
  agent_count: z.number().int().nonnegative(),
  command_count: z.number().int().nonnegative(),
  hook_count: z.number().int().nonnegative(),
  hooks: z.array(pluginHookInfoSchema),
  platforms: z.array(z.enum(['darwin', 'win32', 'linux', 'cloud'])),
  system_prompt_bytes: z.number().int().nonnegative(),
  skill_instructions_bytes: z.number().int().nonnegative(),
  skills: z.array(pluginSkillInfoSchema),
  mcp_servers: z.array(pluginMcpServerInfoSchema),
  diagnostics: z.array(z.object({ severity: z.enum(['error', 'warn', 'info']), message: z.string() })),
});
export type PluginSourceInspectionWire = z.infer<typeof pluginSourceInspectionSchema>;


export const startPluginInstallOperationRequestSchema = z.object({
  request_id: z.string().trim().min(1).max(128),
  source: z.string().min(1),
  expected_digest: z.string().regex(/^[0-9a-f]{12}(?:[0-9a-f]{52})?$/).optional(),
}).strict();
export type StartPluginInstallOperationRequest = z.infer<typeof startPluginInstallOperationRequestSchema>;

export const pluginInstallOperationParamsSchema = z.object({ requestId: z.string().trim().min(1).max(128) });
export const pluginInstallOperationSchema = z.object({
  request_id: z.string(),
  status: z.enum(['queued', 'running', 'cancelling', 'completed', 'failed', 'cancelled']),
  stage: z.enum(['queued', 'resolving', 'downloading', 'verifying', 'extracting', 'activating', 'completed', 'failed', 'cancelled']),
  logs: z.array(z.object({ at: z.string(), stage: z.string(), message: z.string() })),
  started_at: z.string(),
  finished_at: z.string().optional(),
  error: z.string().optional(),
  result: pluginSummarySchema.optional(),
});
export type PluginInstallOperationWire = z.infer<typeof pluginInstallOperationSchema>;

export const cancelPluginInstallOperationResponseSchema = z.object({ cancelled: z.boolean(), operation: pluginInstallOperationSchema });
export type CancelPluginInstallOperationResponseWire = z.infer<typeof cancelPluginInstallOperationResponseSchema>;

export const pluginMarketplaceQuerySchema = z.object({
  source: z.string().min(1).optional(),
});
export type PluginMarketplaceQuery = z.infer<typeof pluginMarketplaceQuerySchema>;
