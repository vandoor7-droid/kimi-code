import { afterEach, expect, it, vi } from 'vitest';

import { e2eWindowMode } from '../../../src/main/app/e2e-mode';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('keeps the visible mode for the legacy flag', () => {
  vi.stubEnv('KIMI_DESKTOP_E2E', '1');
  expect(e2eWindowMode()).toBe('visible');
});

it('selects the quiet invisible mode for automated acceptance', () => {
  vi.stubEnv('KIMI_DESKTOP_E2E', 'quiet');
  expect(e2eWindowMode()).toBe('quiet');
});

it('stays off without an explicit e2e flag', () => {
  vi.stubEnv('KIMI_DESKTOP_E2E', '');
  expect(e2eWindowMode()).toBeNull();
});
