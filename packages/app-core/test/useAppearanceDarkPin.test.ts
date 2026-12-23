import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppearance } from '../src/composables/useAppearance';

function fakeStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    has: (key: string) => data.has(key),
  };
}

describe('useAppearance dark pin', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', fakeStorage({ 'kimi-web.color-scheme': 'light' }));
  });

  it('always reports dark even when storage asks for light', () => {
    const appearance = useAppearance();
    expect(appearance.colorScheme.value).toBe('dark');
  });

  it('ignores attempts to switch away from dark and clears the stored key', () => {
    const appearance = useAppearance();
    appearance.setColorScheme('light');
    expect(appearance.colorScheme.value).toBe('dark');
    const storage = globalThis.localStorage as unknown as { has: (key: string) => boolean };
    expect(storage.has('kimi-web.color-scheme')).toBe(false);
  });

  it('keeps font scale settings independent from the pinned scheme', () => {
    const appearance = useAppearance();
    appearance.setFontScale('large');
    expect(appearance.colorScheme.value).toBe('dark');
    expect(appearance.fontScale.value).toBe('large');
  });
});
