import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { skipDesktopOnboarding } from '../../src/renderer/lib/desktopOnboarding';

describe('skipDesktopOnboarding', () => {
  it('completes an already-open onboarding state immediately', () => {
    const complete = vi.fn();
    skipDesktopOnboarding(ref(true), complete);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('completes onboarding whenever preferences hydrate it as open', () => {
    const open = ref(false);
    const complete = vi.fn();
    skipDesktopOnboarding(open, complete);
    expect(complete).not.toHaveBeenCalled();
    open.value = true;
    expect(complete).toHaveBeenCalledTimes(1);
    open.value = false;
    open.value = true;
    expect(complete).toHaveBeenCalledTimes(2);
  });
});
