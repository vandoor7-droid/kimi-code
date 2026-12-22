import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  GitError,
  TowerProtocolError,
  TowerStore,
  resolveTowerRepoRoot,
  type TowerState,
} from '#/features/tower/protocol/index';
import { STATE_FILE } from '#/features/tower/protocol/paths';
import { agentTaskInfo } from '#/features/task/agent/handler';
import type { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';

export function newTowerStore(sessionContext: ISessionContext): TowerStore {
  const repoRoot = resolveTowerRepoRoot(sessionContext.cwd);
  return newTowerStoreForSession(repoRoot, sessionContext.sessionId);
}

export function newTowerStoreForSession(repoRoot: string, sessionId: string | undefined): TowerStore {
  const legacyOwner = readLegacyTowerOwner(repoRoot);
  const instanceKey = sessionId === undefined || legacyOwner === sessionId ? undefined : towerInstanceKey(sessionId);
  return new TowerStore(repoRoot, { instanceKey });
}

export function towerInstanceKey(sessionId: string): string {
  return `s${createHash('sha256').update(sessionId).digest('hex').slice(0, 12)}`;
}

function readLegacyTowerOwner(repoRoot: string): string | undefined {
  const statePath = join(repoRoot, STATE_FILE);
  if (!existsSync(statePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as { readonly sessionId?: unknown };
    return typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined;
  } catch {
    return undefined;
  }
}

export const TOWER_MAIN_AGENT_ONLY =
  'Tower orchestration tools are only supported by the main agent.';

export const TOWER_MODE_USER_ENABLED_ONLY =
  'tower mode is not active — only the user can enable it (with /tower on), never the agent. ' +
  'Ask the user to turn tower mode on, then drive the tower protocol.';

export function callerName(agentId: string, store: TowerStore, state: TowerState): string {
  return store.resolveCallerName(state, agentId);
}

export function runningTowerAgentIds(taskExecutor: IAgentToolExecutorService): ReadonlySet<string> {
  return new Set(
    taskExecutor.handlers().flatMap((handler) => {
      const snapshot = handler.snapshot();
      if (snapshot.status !== 'running' && snapshot.status !== 'stopping') return [];
      if (snapshot.fields.task === undefined) return [];
      const info = agentTaskInfo(handler);
      return info.kind === 'agent' && info.agentId !== undefined ? [info.agentId] : [];
    }),
  );
}

export function towerOpPreparation(
  toolName: string,
  description: string,
): ToolPreparation<AgentToolPrepared> {
  return {
    type: 'execute',
    prepared: { description, approvalRule: toolName },
  };
}

export async function runTowerTool(
  execute: () => Promise<ToolReturn>,
): Promise<ToolReturn> {
  try {
    return await execute();
  } catch (error) {
    if (error instanceof TowerProtocolError || error instanceof GitError) {
      return failedToolReturn(error.message);
    }
    throw error;
  }
}

export interface TowerCallerToolContext {
  readonly store: TowerStore;
  readonly state: TowerState;
  readonly caller: string;
}

export interface TowerMessagingToolContext {
  readonly store: TowerStore;
  readonly resolved: Awaited<ReturnType<TowerStore['resolveMessagingCaller']>>;
}

export function runTowerCallerTool(
  sessionContext: ISessionContext,
  agentId: string,
  run: (context: TowerCallerToolContext) => Promise<ToolReturn>,
): Promise<ToolReturn> {
  return runTowerTool(async () => {
    const store = newTowerStore(sessionContext);
    const state = await store.load();
    const caller = callerName(agentId, store, state);
    return run({ store, state, caller });
  });
}

export function runTowerMessagingTool(
  sessionContext: ISessionContext,
  agentId: string,
  run: (context: TowerMessagingToolContext) => Promise<ToolReturn>,
): Promise<ToolReturn> {
  return runTowerTool(async () => {
    const store = newTowerStore(sessionContext);
    const resolved = await store.resolveMessagingCaller(
      await store.loadOrRecover(),
      agentId,
    );
    return run({ store, resolved });
  });
}
