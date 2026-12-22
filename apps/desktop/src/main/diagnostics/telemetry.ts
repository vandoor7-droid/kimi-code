import type { Scope } from '@moonshot-ai/agent-core-v2';

export interface DesktopTelemetryHandle {
  readonly shutdown: () => Promise<void>;
}

export interface DesktopTelemetryIdentity {
  readonly deviceId: string;
}

const DAY_MS = 86_400_000;

export function daysSince(birthtimeMs: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - birthtimeMs) / DAY_MS));
}

export function resetDaysSinceInstallCacheForTests(): void {
  // Retained for compatibility with existing unit tests; Solo has no telemetry cache.
}

export function isTelemetryConsentEnabled(_configValue: unknown, _envValue: string | undefined): boolean {
  return false;
}

/** Solo never installs a cloud appender or sends renderer/main analytics. */
export async function wireDesktopTelemetry(
  _core: Scope,
  _identity: DesktopTelemetryIdentity,
): Promise<DesktopTelemetryHandle | null> {
  return null;
}
