// Solo build: application self-updating is intentionally disabled.
// The release IPC surface remains as a stable no-op so shared renderer code keeps working.

export type UpdateState = 'idle' | 'available' | 'downloading' | 'downloaded' | 'error';

export interface ReleaseNotes {
  zh?: string;
  en?: string;
}

export interface UpdateStatus {
  state: UpdateState;
  version?: string;
  percent?: number;
  message?: string;
  releaseDate?: string;
  releaseNotes?: ReleaseNotes;
}

export type UpdateCheckResult =
  | { outcome: 'available'; version?: string }
  | { outcome: 'latest' }
  | { outcome: 'unsupported' }
  | { outcome: 'error'; message: string };

export const UPDATE_CHECK_TIMED_OUT = 'update check timed out';
export const UPDATE_CHANNEL_UNAVAILABLE = 'update channel unavailable';

export interface RestartDecision {
  readonly proceed: boolean;
  readonly continueSessionIds: readonly string[];
}

export interface UpdateRestartDeps {
  confirmRestart: () => Promise<RestartDecision>;
  prepareSessionContinue: (sessionIds: readonly string[]) => void;
  beforeRestart?: () => Promise<void>;
}

export function initAutoUpdater(_restart: UpdateRestartDeps): void {
  // No-op: Solo is frozen and has no update feed.
}

export function getUpdateStatus(): UpdateStatus {
  return { state: 'idle' };
}

export async function requestUpdateCheck(): Promise<UpdateCheckResult> {
  return { outcome: 'unsupported' };
}

export function requestUpdateDownload(): void {
  // No-op: downloads are disabled.
}

export async function requestUpdateInstall(): Promise<void> {
  // No-op: installation is disabled.
}

export function getUpdateAutoDownload(): boolean {
  return false;
}

export function setUpdateAutoDownload(_enabled: boolean): void {
  // No-op: automatic updates are disabled.
}
