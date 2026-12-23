import { app } from 'electron';
import path from 'node:path';

import { startCrashReporter } from '../diagnostics/crash-reporter';
import { initMainLogging, log, logLaunchBanner } from '../diagnostics/log';
import { e2eWindowMode } from './e2e-mode';
import { legacyUserDataDir } from './legacy-profile';
import { LEGACY_KIMI_HOME_DIR_NAME, migrateLegacyKimiHome, resolveDesktopKimiHome } from './kimi-home';
import { registerAppSchemes } from './protocol';
import { startShellEnvProbe } from '../system/shell-env';
import { isCanaryVersion, isPreviewVersion } from '../release/release-channel';
import { bootActivePrPreview, logPrPreviewBootOutcome } from '../release/pr-preview-boot';
import { consumePendingStableImport } from '../release/stable-settings-import';
import {
  applyRuntimeEnvironmentOverrides,
  captureOriginalRuntimeEnvironment,
  logRuntimeEnvironmentBootIssue,
} from './runtime-environment';

const DEV_RELAUNCH_EXIT_CODE = 75;

if (!app.isPackaged && process.env['KIMI_DESKTOP_DEV_SUPERVISOR'] === '1') {
  let devRelaunchRequested = false;
  const originalExit = app.exit.bind(app);
  app.relaunch = (): void => {
    devRelaunchRequested = true;
  };
  app.exit = (exitCode?: number): void => {
    originalExit(devRelaunchRequested && (exitCode === undefined || exitCode === 0) ? DEV_RELAUNCH_EXIT_CODE : exitCode);
  };
}

if (isCanaryVersion(app.getVersion())) {
  app.setName('Kimi Code Light Canary');
} else if (isPreviewVersion(app.getVersion())) {
  app.setName('Kimi Code Light Preview');
} else if (typeof app.setName === 'function') {
  app.setName('Kimi Code Light');
}

const hasExplicitUserDataDir =
  (typeof app.commandLine?.hasSwitch === 'function' && app.commandLine.hasSwitch('user-data-dir')) ||
  process.argv.some((arg) => arg === '--user-data-dir' || arg.startsWith('--user-data-dir='));
if (app.isPackaged && !hasExplicitUserDataDir && typeof app.setPath === 'function') {
  app.setPath(
    'userData',
    legacyUserDataDir(app.getPath('appData'), {
      canary: isCanaryVersion(app.getVersion()),
      preview: isPreviewVersion(app.getVersion()),
    }),
  );
}

if (process.env['KIMI_CODE_HOME'] === undefined || process.env['KIMI_CODE_HOME'].trim() === '') {
  const userDataDir = app.getPath('userData');
  const variant = isCanaryVersion(app.getVersion())
    ? 'canary'
    : isPreviewVersion(app.getVersion())
      ? 'preview'
      : 'stable';
  const resolvedHome = resolveDesktopKimiHome({ variant, userDataDir });
  if (variant === 'stable') {
    migrateLegacyKimiHome({
      sourceDir: path.join(userDataDir, LEGACY_KIMI_HOME_DIR_NAME),
      targetDir: resolvedHome,
    });
  }
  process.env['KIMI_CODE_HOME'] = resolvedHome;
}

if (e2eWindowMode() === 'quiet' && process.platform === 'darwin') app.setActivationPolicy('prohibited');

if (process.platform === 'win32' && process.argv.includes('--restore-lid-sleep-on-uninstall')) {
  initMainLogging();
  void import('../system/uninstall-power-settings')
    .then(({ restorePowerSettingsForUninstall }) => restorePowerSettingsForUninstall())
    .catch((error: unknown) => {
      log.error('[uninstall] unexpected failure while restoring lid-close power settings', error);
      app.exit(1);
    });
} else {
  captureOriginalRuntimeEnvironment();
  if (!bootActivePrPreview()) {
    applyRuntimeEnvironmentOverrides();
    initMainLogging();
    logRuntimeEnvironmentBootIssue(log);
    logLaunchBanner();
    logPrPreviewBootOutcome(log);
    startCrashReporter();
    if (isCanaryVersion(app.getVersion())) {
      try {
        consumePendingStableImport(app.getPath('userData'), log);
      } catch (error) {
        log.warn(`[kimi-desktop] stable UI-settings import errored: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    registerAppSchemes();

    void startShellEnvProbe();

    app.commandLine.appendSwitch(
      'enable-features',
      [
        'DocumentPolicyIncludeJSCallStacksInCrashReports',
        ...(process.platform === 'linux' ? ['GlobalShortcutsPortal'] : []),
      ].join(','),
    );

    if (process.argv.includes('--screenshot-diagnostics')) {
      void import('../screenshot/screenshot-diagnostics').then(({ runScreenshotDiagnostics }) => runScreenshotDiagnostics());
    } else {
      void import('./lifecycle').then(({ main }) => main());
    }
  }
}
