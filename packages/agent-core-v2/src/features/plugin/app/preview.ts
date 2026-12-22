/** Sanitized trust-preview metadata. Never execute or persist these strings. */

const REDACTED = '[REDACTED]';
const SENSITIVE_KEY_PARTS = ['token', 'apikey', 'api-key', 'secret', 'password', 'passwd', 'passphrase', 'authorization', 'cookie', 'credential', 'credentials', 'access-key', 'private-key', 'bearer', 'pat'] as const;
const EXTRA_SENSITIVE_KEYS = new Set(['auth', 'sig', 'signature', 'key']);

export function isSensitivePreviewKey(raw: string): boolean {
  const key = raw.trim().replace(/^--?/, '').toLowerCase().replaceAll('_', '-');
  if (key.length === 0) return false;
  if (EXTRA_SENSITIVE_KEYS.has(key)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => key === part || key.endsWith('-' + part));
}

function clipPreview(value: string, max: number): string {
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

export function sanitizePreviewUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) {
      if (isSensitivePreviewKey(key)) parsed.searchParams.set(key, 'REDACTED');
    }
    return clipPreview(parsed.toString(), 220);
  } catch {
    return clipPreview(raw.replace(/(https?:\/\/)[^\s/@]+@/gi, '$1' + REDACTED + '@'), 220);
  }
}

export function redactPreviewArgument(value: string): string {
  if (/^https?:\/\//i.test(value)) return sanitizePreviewUrl(value);
  const assignment = /^([^=]+)=([\s\S]*)$/.exec(value);
  if (assignment !== null && isSensitivePreviewKey(assignment[1]!)) return assignment[1] + '=' + REDACTED;
  if (/^(?:Bearer|Basic)\s+\S+/i.test(value)) return value.replace(/^((?:Bearer|Basic)\s+)\S+[\s\S]*$/i, '$1' + REDACTED);
  return clipPreview(value, 180);
}
/** Redact common secret shapes while keeping a readable command line for operator review. */
export function redactPreviewArguments(args: readonly string[]): readonly string[] {
  const out: string[] = [];
  let redactNext = false;
  for (const arg of args) {
    if (redactNext) {
      redactNext = false;
      out.push(REDACTED);
      continue;
    }
    if (/^--?[A-Za-z0-9_-]+$/.test(arg) && isSensitivePreviewKey(arg)) {
      out.push(arg);
      redactNext = true;
      continue;
    }
    out.push(redactPreviewArgument(arg));
  }
  return out;
}

export function redactPreviewCommand(command: string): string {
  let value = command;
  value = value.replace(/(https?:\/\/)[^\s/@]+@/gi, '$1' + REDACTED + '@');
  value = value.replace(/(\bauthorization\s*:\s*(?:bearer|basic|token)\s+)[^\s"'\x60]+/gi, '$1' + REDACTED);
  value = value.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{6,}/gi, '$1 ' + REDACTED);
  value = value.replace(/\b([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s]+)/g, (match, key: string) => isSensitivePreviewKey(key) ? key + '=' + REDACTED : match);
  value = value.replace(/([?&]([^=&?\s#]+)=)([^&\s"'\x60]+)/g, (match, prefix: string, key: string) => isSensitivePreviewKey(key) ? prefix + REDACTED : match);
  value = value.replace(/(--?[A-Za-z0-9_-]+)=("[^"]*"|'[^']*'|[^\s]+)/g, (match, flag: string) => isSensitivePreviewKey(flag) ? flag + '=' + REDACTED : match);
  value = value.replace(/(--?[A-Za-z0-9_-]+)(\s+)("[^"]*"|'[^']*'|[^\s]+)/g, (match, flag: string, space: string, next: string) => isSensitivePreviewKey(flag) && !next.startsWith('-') ? flag + space + REDACTED : match);
  return clipPreview(value, 200);
}
