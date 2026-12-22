import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { REPO_GIT_LOCK, TowerStore } from '../../../src/features/tower/protocol';
import { newTowerStoreForSession, towerInstanceKey } from '../../../src/features/tower/sandbox/ops/support';

const execFileAsync = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(join(tmpdir(), 'tower-multi-instance-'));
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.email', 'tower-test@example.com');
  await git(repo, 'config', 'user.name', 'Tower Test');
  await writeFile(join(repo, 'README.md'), '# fixture\n');
  await git(repo, 'add', 'README.md');
  await git(repo, 'commit', '-m', 'initial');
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('per-session tower instance keys', () => {
  it('derives a short stable ASCII key from the session id', () => {
    const a = towerInstanceKey('session-alpha');
    const b = towerInstanceKey('session-alpha');
    const c = towerInstanceKey('session-beta');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^s[0-9a-f]{12}$/);
  });

  it('isolates comms and worktrees under .tower/instances/<key>/', () => {
    const store = new TowerStore(repo, { instanceKey: towerInstanceKey('session-a') });
    const stateFile = store.abs('.tower/comms/state.json').replaceAll('\\', '/');
    expect(stateFile).toContain('.tower/instances/');
    expect(stateFile).toContain('/comms/state.json');
    expect(store.abs('.tower/worktrees/wt-1').replaceAll('\\', '/')).toContain('.tower/instances/');
  });

  it('keeps the legacy .tower/comms path for the original owner session', async () => {
    const legacy = new TowerStore(repo);
    await legacy.init('session-original', 'main');

    const ownerStore = newTowerStoreForSession(repo, 'session-original');
    expect(ownerStore.instanceKey).toBeUndefined();
    expect(ownerStore.abs('.tower/comms/state.json').replaceAll('\\', '/')).toContain('.tower/comms/state.json');

    const otherStore = newTowerStoreForSession(repo, 'session-fork');
    expect(otherStore.instanceKey).toBe(towerInstanceKey('session-fork'));
    expect(otherStore.abs('.tower/comms/state.json').replaceAll('\\', '/')).toContain('.tower/instances/');
  });
});

describe('two sessions running towers in one repository', () => {
  it('plan the same mission title without branch or state collisions', async () => {
    const keyA = towerInstanceKey('session-a');
    const keyB = towerInstanceKey('session-b');
    const storeA = new TowerStore(repo, { instanceKey: keyA });
    const storeB = new TowerStore(repo, { instanceKey: keyB });
    await storeA.init('session-a', 'main');
    await storeB.init('session-b', 'main');

    const missionA = (await storeA.plan([{ title: 'Build Engine', scope: ['src/engine-a'] }]))[0]!;
    const missionB = (await storeB.plan([{ title: 'Build Engine', scope: ['src/engine-b'] }]))[0]!;

    expect(missionA.branch).toBe('feat/' + keyA + '-build-engine');
    expect(missionB.branch).toBe('feat/' + keyB + '-build-engine');
    expect(missionA.branch).not.toBe(missionB.branch);

    const stateA = await storeA.load();
    const stateB = await storeB.load();
    expect(stateA.missions).toHaveLength(1);
    expect(stateB.missions).toHaveLength(1);
    expect(stateA.missions[0]!.branch).toContain(keyA);
    expect(stateB.missions[0]!.branch).toContain(keyB);

    const files = await readdir(join(repo, '.tower', 'instances'));
    expect(files.sort()).toEqual([keyA, keyB].sort());
  });

  it('shares the same base branch across concurrent instances', async () => {
    const storeA = new TowerStore(repo, { instanceKey: towerInstanceKey('session-a') });
    const storeB = new TowerStore(repo, { instanceKey: towerInstanceKey('session-b') });
    await storeA.init('session-a', 'main');
    await expect(storeB.init('session-b', 'main')).resolves.toMatchObject({ created: true });
  });

  it('rejects a different base while another instance is active', async () => {
    const storeA = new TowerStore(repo, { instanceKey: towerInstanceKey('session-a') });
    await storeA.init('session-a', 'main');
    await git(repo, 'branch', 'develop');

    const storeC = new TowerStore(repo, { instanceKey: towerInstanceKey('session-c') });
    await expect(storeC.init('session-c', 'develop')).rejects.toThrow(/concurrent towers must share the same base/);
  });

  it('rejects starting a concurrent tower on a dirty main checkout', async () => {
    const storeA = new TowerStore(repo, { instanceKey: towerInstanceKey('session-a') });
    const storeB = new TowerStore(repo, { instanceKey: towerInstanceKey('session-b') });
    await storeA.init('session-a', 'main');
    await storeB.init('session-b', 'main');

    await writeFile(join(repo, 'README.md'), '# uncommitted change\n');

    const storeC = new TowerStore(repo, { instanceKey: towerInstanceKey('session-c') });
    await expect(storeC.init('session-c', 'main')).rejects.toThrow(/uncommitted changes/);
  });

  it('serializes repository git operations with a repo-level lock', async () => {
    const storeA = new TowerStore(repo, {
      instanceKey: towerInstanceKey('session-a'),
      stateLockTimeoutMs: 120,
      stateLockPollMs: 20,
    });
    await storeA.init('session-a', 'main');

    const lockPath = storeA.abs(REPO_GIT_LOCK);
    await mkdir(join(repo, '.tower', 'locks'), { recursive: true });
    await writeFile(lockPath, 'pid=' + process.pid + ' since=test token=holder\n', 'utf8');
    try {
      const storeB = new TowerStore(repo, {
        instanceKey: towerInstanceKey('session-b'),
        stateLockTimeoutMs: 120,
        stateLockPollMs: 20,
      });
      await expect(storeB.init('session-b', 'main')).rejects.toThrow(/repo git lock/);
    } finally {
      await rm(lockPath, { force: true });
    }
  });
});