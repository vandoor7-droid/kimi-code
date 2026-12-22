import path from 'node:path';

export const LEGACY_USER_DATA_NAMES = {
  stable: 'Kimi Code Solo',
  preview: 'Kimi Code Solo Preview',
  canary: 'Kimi Code Solo Canary',
} as const;

export function legacyUserDataDir(appDataDir: string, options: { canary: boolean; preview: boolean }): string {
  const name = options.canary
    ? LEGACY_USER_DATA_NAMES.canary
    : options.preview
      ? LEGACY_USER_DATA_NAMES.preview
      : LEGACY_USER_DATA_NAMES.stable;
  return path.join(appDataDir, name);
}
