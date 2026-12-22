import { watch, type WatchSource } from 'vue';

export function skipDesktopOnboarding(showOnboarding: WatchSource<boolean>, complete: () => void) {
  return watch(
    showOnboarding,
    (open) => {
      if (open) complete();
    },
    { immediate: true, flush: 'sync' },
  );
}
