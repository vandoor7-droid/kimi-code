import { describe, expect, it } from 'vitest';

import type { ProfileModelContext } from '#/agent/profile/profile';
import {
  RuntimeCompactionStrategy,
  defaultCompactionTriggerRatio,
  defaultReservedContextSize,
  effectiveWindowSize,
  isShortContextWindow,
} from '#/features/compaction/strategy';

function context(model: Partial<ProfileModelContext['model']>): ProfileModelContext {
  return { model } as unknown as ProfileModelContext;
}

describe('short-context compaction defaults', () => {
  it('compacts a 200K window at 88% with a 20K reserve', () => {
    expect(defaultCompactionTriggerRatio(200_000)).toBe(0.88);
    expect(defaultReservedContextSize(200_000)).toBe(20_000);
    const strategy = new RuntimeCompactionStrategy(() => context({ maxContextSize: 200_000 }));
    expect(strategy.shouldCompact(175_000)).toBe(false);
    expect(strategy.shouldCompact(176_000)).toBe(true);
  });

  it('keeps a 16K floor on smaller windows', () => {
    expect(defaultReservedContextSize(128_000)).toBe(16_000);
    expect(defaultReservedContextSize(32_000)).toBe(16_000);
  });

  it('keeps the long-context defaults above the 262144 boundary', () => {
    expect(isShortContextWindow(262_144)).toBe(true);
    expect(isShortContextWindow(262_145)).toBe(false);
    expect(defaultCompactionTriggerRatio(300_000)).toBe(0.85);
    expect(defaultReservedContextSize(300_000)).toBe(50_000);
  });

  it('prefers maxInputSize over maxContextSize when both exist', () => {
    const model = { maxContextSize: 400_000, maxInputSize: 200_000 };
    expect(effectiveWindowSize(context(model))).toBe(200_000);
    expect(defaultCompactionTriggerRatio(effectiveWindowSize(context(model)))).toBe(0.88);
  });

  it('honours an explicit reservedContextSize from config', () => {
    const model = { maxContextSize: 200_000 };
    const strategy = new RuntimeCompactionStrategy(() => ({
      model,
      reservedContextSize: 8_000,
    } as unknown as ProfileModelContext));
    expect(strategy.shouldCompact(180_000)).toBe(true);
  });
});
