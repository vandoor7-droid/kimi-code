import { Service } from '#/_base/di/service';
import { AsyncEmitter, Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import { IRegionService } from '#/app/region/region';
import type { PluginToggleEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { BugIndicatingError, Error2, ErrorCodes, PluginErrors } from '#/errors';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { PluginAvailabilityStore, pluginAvailabilitySourceKey } from './availability';
import { PluginManager } from './manager';
import {
    pluginClientForIdentity,
    type PluginClient,
    type PluginMarketplace,
} from './marketplace';
import {
    PluginMarketplaceService,
    type MarketplacePluginInstall,
} from './marketplaceService';
import {
    IPluginService,
    type GetPluginInfoInput,
    type InspectPluginSourceInput,
    type InstallPluginInput,
    type PluginInstallOperation,
    type PluginInstallOperationStage,
    type PluginInstallOperationStatus,
    type PluginInstallOperationLog,
    type StartPluginInstallInput,
    type PreviewPluginInput,
    type RemovePluginInput,
    type SetPluginEnabledInput,
    type SetPluginMcpServerEnabledInput,
} from './plugin';
import { type EnabledPluginSessionStart, type EnabledPluginSystemPrompt, type PluginAgentRoot, type PluginCapabilities, type PluginCommandDef, type PluginInfo, type PluginSourceInspection, type PluginMcpServerEntry, type PluginMutation, type PluginMutationSummary, type PluginReloadEvent, type PluginSummary, type PluginUpdateStatus, type ReloadSummary, normalizePluginId } from './types';

const KIMI_CODE_BASE_URL_ENV = 'KIMI_CODE_BASE_URL';
const KIMI_CODE_OAUTH_HOST_ENV = 'KIMI_CODE_OAUTH_HOST';
const KIMI_OAUTH_HOST_ENV = 'KIMI_OAUTH_HOST';
const HOST_IDENTITY_ENV_BY_HEADER: Readonly<Record<string, string>> = {
  'X-Msh-Platform': 'KIMI_MSH_PLATFORM',
  'X-Msh-Version': 'KIMI_MSH_VERSION',
  'X-Msh-Device-Name': 'KIMI_MSH_DEVICE_NAME',
  'X-Msh-Device-Model': 'KIMI_MSH_DEVICE_MODEL',
  'X-Msh-Os-Version': 'KIMI_MSH_OS_VERSION',
  'X-Msh-Device-Id': 'KIMI_MSH_DEVICE_ID',
};
const NO_ABORT = new AbortController().signal;

interface PluginReloadNotification {
  readonly summary: ReloadSummary;
  readonly delivery: Promise<void>;
}

interface PluginMutationOutcome<T> {
  readonly result: T;
  readonly notification: PluginReloadNotification;
}

export interface ResolvedMarketplacePluginInstallOptions {
  readonly resolved: MarketplacePluginInstall;
  readonly requiredSkill?: string;
}

export class PluginService extends Service implements IPluginService {
  declare readonly _serviceBrand: undefined;

  private readonly homeDir: string;
  private readonly envBaseUrl: string | undefined;
  private readonly envOAuthHost: string | undefined;
  private readonly hostIdentityEnv: Readonly<Record<string, string>>;
  private readonly manager: PluginManager;
  private readonly marketplace: PluginMarketplaceService;
  private readonly availability: PluginAvailabilityStore;
  private readonly client: PluginClient;
  private readonly platform: NodeJS.Platform;
  private initialLoadPromise: Promise<void> | undefined;
  private appliedAvailabilityGeneration = 0;
  private snapshotLoaded = false;
  private loadError: Error | undefined;
  private mutationQueue: Promise<void> = Promise.resolve();
  private readonly mcpSuspensions = new Map<string, number>();
  private readonly installOperations = new Map<string, PluginInstallOperationState>();
  private readonly onDidReloadEmitter = this._register(new AsyncEmitter<PluginReloadEvent>());
  private readonly onDidMutateEmitter = this._register(new Emitter<PluginMutationSummary>());

  readonly onDidReload: Event<PluginReloadEvent> = this.onDidReloadEmitter.event;
  readonly onDidMutate: Event<PluginMutationSummary> = this.onDidMutateEmitter.event;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ISkillDiscovery discovery: ISkillDiscovery,
    @IProviderCatalogService private readonly providers: IProviderCatalogService,
    @IRegionService regions: IRegionService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IMcpOAuthService private readonly oauth: McpOAuthService,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
  ) {
    super();
    this.homeDir = bootstrap.homeDir;
    this.envBaseUrl = bootstrap.getEnv(KIMI_CODE_BASE_URL_ENV);
    this.envOAuthHost =
      bootstrap.getEnv(KIMI_CODE_OAUTH_HOST_ENV) ?? bootstrap.getEnv(KIMI_OAUTH_HOST_ENV);
    this.hostIdentityEnv = hostIdentityEnvForPlugins(bootstrap);
    this.availability = new PluginAvailabilityStore(this.homeDir);
    this.client = pluginClientForIdentity(bootstrap.clientIdentity.platform);
    this.platform = bootstrap.platform;
    this.manager = new PluginManager({
      kimiHomeDir: this.homeDir,
      client: this.client,
      platform: this.platform,
      availability: this.availability,
      discoverSkills: (roots) => discovery.discover(roots),
      managedPlugins: () => this.managedPolicy?.managedPlugins ?? [],
      pluginsPolicy: () => this.managedPolicy?.policy.plugins ?? {},
    });
    this.marketplace = new PluginMarketplaceService(bootstrap, providers, regions, this.availability);
    if (this.managedPolicy !== undefined) {
      this._register(
        this.managedPolicy.onDidReload(() => {
          void this.reloadPlugins().catch((error: unknown) => {
            this.log.warn(`plugin reload after managed policy change failed: ${String(error)}`);
          });
        }),
      );
    }
  }

  listPlugins(): Promise<readonly PluginSummary[]> {
    return this.runManagementRead(async () => this.manager.summaries());
  }

  async withMcpServersSuspended<T>(id: string, task: () => Promise<T>): Promise<T> {
    const key = normalizePluginId(id);
    let suspended = false;
    try {
      await this.runNotifiedMutation(async () => {
        this.mcpSuspensions.set(key, (this.mcpSuspensions.get(key) ?? 0) + 1);
        suspended = true;
        return { result: undefined, notification: await this.reloadAndNotify() };
      });
      return await task();
    } finally {
      if (suspended) {
        await this.runNotifiedMutation(async () => {
          const remaining = (this.mcpSuspensions.get(key) ?? 1) - 1;
          if (remaining === 0) this.mcpSuspensions.delete(key);
          else this.mcpSuspensions.set(key, remaining);
          return { result: undefined, notification: await this.reloadAndNotify() };
        });
      }
    }
  }

  inspectPluginSource(input: InspectPluginSourceInput): Promise<PluginSourceInspection> {
    return this.runManagementRead(async () => this.manager.inspectSource(input.source, input.locale));
  }

  installPlugin(
    input: InstallPluginInput,
    resolvedInstall?: ResolvedMarketplacePluginInstallOptions,
  ): Promise<PluginSummary> {
    return this.runNotifiedMutation(async () => {
      const { record, summary } =
        'source' in input
          ? await this.manager.installAndReload(input.source, { origin: 'custom', enableOnInstall: false, expectedDigest: input.expectedDigest })
          : await (async () => {
              const resolved =
                resolvedInstall?.resolved ??
                (await this.marketplace.resolveInstall(
                  input.marketplaceId,
                  input.expectedVersion,
                  input.expectedSha256,
                  input.marketplaceSource,
                ));
              await this.availability.refresh();
              const installation = {
                id: resolved.expectedPluginId,
                origin: 'marketplace' as const,
                catalogId: resolved.catalogId,
                marketplaceSource: resolved.marketplaceSource === undefined
                  ? undefined
                  : pluginAvailabilitySourceKey(resolved.marketplaceSource),
              };
              if (!this.availability.supports(installation, this.client, this.platform)) {
                throw new Error2(
                  ErrorCodes.VALIDATION_FAILED,
                  `Marketplace plugin "${resolved.catalogId}" does not support ${this.client} on ${this.platform}`,
                  { details: { marketplaceId: resolved.catalogId, client: this.client, platform: this.platform } },
                );
              }
              return this.manager.installAndReload(resolved.source, {
                enableOnInstall: false,
                expectedSha256: resolved.sha256sum,
                expectedPluginId: resolved.expectedPluginId,
                origin: resolved.origin,
                catalogId: resolved.catalogId,
                marketplaceSource: resolved.marketplaceSource === undefined
                  ? undefined
                  : pluginAvailabilitySourceKey(resolved.marketplaceSource),
                migrateFrom: input.migrateFrom,
                requiredSkill: resolvedInstall?.requiredSkill,
                fetchImpl: resolved.fetchImpl,
              });
            })();
      const info = this.manager.info(record.id);
      if (info === undefined)
        throw new BugIndicatingError(`Plugin "${record.id}" missing right after install`);
      const notification = this.notifyReload(summary, {
        mutation: { kind: 'install', id: record.id },
      });
      return { result: info, notification };
    });
  }

  startPluginInstall(input: StartPluginInstallInput): PluginInstallOperation {
    const requestId = input.requestId.trim();
    const source = input.source.trim();
    if (requestId === '' || source === '') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Plugin install requestId and source are required');
    }
    const existing = this.installOperations.get(requestId);
    if (existing !== undefined) {
      if (existing.source !== source || existing.expectedDigest !== input.expectedDigest) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, `Plugin install requestId "${requestId}" was already used for a different request`);
      }
      return snapshotPluginInstallOperation(existing);
    }
    const now = new Date().toISOString();
    const state: PluginInstallOperationState = { requestId, source, expectedDigest: input.expectedDigest, status: 'queued', stage: 'queued', logs: [], startedAt: now, activationStarted: false };
    this.installOperations.set(requestId, state);
    this.appendInstallLog(state, 'queued', 'Plugin installation queued');
    while (this.installOperations.size > 50) {
      const removable = [...this.installOperations.values()].find((item) => isTerminalInstallStatus(item.status));
      if (removable === undefined) break;
      this.installOperations.delete(removable.requestId);
    }
    const controller = new AbortController();
    state.cancelController = controller;
    queueMicrotask(() => { void this.runPluginInstallOperation(state, source, controller); });
    return snapshotPluginInstallOperation(state);
  }

  getPluginInstallOperation(requestId: string): PluginInstallOperation | undefined {
    const state = this.installOperations.get(requestId.trim());
    return state === undefined ? undefined : snapshotPluginInstallOperation(state);
  }

  cancelPluginInstall(requestId: string): boolean {
    const state = this.installOperations.get(requestId.trim());
    if (state === undefined || isTerminalInstallStatus(state.status)) return false;
    if (state.activationStarted) return false;
    if (state.cancelController === undefined) state.cancelController = new AbortController();
    if (state.cancelController.signal.aborted) return true;
    state.status = 'cancelling';
    state.cancelController.abort();
    if (!isTerminalInstallStage(state.stage)) this.appendInstallLog(state, state.stage, 'Cancellation requested');
    return true;
  }

  private async runPluginInstallOperation(state: PluginInstallOperationState, source: string, controller: AbortController): Promise<void> {
    state.cancelController = controller;
    const onProgress = (progress: { stage: PluginInstallOperationStage; message: string }): void => {
      if (isTerminalInstallStatus(state.status)) return;
      if (progress.stage === 'activating') state.activationStarted = true;
      state.stage = progress.stage;
      this.appendInstallLog(state, progress.stage, progress.message);
    };
    try {
      if (controller.signal.aborted) throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, 'Plugin installation cancelled before activation');
      state.status = 'running';
      const info = await this.runNotifiedMutation(async () => {
        const { record, summary } = await this.manager.installAndReload(source, { origin: 'custom', enableOnInstall: false, expectedDigest: state.expectedDigest, signal: controller.signal, onProgress });
        const installed = this.manager.info(record.id);
        if (installed === undefined) throw new BugIndicatingError(`Plugin "${record.id}" missing right after install`);
        const notification = this.notifyReload(summary, { mutation: { kind: 'install', id: record.id } });
        return { result: installed, notification };
      });
      if (isTerminalInstallStatus(state.status)) return;
      state.status = 'completed';
      state.stage = 'completed';
      state.result = info;
      state.finishedAt = new Date().toISOString();
      this.appendInstallLog(state, 'completed', 'Plugin installation completed');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cancelled = controller.signal.aborted || message.includes('installation cancelled');
      state.status = cancelled ? 'cancelled' : 'failed';
      state.stage = cancelled ? 'cancelled' : 'failed';
      state.error = message;
      state.finishedAt = new Date().toISOString();
      this.appendInstallLog(state, state.stage, cancelled ? 'Plugin installation cancelled before activation' : 'Plugin installation failed');
    }
  }

  private appendInstallLog(state: PluginInstallOperationState, stage: PluginInstallOperationStage, message: string): void {
    state.logs.push({ at: new Date().toISOString(), stage, message });
    if (state.logs.length > 100) state.logs.splice(0, state.logs.length - 100);
  }

  setPluginEnabled(input: SetPluginEnabledInput): Promise<void> {
    return this.runNotifiedMutation(async () => {
      const id = normalizePluginId(input.id);
      await this.manager.setEnabled(id, input.enabled);
      const notification = await this.reloadAndNotify({
        mutation: { kind: input.enabled ? 'enable' : 'disable', id },
      });
      const event: PluginToggleEvent = {
        plugin_id: id,
        enabled: input.enabled,
        enabled_plugins: this.enabledPluginIds()?.join(','),
      };
      this.telemetry.track2('plugin_toggle', event);
      return { result: undefined, notification };
    });
  }

  setPluginMcpServerEnabled(input: SetPluginMcpServerEnabledInput): Promise<void> {
    return this.runNotifiedMutation(async () => {
      await this.manager.setMcpServerEnabled(input.id, input.server, input.enabled);
      const notification = await this.reloadAndNotify({
        mutation: { kind: 'mcp-server', id: input.id },
      });
      return { result: undefined, notification };
    });
  }

  async removePlugin(input: RemovePluginInput): Promise<void> {
    const id = normalizePluginId(input.id);
    let removedServers: readonly PluginMcpServerEntry[] = [];
    await this.runNotifiedMutation(async () => {
      removedServers = this.manager.mcpServerEntries().filter((entry) => entry.pluginId === id);
      await this.manager.remove(input.id);
      const notification = await this.reloadAndNotify({
        mutation: { kind: 'remove', id: input.id },
      });
      return { result: undefined, notification };
    });
    for (const entry of removedServers) {
      if (!('url' in entry.config)) continue;
      try {
        await this.oauth.cancelAuthorizationFromConfiguration(undefined, entry.name, entry.config.url);
        await this.oauth.invalidateFromConfiguration(undefined, entry.name, entry.config.url);
      } catch (error) {
        this.log.warn('plugin oauth credential cleanup failed', {
          pluginId: id,
          name: entry.name,
          error,
        });
      }
    }
  }

  clearTrash(): Promise<number> {
    return this.runSerializedOperation(async () => this.manager.clearTrash());
  }

  reloadPlugins(): Promise<ReloadSummary> {
    const reload = this.awaitReloadDelivery(
      this.enqueueMutation(async () => {
        try {
          const notification = await this.reloadAndNotify();
          return { result: notification.summary, notification };
        } catch (error) {
          this.loadError = error instanceof Error ? error : new Error(String(error));
          throw new Error2(
            PluginErrors.codes.PLUGIN_LOAD_FAILED,
            `Failed to reload plugins: ${this.loadError.message}`,
            { cause: this.loadError, details: { kimiHomeDir: this.homeDir } },
          );
        }
      }),
    );
    this.initialLoadPromise ??= reload.then(
      () => undefined,
      () => undefined,
    );
    return reload;
  }

  reconcileAvailability(marketplace: PluginMarketplace): Promise<void> {
    return this.runNotifiedMutation(async () => {
      await this.availability.update(marketplace);
      if (this.availability.generation === this.appliedAvailabilityGeneration) {
        return {
          result: undefined,
          notification: {
            summary: { added: [], removed: [], errors: [] },
            delivery: Promise.resolve(),
          },
        };
      }
      const notification = await this.reloadAndNotify();
      return { result: undefined, notification };
    });
  }

  private async reloadAndNotify(options?: {
    readonly mutation: PluginMutation;
  }): Promise<PluginReloadNotification> {
    return this.notifyReload(await this.manager.reload(), options);
  }

  private notifyReload(
    summary: ReloadSummary,
    options?: { readonly mutation: PluginMutation },
  ): PluginReloadNotification {
    this.appliedAvailabilityGeneration = this.availability.generation;
    this.snapshotLoaded = true;
    this.loadError = undefined;
    const delivery = this.onDidReloadEmitter.fireAsyncConcurrent(summary, NO_ABORT);
    if (options?.mutation !== undefined)
      this.onDidMutateEmitter.fire({ ...summary, mutation: options.mutation });
    return { summary, delivery };
  }

  private runNotifiedMutation<T>(operation: () => Promise<PluginMutationOutcome<T>>): Promise<T> {
    return this.awaitReloadDelivery(this.runSerializedOperation(operation));
  }

  private async awaitReloadDelivery<T>(operation: Promise<PluginMutationOutcome<T>>): Promise<T> {
    const { result, notification } = await operation;
    await notification.delivery;
    return result;
  }

  getPluginInfo(input: GetPluginInfoInput): Promise<PluginInfo> {
    return this.runManagementRead(async () => {
      const info = this.manager.info(input.id, input.locale);
      if (info === undefined) {
        throw new Error2(
          PluginErrors.codes.PLUGIN_NOT_FOUND,
          `Plugin "${input.id}" is not installed`,
          { details: { id: input.id } },
        );
      }
      return info;
    });
  }

  previewPlugin(input: PreviewPluginInput): Promise<PluginCapabilities> {
    return this.runManagementRead(async () => {
      const resolved = await this.marketplace.resolveInstall(
        input.marketplaceId,
        input.expectedVersion,
        input.expectedSha256,
        input.marketplaceSource,
      );
      if (resolved.sha256sum === undefined) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Marketplace plugin "${input.marketplaceId}" preview requires a SHA-256 digest`,
          { details: { marketplaceId: input.marketplaceId } },
        );
      }
      return this.manager.inspect(resolved.source, {
        expectedSha256: resolved.sha256sum,
        expectedPluginId: resolved.expectedPluginId,
        locale: input.locale,
        fetchImpl: resolved.fetchImpl,
      });
    });
  }

  listPluginCommands(): Promise<readonly PluginCommandDef[]> {
    return this.runSerializedOperation(async () => this.manager.enabledCommands());
  }

  checkUpdates(): Promise<readonly PluginUpdateStatus[]> {
    return this.runManagementRead(async () => this.manager.checkUpdates());
  }

  pluginSkillRoots(): Promise<readonly SkillRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.pluginSkillRoots());
  }

  managedPluginSkillRoots(): Promise<readonly SkillRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.managedPluginSkillRoots());
  }

  pluginAgentRoots(): Promise<readonly PluginAgentRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.pluginAgentRoots());
  }

  managedPluginAgentRoots(): Promise<readonly PluginAgentRoot[]> {
    return this.runConsumptionRead([], async () => this.manager.managedPluginAgentRoots());
  }

  enabledSessionStarts(): Promise<readonly EnabledPluginSessionStart[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledSessionStarts());
  }

  enabledSystemPrompts(): Promise<readonly EnabledPluginSystemPrompt[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledSystemPrompts());
  }

  enabledMcpServers(): Promise<Record<string, McpServerConfig>> {
    return this.runConsumptionRead({}, () => this.pluginMcpServers(false));
  }

  enabledManagedMcpServers(): Promise<Record<string, McpServerConfig>> {
    return this.runConsumptionRead({}, () => this.pluginMcpServers(true));
  }

  private async pluginMcpServers(managed: boolean): Promise<Record<string, McpServerConfig>> {
    const pluginServers = this.manager.enabledMcpServers(managed);
    if (!managed) {
      for (const entry of this.manager.mcpServerEntries()) {
        if (this.mcpSuspensions.has(entry.pluginId)) delete pluginServers[entry.name];
      }
    }
    if (!Object.values(pluginServers).some((server) => server.transport === 'stdio')) {
      return pluginServers;
    }
    const managedEnv = await this.managedKimiCodeEnvForPlugins();
    return withManagedKimiPluginEnv(pluginServers, managedEnv);
  }

  mcpServerEntries(): Promise<readonly PluginMcpServerEntry[]> {
    return this.runManagementRead(async () => {
      const entries = this.manager.mcpServerEntries().map((entry) =>
        this.mcpSuspensions.has(entry.pluginId)
          ? { ...entry, config: { ...entry.config, enabled: false } }
          : entry,
      );
      if (!entries.some((entry) => entry.config.transport === 'stdio')) {
        return entries;
      }
      const managedEnv = await this.managedKimiCodeEnvForPlugins();
      return withManagedKimiPluginEnvOnEntries(entries, managedEnv);
    });
  }

  enabledHooks(): Promise<readonly HookDef[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledHooks());
  }

  enabledManagedHooks(): Promise<readonly HookDef[]> {
    return this.runConsumptionRead([], async () => this.manager.enabledManagedHooks());
  }

  hasLoadedSnapshot(): boolean {
    return this.snapshotLoaded;
  }

  enabledPluginIds(): readonly string[] | undefined {
    if (!this.snapshotLoaded) return undefined;
    return this.manager
      .summaries()
      .filter((plugin) => plugin.enabled && plugin.state === 'ok')
      .map((plugin) => plugin.id)
      .toSorted();
  }

  private runSerializedOperation<T>(operation: () => Promise<T>): Promise<T> {
    void this.startInitialLoad();
    return this.enqueueMutation(async () => {
      this.assertLoaded();
      return operation();
    });
  }

  private async runManagementRead<T>(operation: () => Promise<T>): Promise<T> {
    await this.waitForPendingMutations();
    this.assertLoaded();
    return operation();
  }

  private async runConsumptionRead<T>(fallback: T, operation: () => Promise<T>): Promise<T> {
    await this.waitForPendingMutations();
    if (!this.snapshotLoaded) return fallback;
    return operation();
  }

  private async waitForPendingMutations(): Promise<void> {
    void this.startInitialLoad();
    await this.mutationQueue;
  }

  private startInitialLoad(): Promise<void> {
    this.initialLoadPromise ??= this.enqueueMutation(async () => {
      await this.loadOnce();
    });
    return this.initialLoadPromise;
  }

  private async loadOnce(): Promise<void> {
    try {
      await this.manager.load();
      this.snapshotLoaded = true;
      this.loadError = undefined;
    } catch (error) {
      this.loadError = error instanceof Error ? error : new Error(String(error));
    }
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private assertLoaded(): void {
    if (this.loadError === undefined) return;
    throw new Error2(
      PluginErrors.codes.PLUGIN_LOAD_FAILED,
      `Plugin state failed to load: ${this.loadError.message}. ` +
        `Fix the file at ${this.homeDir}/plugins/installed.json and run /plugins reload.`,
      { cause: this.loadError, details: { kimiHomeDir: this.homeDir } },
    );
  }

  private async managedKimiCodeEnvForPlugins(): Promise<Record<string, string>> {
    await this.providers.ready;
    const provider = this.providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
    const envBaseUrl = this.envBaseUrl;
    const envOAuthHost = this.envOAuthHost;
    const hasEnvOverride = envBaseUrl !== undefined || envOAuthHost !== undefined;
    const baseUrl = envBaseUrl !== undefined ? envBaseUrl.replace(/\/+$/, '') : provider?.baseUrl;
    const oauthHost = hasEnvOverride ? envOAuthHost : provider?.oauth?.oauthHost;
    const env: Record<string, string> = { ...this.hostIdentityEnv };
    if (baseUrl !== undefined) env[KIMI_CODE_BASE_URL_ENV] = baseUrl;
    if (oauthHost !== undefined) env[KIMI_CODE_OAUTH_HOST_ENV] = oauthHost;
    return env;
  }
}

export function installResolvedMarketplacePlugin(
  plugins: IPluginService,
  input: Extract<InstallPluginInput, { readonly marketplaceId: string }>,
  resolved: MarketplacePluginInstall,
  requiredSkill?: string,
): Promise<PluginSummary> {
  const service = plugins as {
    installPlugin(
      input: InstallPluginInput,
      options?: ResolvedMarketplacePluginInstallOptions,
    ): Promise<PluginSummary>;
  };
  return service.installPlugin(input, { resolved, requiredSkill });
}

function hostIdentityEnvForPlugins(bootstrap: IBootstrapService): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [header, name] of Object.entries(HOST_IDENTITY_ENV_BY_HEADER)) {
    const value = bootstrap.getEnv(name) ?? bootstrap.args.requestHeaders[header];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function withManagedKimiPluginEnv(
  pluginServers: Record<string, McpServerConfig>,
  managedEnv: Record<string, string>,
): Record<string, McpServerConfig> {
  if (Object.keys(managedEnv).length === 0) return pluginServers;
  const out: Record<string, McpServerConfig> = {};
  for (const [name, server] of Object.entries(pluginServers)) {
    out[name] =
      server.transport === 'stdio' ? { ...server, env: { ...server.env, ...managedEnv } } : server;
  }
  return out;
}

function withManagedKimiPluginEnvOnEntries(
  entries: readonly PluginMcpServerEntry[],
  managedEnv: Record<string, string>,
): readonly PluginMcpServerEntry[] {
  if (Object.keys(managedEnv).length === 0) return entries;
  return entries.map((entry) =>
    entry.config.transport === 'stdio'
      ? { ...entry, config: { ...entry.config, env: { ...entry.config.env, ...managedEnv } } }
      : entry,
  );
}


interface PluginInstallOperationState {
  readonly requestId: string;
  readonly source: string;
  readonly expectedDigest?: string;
  status: PluginInstallOperationStatus;
  stage: PluginInstallOperationStage;
  readonly logs: PluginInstallOperationLog[];
  readonly startedAt: string;
  finishedAt?: string;
  error?: string;
  result?: PluginSummary;
  activationStarted: boolean;
  cancelController?: AbortController;
}

function isTerminalInstallStatus(status: PluginInstallOperationStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function isTerminalInstallStage(stage: PluginInstallOperationStage): boolean {
  return stage === 'completed' || stage === 'failed' || stage === 'cancelled';
}

function snapshotPluginInstallOperation(state: PluginInstallOperationState): PluginInstallOperation {
  return { requestId: state.requestId, status: state.status, stage: state.stage, logs: state.logs.map((entry) => ({ ...entry })), startedAt: state.startedAt, finishedAt: state.finishedAt, error: state.error, result: state.result === undefined ? undefined : { ...state.result } };
}
