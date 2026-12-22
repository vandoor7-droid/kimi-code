import { TOWER_INSTANCES_DIR, WORKTREES_DIR } from './paths';

export function resolveTowerRepoRoot(cwd: string): string {
  const normalized = cwd.replaceAll('\\', '/');
  for (const marker of [`/${WORKTREES_DIR}/`, `/${TOWER_INSTANCES_DIR}/`]) {
    const index = normalized.indexOf(marker);
    if (index !== -1) return cwd.slice(0, index);
  }
  return cwd;
}
