import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { LEGACY_USER_DATA_NAMES, legacyUserDataDir } from '../../../src/main/app/legacy-profile';

describe('legacy userData directory compatibility', () => {
  const appData = path.join('C:', 'Users', 'example', 'AppData', 'Roaming');

  it('keeps the stable profile path used by released preview.1', () => {
    expect(legacyUserDataDir(appData, { canary: false, preview: false })).toBe(path.join(appData, 'Kimi Code Solo'));
  });

  it('keeps preview and canary profiles on their previous paths', () => {
    expect(legacyUserDataDir(appData, { canary: false, preview: true })).toBe(path.join(appData, 'Kimi Code Solo Preview'));
    expect(legacyUserDataDir(appData, { canary: true, preview: false })).toBe(path.join(appData, 'Kimi Code Solo Canary'));
  });

  it('does not derive the persisted profile from the new display name', () => {
    expect(Object.values(LEGACY_USER_DATA_NAMES)).not.toContain('Kimi Code Light');
  });
});
