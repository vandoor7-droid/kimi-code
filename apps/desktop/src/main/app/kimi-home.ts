import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export type DesktopReleaseVariant = 'stable' | 'preview' | 'canary';

export const OFFICIAL_KIMI_HOME_DIR_NAME = '.kimi-code';
export const LEGACY_KIMI_HOME_DIR_NAME = 'kimi-home';

export function officialKimiHomeDir(homeDir: string = homedir()): string {
  return path.join(homeDir, OFFICIAL_KIMI_HOME_DIR_NAME);
}

export function resolveDesktopKimiHome(options: {
  variant: DesktopReleaseVariant;
  userDataDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
}): string {
  const env = options.env ?? process.env;
  const explicit = env['KIMI_CODE_HOME']?.trim();
  if (explicit !== undefined && explicit !== '') return explicit;
  if (options.variant === 'stable') return officialKimiHomeDir(options.homeDir ?? homedir());
  return path.join(options.userDataDir, LEGACY_KIMI_HOME_DIR_NAME);
}

export type LegacyKimiHomeMigrationOutcome =
  | 'migrated'
  | 'skipped-same-path'
  | 'skipped-source-missing'
  | 'skipped-target-exists';

export const MIGRATION_EXCLUDED_ENTRIES: readonly string[] = ['logs'];

export function migrateLegacyKimiHome(options: {
  sourceDir: string;
  targetDir: string;
  excludeNames?: readonly string[];
}): LegacyKimiHomeMigrationOutcome {
  if (path.resolve(options.sourceDir) === path.resolve(options.targetDir)) return 'skipped-same-path';
  if (!existsSync(options.sourceDir)) return 'skipped-source-missing';
  if (existsSync(options.targetDir) && readdirSync(options.targetDir).length > 0) {
    return 'skipped-target-exists';
  }
  const excluded = new Set(options.excludeNames ?? MIGRATION_EXCLUDED_ENTRIES);
  mkdirSync(options.targetDir, { recursive: true });
  for (const entry of readdirSync(options.sourceDir, { withFileTypes: true })) {
    if (excluded.has(entry.name)) continue;
    cpSync(path.join(options.sourceDir, entry.name), path.join(options.targetDir, entry.name), {
      recursive: true,
      force: false,
      errorOnExist: false,
      preserveTimestamps: true,
    });
  }
  return 'migrated';
}
