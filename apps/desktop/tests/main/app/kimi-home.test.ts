import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  MIGRATION_EXCLUDED_ENTRIES,
  migrateLegacyKimiHome,
  officialKimiHomeDir,
  resolveDesktopKimiHome,
} from '../../../src/main/app/kimi-home';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kimi-home-test-'));
});

afterEach(() => {
  root = '';
});

describe('resolveDesktopKimiHome', () => {
  it('defaults the stable build to the official ~/.kimi-code home', () => {
    const homeDir = join(root, 'profile');
    expect(resolveDesktopKimiHome({ variant: 'stable', userDataDir: join(root, 'userData'), env: {}, homeDir })).toBe(
      join(homeDir, '.kimi-code'),
    );
    expect(officialKimiHomeDir(homeDir)).toBe(join(homeDir, '.kimi-code'));
  });

  it('keeps preview and canary builds inside their own userData home', () => {
    const userDataDir = join(root, 'userData');
    expect(resolveDesktopKimiHome({ variant: 'preview', userDataDir, env: {}, homeDir: root })).toBe(
      join(userDataDir, 'kimi-home'),
    );
    expect(resolveDesktopKimiHome({ variant: 'canary', userDataDir, env: {}, homeDir: root })).toBe(
      join(userDataDir, 'kimi-home'),
    );
  });

  it('honours an explicit KIMI_CODE_HOME for every variant', () => {
    const explicit = join(root, 'custom-home');
    for (const variant of ['stable', 'preview', 'canary'] as const) {
      expect(
        resolveDesktopKimiHome({
          variant,
          userDataDir: join(root, 'userData'),
          env: { KIMI_CODE_HOME: explicit },
          homeDir: root,
        }),
      ).toBe(explicit);
    }
  });

  it('falls back to the default when KIMI_CODE_HOME is blank', () => {
    expect(
      resolveDesktopKimiHome({
        variant: 'stable',
        userDataDir: join(root, 'userData'),
        env: { KIMI_CODE_HOME: '   ' },
        homeDir: root,
      }),
    ).toBe(join(root, '.kimi-code'));
  });
});

describe('migrateLegacyKimiHome', () => {
  it('copies the legacy home once and leaves logs behind', () => {
    const legacy = join(root, 'userData', 'kimi-home');
    const target = join(root, 'profile', '.kimi-code');
    mkdirSync(join(legacy, 'logs'), { recursive: true });
    mkdirSync(join(legacy, 'sessions'), { recursive: true });
    writeFileSync(join(legacy, 'config.toml'), 'default_model = "kimi"\n', 'utf8');
    writeFileSync(join(legacy, 'sessions', 'note.txt'), 'session', 'utf8');
    writeFileSync(join(legacy, 'logs', 'kimi-code.log'), 'log', 'utf8');

    expect(migrateLegacyKimiHome({ sourceDir: legacy, targetDir: target })).toBe('migrated');
    expect(readFileSync(join(target, 'config.toml'), 'utf8')).toContain('default_model');
    expect(readFileSync(join(target, 'sessions', 'note.txt'), 'utf8')).toBe('session');
    for (const excluded of MIGRATION_EXCLUDED_ENTRIES) {
      expect(() => readFileSync(join(target, excluded, 'kimi-code.log'), 'utf8')).toThrow();
    }
  });

  it('skips when the official home already has content', () => {
    const legacy = join(root, 'userData', 'kimi-home');
    const target = join(root, 'profile', '.kimi-code');
    mkdirSync(legacy, { recursive: true });
    mkdirSync(target, { recursive: true });
    writeFileSync(join(legacy, 'config.toml'), 'legacy', 'utf8');
    writeFileSync(join(target, 'config.toml'), 'official', 'utf8');

    expect(migrateLegacyKimiHome({ sourceDir: legacy, targetDir: target })).toBe('skipped-target-exists');
    expect(readFileSync(join(target, 'config.toml'), 'utf8')).toBe('official');
  });

  it('skips when there is nothing to migrate', () => {
    expect(
      migrateLegacyKimiHome({ sourceDir: join(root, 'missing'), targetDir: join(root, 'target') }),
    ).toBe('skipped-source-missing');
  });

  it('skips when source and target resolve to one path', () => {
    const same = join(root, 'same');
    mkdirSync(same, { recursive: true });
    expect(migrateLegacyKimiHome({ sourceDir: same, targetDir: join(root, 'same') })).toBe(
      'skipped-same-path',
    );
  });
});
