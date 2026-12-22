import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
  blockedErrorMessage,
  isPluginAllowedByPolicy,
  type ManagedPluginDescriptor,
  type ManagedPluginsPolicy,
} from '#/app/managedPolicy/managedPolicy';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { discoverFileSkills } from '#/features/skill/catalog/fileSkillDiscovery';
import type { SkillDiscoveryResult } from '#/features/skill/catalog/skillDiscovery';
import type { SkillRoot } from '#/features/skill/catalog/types';
import { BugIndicatingError, Error2, ErrorCodes, PluginErrors } from '#/errors';
import type { McpServerConfig } from '#/mcpCore/config-schema';

import { downloadZip, extractZip } from './archive';
import { PluginAvailabilityStore } from './availability';
import { loadPluginCommand } from './commands';
import { resolveGithubCommitSha, resolveGithubSource } from './github-resolver';
import { parseManifest, type ParsedManifestResult } from './manifest';
import { PluginPackageCache } from './packageCache';
import { redactPreviewArguments, redactPreviewCommand, sanitizePreviewUrl } from './preview';
import { resolveInstallSource } from './source';
import { readInstalled, writeInstalled, type InstalledRecord } from './store';
import {
  type PluginAgentRoot,
  normalizePluginId,
  type EnabledPluginSessionStart,
  type EnabledPluginSystemPrompt,
  type PluginCapabilities,
  type PluginCapabilityState,
  type PluginCommandDef,
  type PluginGithubMetadata,
  type PluginInfo,
  type PluginInstallProgress,
  type PluginInterface,
  type PluginMcpServerEntry,
  type PluginMcpServerInfo,
  type PluginOrigin,
  type PluginSkillInfo,
  type PluginRecord,
  type PluginSource,
  type PluginSourceInspection,
  type PluginSummary,
  type PluginUpdateStatus,
  type ReloadSummary,
} from './types';

export interface PluginManagerOptions {
  readonly kimiHomeDir: string;
  readonly client?: 'desktop' | 'cli';
  readonly platform?: NodeJS.Platform;
  readonly availability?: PluginAvailabilityStore;
  readonly discoverSkills?: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
  readonly managedPlugins?: () => readonly ManagedPluginDescriptor[];
  readonly pluginsPolicy?: () => ManagedPluginsPolicy;
}

export interface PluginInstallOptions {
  readonly expectedSha256?: string;
  /** Digest returned by inspectSource. Installation aborts if the resolved source content differs. */
  readonly expectedDigest?: string;
  readonly expectedPluginId?: string;
  readonly origin?: PluginOrigin;
  readonly catalogId?: string;
  readonly marketplaceSource?: string;
  readonly migrateFrom?: string;
  readonly requiredSkill?: string;
  readonly fetchImpl?: typeof fetch;
  /** Cooperative cancellation; honored before activation begins. */
  readonly signal?: AbortSignal;
  /** Receives coarse, user-safe installation stages. Never contains source credentials. */
  readonly onProgress?: (progress: PluginInstallProgress) => void;
  /** Explicit opt-out for fresh installs: install only, leave activation to the user. Existing enablement is preserved. */
  readonly enableOnInstall?: boolean;
}

export interface PluginInspectionOptions {
  readonly expectedSha256: string;
  readonly expectedPluginId: string;
  readonly locale?: string;
  readonly fetchImpl?: typeof fetch;
}

interface ManagedPluginCopy {
  readonly root: string;
  readonly previousRoot?: string;
  readonly created?: boolean;
}

interface RequiredPluginSkill {
  readonly pluginId: string;
  readonly name: string;
}

export interface PluginInstallReloadResult {
  readonly record: PluginRecord;
  readonly summary: ReloadSummary;
}

type PluginInspection = Pick<
  PluginRecord,
  'id' | 'capabilities' | 'manifest' | 'interfaceLocales' | 'skills'
>;

const INSPECTION_CACHE_LIMIT = 20;

/** Bundled official plugins in Kimi Code Light are immutable and hidden from the user plugin manager. */
const SOLO_BUILTIN_PLUGIN_IDS: ReadonlySet<string> = new Set([
  'kimi-browser-extension',
  'kimi-cu-win',
  'mobile-app-building',
  'kimi-word',
  'kimi-excel',
  'kimi-pdf',
]);

export class PluginManager {
  private readonly kimiHomeDir: string;
  private readonly client: 'desktop' | 'cli';
  private readonly platform: NodeJS.Platform;
  private readonly availability: PluginAvailabilityStore;
  private readonly discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
  private readonly managedPlugins: () => readonly ManagedPluginDescriptor[];
  private readonly pluginsPolicy: () => ManagedPluginsPolicy;
  private readonly packages: PluginPackageCache;
  private readonly inspections = new Map<string, PluginInspection>();
  private readonly inspectionLoads = new Map<string, Promise<PluginInspection>>();
  private userRecords = new Map<string, PluginRecord>();
  private managedRecords = new Map<string, PluginRecord>();

  constructor(options: PluginManagerOptions) {
    this.kimiHomeDir = options.kimiHomeDir;
    this.client = options.client ?? 'cli';
    this.platform = options.platform ?? process.platform;
    this.availability = options.availability ?? new PluginAvailabilityStore(options.kimiHomeDir);
    this.discoverSkills = options.discoverSkills ?? discoverFileSkills;
    this.managedPlugins = options.managedPlugins ?? (() => []);
    this.pluginsPolicy = options.pluginsPolicy ?? (() => ({}));
    this.packages = new PluginPackageCache(options.kimiHomeDir);
  }

  async load(): Promise<void> {
    await this.availability.refresh();
    const [file, managed] = await Promise.all([
      readInstalled(this.kimiHomeDir),
      this.loadManagedRecords(),
    ]);
    const next = new Map<string, PluginRecord>();
    for (const entry of file.plugins) {
      next.set(entry.id, await this.materialize(entry));
    }
    this.userRecords = next;
    this.managedRecords = managed;
  }

  private recordAvailable(record: PluginRecord): boolean {
    return this.availability.supports(record, this.client, this.platform);
  }

  private recordAllowed(record: PluginRecord): boolean {
    return isPluginAllowedByPolicy(this.pluginsPolicy(), record.id, record.managed === true);
  }

  private requireAvailable(record: PluginRecord): void {
    if (!this.recordAvailable(record)) throw pluginNotFound(record.id);
  }

  private assertMutablePlugin(id: string): void {
    const key = normalizePluginId(id);
    if (SOLO_BUILTIN_PLUGIN_IDS.has(key)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${key}" is built into Kimi Code Light and cannot be installed, enabled, disabled, updated, or removed.`,
        { details: { id: key } },
      );
    }
    if (this.managedPlugins().some((descriptor) => descriptor.id === key)) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(`plugin "${key}" is managed by your organization`),
        { details: { id: key } },
      );
    }
    if (!isPluginAllowedByPolicy(this.pluginsPolicy(), key, false)) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(`plugin "${key}" is not allowed`),
        { details: { id: key } },
      );
    }
  }

  private activeRecords(): Map<string, PluginRecord> {
    const merged = new Map<string, PluginRecord>();
    for (const [id, record] of this.managedRecords) {
      if (this.recordAllowed(record) && this.recordAvailable(record)) merged.set(id, record);
    }
    for (const [id, record] of this.userRecords) {
      if (merged.has(id)) continue;
      if (!this.recordAllowed(record) || !this.recordAvailable(record)) continue;
      merged.set(id, record);
    }
    return merged;
  }

  private async loadManagedRecords(): Promise<Map<string, PluginRecord>> {
    const next = new Map<string, PluginRecord>();
    for (const descriptor of this.managedPlugins()) {
      const parsed = await parseManifest(descriptor.root);
      if (parsed.manifest === undefined || parsed.diagnostics.some((d) => d.severity === 'error')) {
        const message =
          parsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'no manifest';
        throw new Error2(
          ManagedPolicyErrors.codes.MANAGED_POLICY_INVALID,
          `Invalid managed plugin at ${descriptor.root}: ${message}`,
          { details: { path: descriptor.manifestPath } },
        );
      }
      const stats = await stat(descriptor.manifestPath).catch(() => undefined);
      const record = await recordFrom({
        id: descriptor.id,
        root: descriptor.root,
        enabled: true,
        installedAt: stats?.mtime.toISOString() ?? new Date(0).toISOString(),
        source: 'local-path',
        origin: 'custom',
        managed: true,
        parsed,
        discoverSkills: this.discoverSkills,
      });
      next.set(record.id, record);
    }
    return next;
  }

  list(): readonly PluginRecord[] {
    return [...this.activeRecords().values()].toSorted((a, b) => a.id.localeCompare(b.id));
  }

  get(id: string): PluginRecord | undefined {
    return this.activeRecords().get(normalizePluginId(id));
  }

  async install(source: string, options: PluginInstallOptions = {}): Promise<PluginRecord> {
    return this.installInternal(source, options, false);
  }

  async installAndReload(
    source: string,
    options: PluginInstallOptions = {},
  ): Promise<PluginInstallReloadResult> {
    return this.installInternal(source, options, true);
  }

  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: false,
  ): Promise<PluginRecord>;
  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: true,
  ): Promise<PluginInstallReloadResult>;
  private async installInternal(
    source: string,
    options: PluginInstallOptions,
    reloadAfterInstall: boolean,
  ): Promise<PluginRecord | PluginInstallReloadResult> {
    throwIfInstallCancelled(options.signal);
    options.onProgress?.({ stage: 'resolving', message: 'Resolving plugin source' });
    const resolved = resolveInstallSource(source);
    const localZipArchive =
      resolved.kind === 'local-path' && path.extname(resolved.path).toLowerCase() === '.zip';
    const migrateFrom =
      options.migrateFrom === undefined ? undefined : normalizePluginId(options.migrateFrom);
    if (migrateFrom !== undefined) this.assertMutablePlugin(migrateFrom);
    const legacy = migrateFrom === undefined ? undefined : this.userRecords.get(migrateFrom);
    if (options.expectedSha256 !== undefined && resolved.kind !== 'zip-url' && !localZipArchive) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Marketplace plugin installation requires an HTTP(S) ZIP source',
        { details: { source } },
      );
    }

    let sourceRoot: string;
    let originalSource: string;
    let sourceType: PluginSource;
    let zipTmpDir: string | undefined;
    let managedCopy: ManagedPluginCopy | undefined;
    let github: PluginGithubMetadata | undefined;
    const previousRecords = this.userRecords;
    let persisted = false;

    try {
      let sourceDigest: string | undefined;
      if (resolved.kind === 'local-path' && path.extname(resolved.path).toLowerCase() !== '.zip') {
        options.onProgress?.({ stage: 'verifying', message: 'Reading local plugin directory' });
        sourceRoot = await normalizeInstallRoot(resolved.path);
        originalSource = resolved.path;
        sourceType = 'local-path';
      } else {
        const localZip = resolved.kind === 'local-path';
        originalSource = source.trim();
        sourceType = resolved.kind === 'github' ? 'github' : 'zip-url';
        const zipUrl =
          localZip
            ? resolved.path
            : resolved.kind === 'github'
            ? await (async () => {
                const resolution = await resolveGithubSource(resolved);
                const installedSha = await installedGithubSha(
                  resolved.owner,
                  resolved.repo,
                  resolution.ref,
                );
                github = {
                  owner: resolved.owner,
                  repo: resolved.repo,
                  ref: resolution.ref,
                  installedSha,
                };
                if (installedSha !== undefined) {
                  return `https://codeload.github.com/${resolved.owner}/${resolved.repo}/zip/${installedSha}`;
                }
                return resolution.tarballUrl;
              })()
            : resolved.path;
        let zipBuffer: Buffer | undefined;
        if (localZip) {
          options.onProgress?.({ stage: 'verifying', message: 'Reading local plugin archive' });
          try {
            zipBuffer = await readFile(resolved.path);
          } catch (error) {
            throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Plugin archive does not exist: ${resolved.path}`, { cause: error, details: { path: resolved.path } });
          }
        }
        if (localZip) sourceType = 'local-zip';
        if (!localZip) options.onProgress?.({ stage: 'downloading', message: 'Downloading plugin archive' });
        const buffer =
          zipBuffer ?? (
          options.expectedSha256 === undefined
            ? await downloadZip(zipUrl, options.signal, options.fetchImpl)
            : await this.packages.load(zipUrl, {
                expectedSha256: options.expectedSha256,
                expectedPluginId: options.expectedPluginId,
                fetchImpl: options.fetchImpl,
              })
        );
        throwIfInstallCancelled(options.signal);
        options.onProgress?.({ stage: 'verifying', message: 'Verifying archive digest' });
        sourceDigest = createHash('sha256').update(buffer).digest('hex');
        if (
          options.expectedSha256 !== undefined &&
          sourceDigest !== options.expectedSha256.toLowerCase()
        ) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin archive SHA-256 mismatch: expected ${options.expectedSha256}, got ${sourceDigest}`,
            {
              details: {
                expectedSha256: options.expectedSha256,
                actualSha256: sourceDigest,
                expectedPluginId: options.expectedPluginId,
              },
            },
          );
        }
        throwIfInstallCancelled(options.signal);
        options.onProgress?.({ stage: 'extracting', message: 'Extracting plugin archive' });
        zipTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-zip-'));
        sourceRoot = await extractZip(buffer, zipTmpDir);
        throwIfInstallCancelled(options.signal);
      }

      if (sourceDigest === undefined) options.onProgress?.({ stage: 'verifying', message: 'Hashing local plugin directory' });
      if (options.expectedDigest !== undefined) {
        const actual = sourceDigest ?? await hashPluginTree(sourceRoot);
        if (actual !== options.expectedDigest) {
          throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, 'Plugin source changed since inspection; run inspection again before installing', { details: { expectedDigest: options.expectedDigest, actualDigest: actual } });
        }
      }

      throwIfInstallCancelled(options.signal);
      options.onProgress?.({ stage: 'verifying', message: 'Parsing plugin manifest' });
      const parsed = await parseManifest(sourceRoot);
      if (parsed.manifest === undefined) {
        const msg =
          parsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'no manifest';
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          sourceType === 'local-path'
            ? `Cannot install plugin at ${sourceRoot}: ${msg}`
            : `Cannot install plugin from ${originalSource}: ${msg}`,
          { details: { sourceType } },
        );
      }
      if (
        options.expectedPluginId !== undefined &&
        normalizePluginId(parsed.manifest.name) !== normalizePluginId(options.expectedPluginId)
      ) {
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Plugin manifest ID mismatch: expected "${options.expectedPluginId}", got "${parsed.manifest.name}"`,
          {
            details: {
              expectedPluginId: options.expectedPluginId,
              actualPluginId: parsed.manifest.name,
            },
          },
        );
      }

      const id = normalizePluginId(parsed.manifest.name);
      const existingRootBeforeInstall = this.userRecords.get(id)?.root;
      if (migrateFrom === id) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin migration source and target must differ (both are "${id}")`,
          { details: { migrateFrom, pluginId: id } },
        );
      }
      this.assertMutablePlugin(id);
      throwIfInstallCancelled(options.signal);
      options.onProgress?.({ stage: 'activating', message: 'Activating plugin files' });
      managedCopy = await copyPluginToManagedRoot(
        this.kimiHomeDir,
        id,
        sourceRoot,
        parsed.manifest.version,
        existingRootBeforeInstall,
      );
      const normalizedRoot = managedCopy.root;
      const managedParsed = await parseManifest(normalizedRoot);
      const existing = this.userRecords.get(id);
      const now = new Date().toISOString();
      const record = await recordFrom({
        id,
        root: normalizedRoot,
        enabled: existing?.enabled ?? legacy?.enabled ?? options.enableOnInstall !== false,
        installedAt: existing?.installedAt ?? legacy?.installedAt ?? now,
        updatedAt: now,
        originalSource,
        source: sourceType,
        origin: options.origin ?? legacy?.origin ?? 'custom',
        catalogId: options.catalogId,
        marketplaceSource: options.marketplaceSource ?? existing?.marketplaceSource ?? legacy?.marketplaceSource,
        capabilities: existing?.capabilities ?? legacy?.capabilities,
        github,
        parsed: managedParsed,
        requiredSkill: options.requiredSkill,
        discoverSkills: this.discoverSkills,
      });
      const next = new Map(this.userRecords);
      if (migrateFrom !== undefined) next.delete(migrateFrom);
      next.set(id, record);
      await this.persist(next);
      this.userRecords = next;
      persisted = true;
      let result: PluginRecord | PluginInstallReloadResult = record;
      if (reloadAfterInstall) {
        const requiredSkill =
          options.requiredSkill === undefined
            ? undefined
            : { pluginId: id, name: options.requiredSkill };
        const summary = await this.reload(requiredSkill);
        const targetErrors = summary.errors.filter((entry) => entry.id === id);
        if (targetErrors.length > 0) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" failed to reload after installation: ${targetErrors.map((entry) => `${entry.id}: ${entry.message}`).join('; ')}`,
            { details: { pluginId: id, errors: targetErrors } },
          );
        }
        const installedRecord = this.userRecords.get(id);
        if (installedRecord === undefined) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" is missing after installation reload`,
            { details: { pluginId: id, errors: summary.errors } },
          );
        }
        if (
          options.requiredSkill !== undefined &&
          (installedRecord.state !== 'ok' || installedRecord.manifest === undefined)
        ) {
          throw new Error2(
            ErrorCodes.PLUGIN_LOAD_FAILED,
            `Plugin "${id}" is not healthy after installation reload`,
            { details: { pluginId: id, diagnostics: installedRecord.diagnostics } },
          );
        }
        result = { record: installedRecord, summary };
      }
      if (managedCopy.previousRoot !== undefined) {
        await rm(managedCopy.previousRoot, { recursive: true, force: true }).catch(() => undefined);
      }
      managedCopy = undefined;
      return result;
    } catch (error) {
      const restorationErrors: unknown[] = [];
      if (persisted) {
        try {
          await this.persist(previousRecords);
        } catch (restoreError) {
          restorationErrors.push(restoreError);
        }
        this.userRecords = previousRecords;
      }
      if (managedCopy !== undefined) {
        try {
          await rollbackManagedPluginCopy(managedCopy);
        } catch (rollbackError) {
          restorationErrors.push(rollbackError);
        }
      }
      if (restorationErrors.length > 0) {
        const message =
          'Plugin installation failed and the previous plugin state could not be fully restored';
        throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, message, {
          cause: new AggregateError([error, ...restorationErrors], message, { cause: error }),
        });
      }
      throw error;
    } finally {
      if (zipTmpDir !== undefined) {
        await rm(zipTmpDir, { recursive: true, force: true });
      }
    }
  }

  private requireMutableUserRecord(id: string): { key: string; current: PluginRecord } {
    const key = normalizePluginId(id);
    this.assertMutablePlugin(key);
    const current = this.userRecords.get(key);
    if (current === undefined) throw pluginNotFound(id);
    this.requireAvailable(current);
    return { key, current };
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    if (current.enabled === enabled) return;
    const next = new Map(this.userRecords);
    next.set(key, { ...current, enabled, updatedAt: new Date().toISOString() });
    await this.persist(next);
    this.userRecords = next;
  }

  async setMcpServerEnabled(id: string, server: string, enabled: boolean): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    if (current.manifest?.mcpServers?.[server] === undefined) {
      throw new Error2(
        ErrorCodes.MCP_SERVER_NOT_FOUND,
        `Plugin "${id}" does not declare MCP server "${server}"`,
        { details: { id, server } },
      );
    }
    const currentMcpServers = current.capabilities?.mcpServers ?? {};
    const nextCapabilities: PluginCapabilityState = {
      ...current.capabilities,
      mcpServers: {
        ...currentMcpServers,
        [server]: { enabled },
      },
    };
    const next = new Map(this.userRecords);
    next.set(key, {
      ...current,
      capabilities: nextCapabilities,
      updatedAt: new Date().toISOString(),
    });
    await this.persist(next);
    this.userRecords = next;
  }

  async remove(id: string): Promise<void> {
    const { key, current } = this.requireMutableUserRecord(id);
    const next = new Map(this.userRecords);
    next.delete(key);
    const trashRoot = path.join(this.kimiHomeDir, 'plugins', 'trash');
    await mkdir(trashRoot, { recursive: true });
    const trashPath = path.join(trashRoot, `${key}-${Date.now()}`);
    let movedToTrash = false;
    try {
      await rename(current.root, trashPath);
      movedToTrash = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      await this.persist(next);
    } catch (error) {
      if (movedToTrash) await rename(trashPath, current.root).catch(() => undefined);
      throw error;
    }
    this.userRecords = next;
  }

  /** Permanently removes staged copies that were moved to the recoverable trash on uninstall/update. */
  async clearTrash(): Promise<number> {
    const trashRoot = path.join(this.kimiHomeDir, 'plugins', 'trash');
    let entries: string[];
    try {
      entries = await readdir(trashRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    if (entries.length === 0) return 0;
    await rm(trashRoot, { recursive: true, force: true });
    return entries.length;
  }

  async checkUpdates(): Promise<readonly PluginUpdateStatus[]> {
    const records = [...this.userRecords.values()].filter(
      (record) =>
        this.recordAllowed(record) &&
        this.recordAvailable(record) &&
        ((record.source === 'github' && record.github !== undefined) ||
          ((record.source === 'local-path' || record.source === 'local-zip' || record.source === 'zip-url') &&
            record.originalSource !== undefined)),
    );
    const results = await Promise.all(
      records.map(async (record) => {
        try {
          if (record.source === 'github') return await checkGithubUpdate(record);
          return record.source === 'local-path'
            ? await checkLocalPathUpdate(record)
            : await checkArchiveUpdate(record);
        } catch {
          return undefined;
        }
      }),
    );
    return results
      .filter((result): result is PluginUpdateStatus => result !== undefined)
      .toSorted((a, b) => a.id.localeCompare(b.id));
  }

  async reload(requiredSkill?: RequiredPluginSkill): Promise<ReloadSummary> {
    const prevIds = new Set(this.list().map((record) => record.id));
    await this.availability.refresh();
    const [file, managed] = await Promise.all([
      readInstalled(this.kimiHomeDir),
      this.loadManagedRecords(),
    ]);
    const next = new Map<string, PluginRecord>();
    const errors: Array<{ id: string; message: string }> = [];
    for (const entry of file.plugins) {
      try {
        next.set(
          entry.id,
          await this.materialize(
            entry,
            entry.id === requiredSkill?.pluginId ? requiredSkill.name : undefined,
          ),
        );
      } catch (error) {
        errors.push({ id: entry.id, message: (error as Error).message });
      }
    }
    this.userRecords = next;
    this.managedRecords = managed;
    const nextIds = new Set(this.list().map((record) => record.id));
    const added: string[] = [];
    for (const id of nextIds) if (!prevIds.has(id)) added.push(id);
    const removed: string[] = [];
    for (const id of prevIds) if (!nextIds.has(id)) removed.push(id);
    return { added, removed, errors };
  }

  enabledHooks(managed = false): readonly HookDef[] {
    const out: HookDef[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      for (const hook of record.manifest.hooks ?? []) {
        out.push({
          ...hook,
          cwd: record.root,
          env: {
            KIMI_CODE_HOME: this.kimiHomeDir,
            KIMI_PLUGIN_ROOT: record.root,
          },
        });
      }
    }
    return out;
  }

  enabledManagedHooks(): readonly HookDef[] {
    return this.enabledHooks(true);
  }

  async enabledCommands(): Promise<readonly PluginCommandDef[]> {
    const out: PluginCommandDef[] = [];
    for (const record of this.activeRecords().values()) {
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      for (const entry of record.manifest.commands ?? []) {
        const def = await loadPluginCommand({
          commandPath: entry.path,
          pluginId: record.id,
          fallbackName: entry.name,
        });
        if (def !== undefined) out.push(def);
      }
    }
    return out;
  }

  pluginSkillRoots(managed = false): readonly SkillRoot[] {
    const roots: SkillRoot[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      for (const dir of record.manifest.skills ?? []) {
        roots.push({
          path: dir,
          source: 'extra',
          plugin: { id: record.id, instructions: record.skillInstructions },
          scanMode: record.manifest.rootSkillFallback ? 'root-skill-only' : undefined,
        });
      }
    }
    return roots;
  }

  managedPluginSkillRoots(): readonly SkillRoot[] {
    return this.pluginSkillRoots(true);
  }

  pluginAgentRoots(managed = false): readonly PluginAgentRoot[] {
    const roots: PluginAgentRoot[] = [];
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      for (const dir of record.manifest.agents ?? []) {
        roots.push({ path: dir, source: 'plugin' });
      }
    }
    return roots;
  }

  managedPluginAgentRoots(): readonly PluginAgentRoot[] {
    return this.pluginAgentRoots(true);
  }

  enabledSessionStarts(): readonly EnabledPluginSessionStart[] {
    const out: EnabledPluginSessionStart[] = [];
    for (const record of this.activeRecords().values()) {
      if (!record.enabled || record.state !== 'ok') continue;
      const skill = record.manifest?.sessionStart?.skill;
      if (skill === undefined) continue;
      out.push({ pluginId: record.id, skillName: skill });
    }
    return out;
  }

  enabledSystemPrompts(): readonly EnabledPluginSystemPrompt[] {
    const out: EnabledPluginSystemPrompt[] = [];
    for (const record of this.activeRecords().values()) {
      if (record.managed === true) continue;
      if (!record.enabled || record.state !== 'ok') continue;
      const content = record.manifest?.systemPrompt;
      if (content === undefined) continue;
      out.push({ pluginId: record.id, content });
    }
    return out;
  }

  enabledMcpServers(managed = false): Record<string, McpServerConfig> {
    const out: Record<string, McpServerConfig> = {};
    for (const record of this.activeRecords().values()) {
      if ((record.managed === true) !== managed) continue;
      if (!record.enabled || record.state !== 'ok' || record.manifest === undefined) continue;
      for (const [name, config] of Object.entries(record.manifest.mcpServers ?? {})) {
        if (!isMcpServerEnabled(record, name, config)) continue;
        out[pluginMcpRuntimeName(record.id, name)] = withPluginMcpRuntime(
          withMcpServerEnabled(config, true),
          record.root,
          this.kimiHomeDir,
        );
      }
    }
    return out;
  }

  enabledManagedMcpServers(): Record<string, McpServerConfig> {
    return this.enabledMcpServers(true);
  }

  mcpServerEntries(): readonly PluginMcpServerEntry[] {
    const out: PluginMcpServerEntry[] = [];
    for (const record of this.activeRecords().values()) {
      if (record.state !== 'ok' || record.manifest === undefined) continue;
      for (const [name, config] of Object.entries(record.manifest.mcpServers ?? {})) {
        const enabled = record.enabled && isMcpServerEnabled(record, name, config);
        const effective = withPluginMcpRuntime(
          withMcpServerEnabled(config, enabled),
          record.root,
          this.kimiHomeDir,
        );
        out.push({
          name: pluginMcpRuntimeName(record.id, name),
          config: effective,
          pluginId: record.id,
          serverName: name,
          managed: record.managed === true,
        });
      }
    }
    return out;
  }

  summaries(): readonly PluginSummary[] {
    return this.list().map((record) => recordToSummary(record));
  }

  info(id: string, locale?: string): PluginInfo | undefined {
    const record = this.get(id);
    return record === undefined ? undefined : recordToInfo(record, locale);
  }

  async inspect(
    source: string,
    options: PluginInspectionOptions,
  ): Promise<PluginCapabilities> {
    const resolved = resolveInstallSource(source);
    if (resolved.kind !== 'zip-url') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Marketplace plugin inspection requires an HTTP(S) ZIP source',
        { details: { source } },
      );
    }
    const cacheKey = `${options.expectedSha256.toLowerCase()}:${options.expectedPluginId}`;
    const cached = this.inspections.get(cacheKey);
    if (cached !== undefined) {
      this.inspections.delete(cacheKey);
      this.inspections.set(cacheKey, cached);
      return pluginCapabilities(cached, options.locale);
    }
    const pending = this.inspectionLoads.get(cacheKey);
    if (pending !== undefined) return pluginCapabilities(await pending, options.locale);
    const load = this.inspectArchive(resolved.path, options);
    this.inspectionLoads.set(cacheKey, load);
    try {
      const record = await load;
      this.inspections.set(cacheKey, record);
      if (this.inspections.size > INSPECTION_CACHE_LIMIT) {
        const oldest = this.inspections.keys().next().value;
        if (oldest !== undefined) this.inspections.delete(oldest);
      }
      return pluginCapabilities(record, options.locale);
    } finally {
      if (this.inspectionLoads.get(cacheKey) === load) this.inspectionLoads.delete(cacheKey);
    }
  }

  /** Inspect a custom install source without writing to the plugin store or loading executable code. */
  async inspectSource(source: string, locale?: string): Promise<PluginSourceInspection> {
    const resolved = resolveInstallSource(source);
    let sourceRoot: string;
    let sourceType: PluginSource;
    let digest: string;
    let temporary: string | undefined;
    let sourceLabel = 'Local directory';
    let sourceRef: string | undefined;
    if (resolved.kind === 'local-path' && path.extname(resolved.path).toLowerCase() !== '.zip') {
      sourceRoot = await normalizeInstallRoot(resolved.path);
      sourceType = 'local-path';
      digest = await hashPluginTree(sourceRoot);
    } else {
      const localZip = resolved.kind === 'local-path';
      if (localZip) sourceLabel = 'Local ZIP archive';
      let buffer: Buffer;
      if (localZip) {
        try {
          buffer = await readFile(resolved.path);
        } catch (error) {
          throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Plugin archive does not exist: ${resolved.path}`, { cause: error, details: { path: resolved.path } });
        }
      } else {
      if (resolved.kind === 'github') {
        const resolution = await resolveGithubSource(resolved);
        const installedSha = await installedGithubSha(resolved.owner, resolved.repo, resolution.ref);
        const archiveUrl =
          installedSha === undefined
            ? resolution.tarballUrl
            : `https://codeload.github.com/${resolved.owner}/${resolved.repo}/zip/${installedSha}`;
        buffer = await downloadZip(archiveUrl);
        sourceLabel = `${resolved.owner}/${resolved.repo}`;
        sourceRef = `${resolution.ref.kind}:${resolution.ref.value}`;
      } else {
        buffer = await downloadZip(resolved.path);
        sourceLabel = new URL(resolved.path).hostname;
      }
      }
      digest = createHash('sha256').update(buffer).digest('hex');
      sourceType = localZip ? 'local-zip' : resolved.kind === 'github' ? 'github' : 'zip-url';
      temporary = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-source-inspect-'));
      sourceRoot = await extractZip(buffer, temporary);
    }
    try {
      const parsed = await parseManifest(sourceRoot);
      if (parsed.manifest === undefined) {
        const msg = parsed.diagnostics.find((d) => d.severity === 'error')?.message ?? 'no manifest';
        throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, `Cannot inspect plugin source: ${msg}`, { details: { sourceType } });
      }
      const id = normalizePluginId(parsed.manifest.name);
      this.assertMutablePlugin(id);
      const record = await recordFrom({ id, root: sourceRoot, enabled: false, installedAt: new Date(0).toISOString(), source: sourceType, origin: 'custom', parsed, discoverSkills: this.discoverSkills });
      if (record.state === 'error' || record.manifest === undefined) {
        throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, `Plugin "${id}" has an invalid manifest`, { details: { pluginId: id, diagnostics: record.diagnostics } });
      }
      const summary = recordToSummary(record);
      const manifest = record.manifest;
      const hooks = (manifest.hooks ?? []).map((hook) => ({
        event: hook.event,
        ...(hook.matcher === undefined ? {} : { matcher: hook.matcher }),
        command: redactPreviewCommand(hook.command),
        ...(hook.timeout === undefined ? {} : { timeoutSeconds: hook.timeout }),
      }));
      const mcpServers = pluginMcpServersInfo(record, locale).map((server) => ({
        ...server,
        ...(server.command === undefined ? {} : { command: redactPreviewCommand(server.command) }),
        ...(server.args === undefined ? {} : { args: redactPreviewArguments(server.args) }),
        ...(server.url === undefined ? {} : { url: sanitizePreviewUrl(server.url) }),
      }));
      return { id, displayName: summary.displayName, version: manifest.version, description: manifest.description, authorName: manifest.author?.name, homepage: manifest.homepage, license: manifest.license, source: sourceType, sourceLabel, sourceRef, digest, alreadyInstalled: this.userRecords.has(id) || this.managedRecords.has(id), agentCount: manifest.agents?.length ?? 0, commandCount: manifest.commands?.length ?? 0, hookCount: manifest.hooks?.length ?? 0, hooks, platforms: [], systemPromptBytes: Buffer.byteLength(manifest.systemPrompt ?? '', 'utf8'), skillInstructionsBytes: Buffer.byteLength(manifest.skillInstructions ?? '', 'utf8'), skills: pluginSkillsInfo(record, locale), mcpServers, diagnostics: record.diagnostics };
    } finally {
      if (temporary !== undefined) await rm(temporary, { recursive: true, force: true });
    }
  }

  private async inspectArchive(
    source: string,
    options: PluginInspectionOptions,
  ): Promise<PluginInspection> {
    const buffer = await this.packages.load(source, {
      expectedSha256: options.expectedSha256,
      expectedPluginId: options.expectedPluginId,
      fetchImpl: options.fetchImpl,
    });
    const zipTmpDir = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-inspect-'));
    try {
      const sourceRoot = await extractZip(buffer, zipTmpDir);
      const parsed = await parseManifest(sourceRoot);
      if (parsed.manifest === undefined) {
        const message =
          parsed.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
          'no manifest';
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Cannot inspect plugin from ${source}: ${message}`,
          { details: { source } },
        );
      }
      if (normalizePluginId(parsed.manifest.name) !== normalizePluginId(options.expectedPluginId)) {
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Plugin manifest ID mismatch: expected "${options.expectedPluginId}", got "${parsed.manifest.name}"`,
          {
            details: {
              expectedPluginId: options.expectedPluginId,
              actualPluginId: parsed.manifest.name,
            },
          },
        );
      }
      const record = await recordFrom({
        id: normalizePluginId(parsed.manifest.name),
        root: sourceRoot,
        enabled: true,
        installedAt: new Date(0).toISOString(),
        source: 'zip-url',
        origin: 'marketplace',
        parsed,
        discoverSkills: this.discoverSkills,
      });
      if (record.state === 'error') {
        throw new Error2(
          ErrorCodes.PLUGIN_LOAD_FAILED,
          `Plugin "${record.id}" has an invalid manifest`,
          { details: { pluginId: record.id, diagnostics: record.diagnostics } },
        );
      }
      return {
        id: record.id,
        capabilities: record.capabilities,
        manifest: record.manifest,
        interfaceLocales: record.interfaceLocales,
        skills: record.skills,
      };
    } finally {
      await rm(zipTmpDir, { recursive: true, force: true });
    }
  }

  private async persist(records: ReadonlyMap<string, PluginRecord>): Promise<void> {
    const installed: InstalledRecord[] = [...records.values()].map((record) => ({
      id: record.id,
      root: record.root,
      source: record.source,
      origin: record.origin,
      catalogId: record.catalogId,
      marketplaceSource: record.marketplaceSource,
      enabled: record.enabled,
      installedAt: record.installedAt,
      updatedAt: record.updatedAt,
      originalSource: record.originalSource,
      capabilities: record.capabilities,
      github: record.github,
    }));
    await writeInstalled(this.kimiHomeDir, { version: 1, plugins: installed });
  }

  private async materialize(
    entry: InstalledRecord,
    requiredSkill?: string,
  ): Promise<PluginRecord> {
    const parsed = await parseManifest(entry.root);
    return recordFrom({
      id: entry.id,
      root: entry.root,
      enabled: entry.enabled,
      installedAt: entry.installedAt,
      updatedAt: entry.updatedAt,
      originalSource: entry.originalSource,
      capabilities: entry.capabilities,
      github: entry.github,
      source: entry.source,
      origin: entry.origin === 'marketplace' || entry.origin === 'custom' ? entry.origin : 'unknown',
      catalogId: entry.catalogId,
      marketplaceSource: entry.marketplaceSource,
      parsed,
      requiredSkill,
      discoverSkills: this.discoverSkills,
    });
  }
}

function throwIfInstallCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) {
    throw new Error2(ErrorCodes.PLUGIN_LOAD_FAILED, 'Plugin installation cancelled before activation', { details: { cancelled: true } });
  }
}

async function installedGithubSha(
  owner: string,
  repo: string,
  ref: PluginGithubMetadata['ref'],
): Promise<string | undefined> {
  if (ref.kind === 'sha' && ref.value.length === 40) return ref.value.toLowerCase();
  return resolveGithubCommitSha(owner, repo, ref.value);
}

async function checkGithubUpdate(record: PluginRecord): Promise<PluginUpdateStatus> {
  const github = record.github;
  if (github === undefined)
    throw new BugIndicatingError(`Plugin "${record.id}" has no GitHub metadata`);
  const current = github.ref;
  const pinned = explicitGithubRef(record);

  if (pinned?.kind === 'tag' || pinned?.kind === 'sha') {
    return {
      id: record.id,
      source: 'github',
      current,
      latest: current,
      displayVersion: current.value,
      updateAvailable: false,
    };
  }

  if (pinned?.kind === 'branch') {
    const latestSha = await resolveGithubCommitSha(github.owner, github.repo, pinned.value);
    return {
      id: record.id,
      source: 'github',
      current,
      latest: current,
      displayVersion: latestSha.slice(0, 12),
      updateAvailable: github.installedSha === undefined || github.installedSha !== latestSha,
    };
  }

  const latest = await resolveGithubSource({
    kind: 'github',
    owner: github.owner,
    repo: github.repo,
  });
  let updateAvailable = current.kind !== latest.ref.kind || current.value !== latest.ref.value;
  if (!updateAvailable && (latest.ref.kind === 'branch' || latest.ref.kind === 'tag')) {
    const latestSha = await resolveGithubCommitSha(github.owner, github.repo, latest.ref.value);
    updateAvailable = github.installedSha === undefined || github.installedSha !== latestSha;
  }
  return {
    id: record.id,
    source: 'github',
    current,
    latest: latest.ref,
    displayVersion: latest.displayVersion,
    updateAvailable,
  };
}

async function checkLocalPathUpdate(record: PluginRecord): Promise<PluginUpdateStatus | undefined> {
  if (record.originalSource === undefined) return undefined;
  let sourceRoot: string;
  try {
    sourceRoot = await normalizeInstallRoot(record.originalSource);
    if (!(await stat(sourceRoot)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  const [installedDigest, latestDigest] = await Promise.all([
    hashPluginTree(record.root),
    hashPluginTree(sourceRoot),
  ]);
  let displayVersion = record.manifest?.version ?? latestDigest;
  try {
    const parsed = await parseManifest(sourceRoot);
    if (parsed.manifest?.version !== undefined) displayVersion = parsed.manifest.version;
  } catch {
    // A source changing during a manual check is simply reported as not comparable this time.
    if (installedDigest !== latestDigest) return undefined;
  }
  return {
    id: record.id,
    source: 'local-path',
    current: { kind: 'sha', value: installedDigest },
    latest: { kind: 'sha', value: latestDigest },
    displayVersion,
    updateAvailable: installedDigest !== latestDigest,
  };
}

async function checkArchiveUpdate(record: PluginRecord): Promise<PluginUpdateStatus | undefined> {
  if (record.originalSource === undefined) return undefined;
  if (record.source !== 'local-zip' && record.source !== 'zip-url') return undefined;
  let temporary: string | undefined;
  try {
    const resolved = resolveInstallSource(record.originalSource);
    const buffer = resolved.kind === 'local-path'
      ? await readFile(resolved.path)
      : resolved.kind === 'zip-url'
        ? await downloadZip(resolved.path)
        : undefined;
    if (buffer === undefined) return undefined;
    temporary = await mkdtemp(path.join(tmpdir(), 'kimi-plugin-update-check-'));
    const sourceRoot = await extractZip(buffer, temporary);
    const parsed = await parseManifest(sourceRoot);
    if (parsed.manifest === undefined) return undefined;
    if (normalizePluginId(parsed.manifest.name) !== normalizePluginId(record.id)) return undefined;
    const [installedDigest, latestDigest] = await Promise.all([
      hashPluginTree(record.root),
      hashPluginTree(sourceRoot),
    ]);
    return {
      id: record.id,
      source: record.source,
      current: { kind: 'sha', value: installedDigest },
      latest: { kind: 'sha', value: latestDigest },
      displayVersion: parsed.manifest.version ?? record.manifest?.version ?? latestDigest,
      updateAvailable: installedDigest !== latestDigest,
    };
  } catch {
    return undefined;
  } finally {
    if (temporary !== undefined) await rm(temporary, { recursive: true, force: true });
  }
}

function explicitGithubRef(record: PluginRecord): PluginGithubMetadata['ref'] | undefined {
  const fallback =
    record.github?.ref.kind === 'sha' ||
    (record.github?.ref.kind === 'branch' && record.github.ref.value !== 'HEAD')
      ? record.github.ref
      : undefined;
  if (record.originalSource === undefined) return fallback;
  try {
    const source = resolveInstallSource(record.originalSource);
    return source.kind === 'github' ? source.ref : fallback;
  } catch {
    return fallback;
  }
}

function pluginNotFound(id: string): Error2 {
  return new Error2(PluginErrors.codes.PLUGIN_NOT_FOUND, `Plugin "${id}" is not installed`, {
    details: { id },
  });
}

async function normalizeInstallRoot(rootPath: string): Promise<string> {
  const trimmed = rootPath.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin root must be an absolute path (got "${rootPath}")`,
      { details: { path: rootPath } },
    );
  }
  let resolved: string;
  try {
    resolved = await realpath(trimmed);
  } catch (error) {
    throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Plugin root does not exist: ${trimmed}`, {
      cause: error,
      details: { path: trimmed },
    });
  }
  if (!(await stat(resolved)).isDirectory()) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Plugin root is not a directory: ${trimmed}`, {
      details: { path: trimmed },
    });
  }
  return resolved;
}

async function copyPluginToManagedRoot(
  kimiHomeDir: string,
  id: string,
  sourceRoot: string,
  version?: string,
  existingRoot?: string,
): Promise<ManagedPluginCopy> {
  // Each content-addressed version lives at plugins/managed/<id>/<version>-<digest>.
  // Older versions stay untouched until the new record is persisted and reloaded, so failure can roll back cleanly.
  const pluginDir = path.join(kimiHomeDir, 'plugins', 'managed', id);
  await mkdir(pluginDir, { recursive: true });
  const safeVersion = (version ?? 'unversioned').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40) || 'unversioned';
  const digest = await hashPluginTree(sourceRoot);
  const managedRoot = path.join(pluginDir, `${safeVersion}-${digest}`);
  let exists = true;
  try {
    await stat(managedRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    exists = false;
  }
  if (exists) {
    return { root: await realpath(managedRoot), created: false };
  }
  const stagingRoot = await mkdtemp(path.join(pluginDir, '.staging-'));
  let published = false;
  try {
    await cp(sourceRoot, stagingRoot, { recursive: true });
    await rename(stagingRoot, managedRoot);
    published = true;
    return {
      root: await realpath(managedRoot),
      previousRoot:
        existingRoot !== undefined &&
        existingRoot !== managedRoot &&
        !managedRoot.startsWith(`${existingRoot}${path.sep}`)
          ? existingRoot
          : undefined,
      created: true,
    };
  } catch (error) {
    await rm(published ? managedRoot : stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

async function rollbackManagedPluginCopy(copy: ManagedPluginCopy): Promise<void> {
  if (copy.created !== false) await rm(copy.root, { recursive: true, force: true });
}

async function hashPluginTree(root: string): Promise<string> {
  const hash = createHash('sha256');
  const walk = async (dir: string, relative: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childRel = relative === '' ? entry.name : `${relative}/${entry.name}`;
      const childAbs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        hash.update(`d:${childRel}\0`);
        await walk(childAbs, childRel);
      } else if (entry.isFile()) {
        hash.update(`f:${childRel}\0`);
        hash.update(await readFile(childAbs));
        hash.update('\0');
      }
    }
  };
  await walk(root, '');
  return hash.digest('hex').slice(0, 12);
}

async function recordFrom(input: {
  id: string;
  root: string;
  enabled: boolean;
  installedAt: string;
  updatedAt?: string;
  originalSource?: string;
  capabilities?: PluginCapabilityState;
  github?: PluginGithubMetadata;
  source?: PluginSource;
  origin: PluginOrigin;
  catalogId?: string;
  marketplaceSource?: string;
  managed?: boolean;
  parsed: ParsedManifestResult;
  requiredSkill?: string;
  discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>;
}): Promise<PluginRecord> {
  const { parsed } = input;
  const hasError = parsed.diagnostics.some((d) => d.severity === 'error');
  const state = hasError || parsed.manifest === undefined ? 'error' : 'ok';
  if (input.requiredSkill !== undefined && state === 'error') {
    const message =
      parsed.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
      'manifest is unavailable';
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Plugin "${input.id}" has an unhealthy manifest: ${message}`,
      { details: { pluginId: input.id, diagnostics: parsed.diagnostics } },
    );
  }
  const discovered = await discoverPluginSkills(input.id, parsed.manifest, input.discoverSkills);
  if (
    input.requiredSkill !== undefined &&
    !discovered.skills.some(
      (skill) => skill.name === input.requiredSkill && skill.plugin?.id === input.id,
    )
  ) {
    throw new Error2(
      ErrorCodes.PLUGIN_LOAD_FAILED,
      `Plugin "${input.id}" does not provide required skill "${input.requiredSkill}"`,
      {
        details: {
          pluginId: input.id,
          requiredSkill: input.requiredSkill,
          discoveredSkills: discovered.skills.map((skill) => skill.name),
        },
      },
    );
  }
  return {
    id: input.id,
    root: input.root,
    source: input.source ?? 'local-path',
    origin: input.origin,
    catalogId: input.catalogId,
    marketplaceSource: input.marketplaceSource,
    enabled: input.enabled,
    state,
    installedAt: input.installedAt,
    updatedAt: input.updatedAt,
    originalSource: input.originalSource,
    capabilities: input.capabilities,
    github: input.github,
    skills: discovered.skills.map((skill) => {
      const override = parsed.manifest?.interface?.skillOverrides?.[path.basename(skill.dir)];
      return {
        name: skill.name,
        displayName: override?.displayName,
        description: override?.description ?? skill.description,
        overrideKey: path.basename(skill.dir),
      };
    }),
    skillCount: discovered.skills.length,
    manifest: parsed.manifest,
    interfaceLocales: parsed.interfaceLocales,
    manifestKind: parsed.manifestKind,
    manifestPath: parsed.manifestPath,
    shadowedManifestPath: parsed.shadowedManifestPath,
    diagnostics: parsed.diagnostics,
    skillInstructions: parsed.manifest?.skillInstructions,
    managed: input.managed,
  };
}

function recordToSummary(record: PluginRecord): PluginSummary {
  return {
    id: record.id,
    managed: record.managed,
    displayName: record.manifest?.interface?.displayName ?? record.id,
    description: record.manifest?.description,
    shortDescription: record.manifest?.interface?.shortDescription,
    longDescription: record.manifest?.interface?.longDescription,
    version: record.manifest?.version,
    enabled: record.enabled,
    state: record.state,
    skillCount: record.skillCount,
    mcpServerCount: Object.keys(record.manifest?.mcpServers ?? {}).length,
    enabledMcpServerCount: pluginMcpServersInfo(record).filter((server) => server.enabled).length,
    hookCount: record.manifest?.hooks?.length ?? 0,
    commandCount: record.manifest?.commands?.length ?? 0,
    hasErrors: record.diagnostics.some((d) => d.severity === 'error'),
    source: record.source,
    origin: record.origin,
    catalogId: record.catalogId,
    installedAt: record.installedAt,
    originalSource: record.originalSource,
    github: record.github,
  };
}

function recordToInfo(record: PluginRecord, locale?: string): PluginInfo {
  return {
    ...recordToSummary(record),
    root: record.root,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    manifestKind: record.manifestKind,
    manifestPath: record.manifestPath,
    manifest: record.manifest,
    skills: pluginSkillsInfo(record, locale),
    mcpServers: pluginMcpServersInfo(record, locale),
    shadowedManifestPath: record.shadowedManifestPath,
    diagnostics: record.diagnostics,
  };
}

function pluginCapabilities(
  record: PluginInspection,
  locale?: string,
): PluginCapabilities {
  return {
    skills: pluginSkillsInfo(record, locale),
    mcpServers: pluginMcpServersInfo(record, locale),
  };
}

function pluginSkillsInfo(record: PluginInspection, locale?: string): readonly PluginSkillInfo[] {
  const localized = pluginInterfaceForLocale(record, locale);
  return (record.skills ?? []).map((skill) => {
    const override = localized?.skillOverrides?.[skill.overrideKey];
    return {
      name: skill.name,
      displayName: override?.displayName ?? skill.displayName,
      description: override?.description ?? skill.description,
    };
  });
}

function pluginInterfaceForLocale(record: PluginInspection, locale?: string): PluginInterface | undefined {
  if (locale === undefined) return undefined;
  const entries = Object.entries(record.interfaceLocales ?? {}).map(
    ([key, value]) => [normalizedLocale(key), value] as const,
  );
  const normalized = normalizedLocale(locale);
  const base = normalized.split('-')[0];
  const exact = entries.find(([key]) => key === normalized);
  if (exact !== undefined) return exact[1];
  if (base !== normalized) {
    const baseEntry = entries.find(([key]) => key === base);
    if (baseEntry !== undefined) return baseEntry[1];
  }
  const defaultLocale = record.manifest?.interface?.defaultLocale;
  if (defaultLocale !== undefined && normalizedLocale(defaultLocale).split('-')[0] === base) {
    const normalizedDefault = normalizedLocale(defaultLocale);
    return entries.find(([key]) => key === normalizedDefault)?.[1];
  }
  return entries
    .filter(([key]) => key.split('-')[0] === base)
    .toSorted(([a], [b]) => a.localeCompare(b))[0]?.[1];
}

function normalizedLocale(value: string): string {
  return value.replaceAll('_', '-').toLowerCase();
}

function isMcpServerEnabled(record: PluginInspection, name: string, config: McpServerConfig): boolean {
  return record.capabilities?.mcpServers?.[name]?.enabled ?? config.enabled !== false;
}

function pluginMcpServersInfo(record: PluginInspection, locale?: string): readonly PluginMcpServerInfo[] {
  const localized = pluginInterfaceForLocale(record, locale);
  return Object.entries(record.manifest?.mcpServers ?? {})
    .map(([name, config]) => pluginMcpServerInfo(record, name, config, localized))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function pluginMcpServerInfo(
  record: PluginInspection,
  name: string,
  config: McpServerConfig,
  localized?: PluginInterface,
): PluginMcpServerInfo {
  const baseOverride = record.manifest?.interface?.mcpOverrides?.[name];
  const override = localized?.mcpOverrides?.[name];
  const presentation = {
    displayName: override?.displayName ?? baseOverride?.displayName,
    description: override?.description ?? baseOverride?.description,
    iconUrl: override?.iconUrl ?? baseOverride?.iconUrl,
  };
  if (config.transport === 'http' || config.transport === 'sse') {
    return {
      name,
      ...presentation,
      runtimeName: pluginMcpRuntimeName(record.id, name),
      enabled: isMcpServerEnabled(record, name, config),
      transport: config.transport,
      url: config.url,
      headerKeys: config.headers === undefined ? undefined : Object.keys(config.headers).toSorted(),
    };
  }
  return {
    name,
    ...presentation,
    runtimeName: pluginMcpRuntimeName(record.id, name),
    enabled: isMcpServerEnabled(record, name, config),
    transport: 'stdio',
    command: config.command,
    args: config.args,
    cwd: config.cwd,
    envKeys: config.env === undefined ? undefined : Object.keys(config.env).toSorted(),
  };
}

function pluginMcpRuntimeName(pluginId: string, serverName: string): string {
  return `plugin-${pluginId}:${serverName}`;
}

const KIMI_NODE_FALLBACK_SUBCOMMAND = '__plugin_run_node';

function withMcpServerEnabled(config: McpServerConfig, enabled: boolean): McpServerConfig {
  return { ...config, enabled };
}

function withPluginMcpRuntime(
  config: McpServerConfig,
  pluginRoot: string,
  kimiHomeDir: string,
): McpServerConfig {
  if (config.transport === 'http' || config.transport === 'sse') return config;

  const env = {
    ...config.env,
    KIMI_CODE_HOME: kimiHomeDir,
    KIMI_PLUGIN_ROOT: pluginRoot,
  };

  if (config.command === 'node' && isElectron()) {
    return {
      ...config,
      command: process.execPath,
      args: config.args ?? [],
      cwd: config.cwd ?? pluginRoot,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    };
  }

  if (config.command === 'node' && isKimiNativeBinary()) {
    return {
      ...config,
      command: process.execPath,
      args: [KIMI_NODE_FALLBACK_SUBCOMMAND, ...(config.args ?? [])],
      cwd: config.cwd ?? pluginRoot,
      env,
    };
  }

  return { ...config, cwd: config.cwd ?? pluginRoot, env };
}

function isElectron(): boolean {
  return typeof process.versions['electron'] === 'string';
}

function isKimiNativeBinary(): boolean {
  return !path.basename(process.execPath).toLowerCase().startsWith('node');
}

async function discoverPluginSkills(
  pluginId: string,
  manifest: PluginRecord['manifest'],
  discoverSkills: (roots: readonly SkillRoot[]) => Promise<SkillDiscoveryResult>,
): Promise<SkillDiscoveryResult> {
  const dirs = manifest?.skills ?? [];
  if (dirs.length === 0) {
    return { skills: [], variants: [], skipped: [], scannedRoots: [], scannedDirectories: [] };
  }
  const roots: SkillRoot[] = dirs.map((dir) => ({
    path: dir,
    source: 'extra',
    plugin: { id: pluginId, instructions: manifest?.skillInstructions },
    scanMode: manifest?.rootSkillFallback ? 'root-skill-only' : undefined,
  }));
  return discoverSkills(roots);
}
