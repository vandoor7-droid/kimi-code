import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadZip, extractZip } from '#/features/plugin/app/archive';

describe('plugin archive extraction', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plugin-archive-test-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('extracts a zip and detects a nested plugin root', async () => {
    const zipPath = join(dir, 'plugin.zip');
    await writeFile(zipPath, zipArchive({
      'plugin/': '',
      'plugin/kimi.plugin.json': JSON.stringify({ name: 'zip-demo' }),
    }));

    const outDir = join(dir, 'out');
    const detectedRoot = await extractZip(await readFile(zipPath), outDir);

    expect(detectedRoot).toBe(join(outDir, 'plugin'));
    await expect(readFile(join(detectedRoot, 'kimi.plugin.json'), 'utf8')).resolves.toContain('zip-demo');
  });

  it('follows cross-origin HTTPS archive redirects manually without sending authorization', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      expect(init?.redirect).toBe('manual');
      expect(new Headers(init?.headers).get('authorization')).toBeNull();
      expect(new Headers(init?.headers).get('cookie')).toBeNull();
      if (url === 'https://downloads.example.test/archive.zip') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.example.test/releases/archive.zip?sig=abc' } });
      }
      return new Response(Uint8Array.from([80, 75, 3, 4]), { status: 200 });
    });
    const bytes = await downloadZip('https://downloads.example.test/archive.zip', undefined, fetchImpl as unknown as typeof fetch);
    expect([...bytes]).toEqual([80, 75, 3, 4]);
    expect(calls).toEqual([
      'https://downloads.example.test/archive.zip',
      'https://cdn.example.test/releases/archive.zip?sig=abc',
    ]);
  });

  it('rejects a self-referencing archive redirect as a loop after one request', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: '/archive.zip' } }));
    await expect(downloadZip('https://downloads.example.test/archive.zip', undefined, fetchImpl as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'plugin.load_failed', message: 'Plugin archive redirect loop detected' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('bounds distinct archive redirect chains to ten hops', async () => {
    let hop = 0;
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: `/hop/${++hop}.zip` } }));
    await expect(downloadZip('https://downloads.example.test/archive.zip', undefined, fetchImpl as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'plugin.load_failed', message: 'Too many plugin archive redirects (limit 10)' });
    expect(fetchImpl).toHaveBeenCalledTimes(11);
  });

  it('rejects HTTPS downgrade and non-HTTP redirect protocols before following them', async () => {
    const downgrade = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://insecure.example.test/archive.zip' } }));
    await expect(downloadZip('https://downloads.example.test/archive.zip', undefined, downgrade as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'plugin.load_failed', message: 'Plugin archive redirect must use HTTPS' });
    expect(downgrade).toHaveBeenCalledTimes(1);

    const fileRedirect = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } }));
    await expect(downloadZip('https://downloads.example.test/archive.zip', undefined, fileRedirect as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'plugin.load_failed', message: 'Unsupported plugin archive redirect protocol: file:' });
    expect(fileRedirect).toHaveBeenCalledTimes(1);
  });
});
