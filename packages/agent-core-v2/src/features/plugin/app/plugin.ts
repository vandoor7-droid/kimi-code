import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { HookDef } from '#/features/externalHooks/internal/types';
import type { SkillRoot } from '#/features/skill/catalog/types';
import type { McpServerConfig } from '#/mcpCore/config-schema';

import type { PluginMarketplace } from './marketplace';
import type {
  EnabledPluginSessionStart,
  EnabledPluginSystemPrompt,
  PluginAgentRoot,
  PluginCapabilities,
  PluginCommandDef,
  PluginInfo,
  PluginInstallProgressStage,
  PluginMcpServerEntry,
  PluginMutationSummary,
  PluginReloadEvent,
  PluginSummary,
  PluginSourceInspection,
  PluginUpdateStatus,
  ReloadSummary,
} from './types';

export type InstallPluginInput =
  | { readonly source: string; readonly expectedDigest?: string }
  | {
      readonly marketplaceId: string;
      readonly expectedVersion?: string;
      readonly expectedSha256?: string;
      readonly marketplaceSource?: string;
      readonly migrateFrom?: string;
    };

export interface SetPluginEnabledInput {
  readonly id: string;
  readonly enabled: boolean;
}

export interface SetPluginMcpServerEnabledInput {
  readonly id: string;
  readonly server: string;
  readonly enabled: boolean;
}

export interface RemovePluginInput {
  readonly id: string;
}

export interface GetPluginInfoInput {
  readonly id: string;
  readonly locale?: string;
}

export interface PreviewPluginInput {
  readonly marketplaceId: string;
  readonly expectedVersion?: string;
  readonly expectedSha256?: string;
  readonly marketplaceSource?: string;
  readonly locale?: string;
}

export interface InspectPluginSourceInput {
  readonly source: string;
  readonly locale?: string;
}

export type PluginInstallOperationStatus = 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';
export type PluginInstallOperationStage = 'queued' | PluginInstallProgressStage | 'completed' | 'failed' | 'cancelled';

export interface PluginInstallOperationLog { readonly at: string; readonly stage: PluginInstallOperationStage; readonly message: string; }
export interface PluginInstallOperation {
  readonly requestId: string;
  readonly status: PluginInstallOperationStatus;
  readonly stage: PluginInstallOperationStage;
  readonly logs: readonly PluginInstallOperationLog[];
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly error?: string;
  readonly result?: PluginSummary;
}
export interface StartPluginInstallInput { readonly requestId: string; readonly source: string; readonly expectedDigest?: string; }

export interface IPluginService {
  readonly _serviceBrand: undefined;

  listPlugins(): Promise<readonly PluginSummary[]>;
  inspectPluginSource(input: InspectPluginSourceInput): Promise<PluginSourceInspection>;
  startPluginInstall(input: StartPluginInstallInput): PluginInstallOperation;
  getPluginInstallOperation(requestId: string): PluginInstallOperation | undefined;
  /** Returns true only when cancellation was requested before activation started. */
  cancelPluginInstall(requestId: string): boolean;
  installPlugin(input: InstallPluginInput): Promise<PluginSummary>;
  setPluginEnabled(input: SetPluginEnabledInput): Promise<void>;
  setPluginMcpServerEnabled(input: SetPluginMcpServerEnabledInput): Promise<void>;
  removePlugin(input: RemovePluginInput): Promise<void>;
  /** Permanently delete copies kept in the recoverable plugin trash. Returns the number removed. */
  clearTrash(): Promise<number>;
  reloadPlugins(): Promise<ReloadSummary>;
  withMcpServersSuspended<T>(id: string, task: () => Promise<T>): Promise<T>;
  reconcileAvailability(marketplace: PluginMarketplace): Promise<void>;
  getPluginInfo(input: GetPluginInfoInput): Promise<PluginInfo>;
  previewPlugin(input: PreviewPluginInput): Promise<PluginCapabilities>;
  listPluginCommands(): Promise<readonly PluginCommandDef[]>;
  checkUpdates(): Promise<readonly PluginUpdateStatus[]>;
  pluginSkillRoots(): Promise<readonly SkillRoot[]>;
  managedPluginSkillRoots(): Promise<readonly SkillRoot[]>;
  pluginAgentRoots(): Promise<readonly PluginAgentRoot[]>;
  managedPluginAgentRoots(): Promise<readonly PluginAgentRoot[]>;
  enabledSessionStarts(): Promise<readonly EnabledPluginSessionStart[]>;
  enabledSystemPrompts(): Promise<readonly EnabledPluginSystemPrompt[]>;
  enabledMcpServers(): Promise<Record<string, McpServerConfig>>;
  enabledManagedMcpServers(): Promise<Record<string, McpServerConfig>>;
  mcpServerEntries(): Promise<readonly PluginMcpServerEntry[]>;
  enabledHooks(): Promise<readonly HookDef[]>;
  enabledManagedHooks(): Promise<readonly HookDef[]>;
  hasLoadedSnapshot(): boolean;
  enabledPluginIds(): readonly string[] | undefined;
  readonly onDidReload: Event<PluginReloadEvent>;
  readonly onDidMutate: Event<PluginMutationSummary>;
}

export const IPluginService: ServiceIdentifier<IPluginService> =
  createDecorator<IPluginService>('pluginService');
