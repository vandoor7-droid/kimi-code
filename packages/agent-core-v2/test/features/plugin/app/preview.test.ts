import { describe, expect, it } from 'vitest';

import { isSensitivePreviewKey, redactPreviewArguments, redactPreviewCommand, sanitizePreviewUrl } from '#/features/plugin/app/preview';

describe('plugin trust preview redaction', () => {
  it('identifies credential-like flags without treating unrelated numeric limits as secrets', () => {
    expect(isSensitivePreviewKey('--token')).toBe(true);
    expect(isSensitivePreviewKey('--api-key')).toBe(true);
    expect(isSensitivePreviewKey('GITHUB_TOKEN')).toBe(true);
    expect(isSensitivePreviewKey('authorization')).toBe(true);
    expect(isSensitivePreviewKey('--max-tokens')).toBe(false);
    expect(isSensitivePreviewKey('--tokenizer')).toBe(false);
    expect(isSensitivePreviewKey('--request-timeout')).toBe(false);
  });

  it('redacts flag values, assignments, and URL credentials while keeping launch arguments readable', () => {
    expect(redactPreviewArguments([
      '--token', 'abc123', '--mode', 'read-only', 'GITHUB_TOKEN=ghp_secret',
      'https://user:pass@example.test/mcp?token=query-secret&mode=read', '--api-key=key-secret', '--max-tokens', '20',
    ])).toEqual([
      '--token', '[REDACTED]', '--mode', 'read-only', 'GITHUB_TOKEN=[REDACTED]',
      'https://example.test/mcp?token=REDACTED&mode=read', '--api-key=[REDACTED]', '--max-tokens', '20',
    ]);
  });

  it('redacts common inline credential shapes in hook commands', () => {
    const summary = redactPreviewCommand('curl -H "Authorization: Bearer abc123" https://user:pass@example.test/x?token=topsecret --api-key=key123 --password hunter2 --max-tokens 20');
    expect(summary).not.toContain('abc123');
    expect(summary).not.toContain('user:pass');
    expect(summary).not.toContain('topsecret');
    expect(summary).not.toContain('key123');
    expect(summary).not.toContain('hunter2');
    expect(summary).toContain('Authorization: Bearer [REDACTED]');
    expect(summary).toContain('token=[REDACTED]');
    expect(summary).toContain('--api-key=[REDACTED]');
    expect(summary).toContain('--password [REDACTED]');
    expect(summary).toContain('--max-tokens 20');
  });

  it('keeps only a sanitized endpoint and bounds summary length', () => {
    expect(sanitizePreviewUrl('https://user:pass@example.test/mcp?api_key=secret&mode=read&sig=signed#fragment')).toBe('https://example.test/mcp?api_key=REDACTED&mode=read&sig=REDACTED');
    expect(redactPreviewCommand('echo ' + 'x'.repeat(500)).length).toBeLessThanOrEqual(200);
    expect(redactPreviewArguments(['y'.repeat(500)])[0]!.length).toBeLessThanOrEqual(180);
  });
});
