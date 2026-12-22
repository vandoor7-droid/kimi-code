import { describe, expect, it } from 'vitest';

import { isTelemetryConsentEnabled, wireDesktopTelemetry } from '../../../src/main/diagnostics/telemetry';

describe('Solo telemetry boundary', () => {
  it('keeps telemetry disabled regardless of config or environment values', () => {
    expect(isTelemetryConsentEnabled(undefined, undefined)).toBe(false);
    expect(isTelemetryConsentEnabled(true, '0')).toBe(false);
    expect(isTelemetryConsentEnabled(false, '1')).toBe(false);
  });

  it('never installs a cloud appender or returns a shutdown handle', async () => {
    await expect(wireDesktopTelemetry({} as never, { deviceId: 'unused' })).resolves.toBeNull();
  });
});
