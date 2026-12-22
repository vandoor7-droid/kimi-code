import { isDaemonApiError } from '@moonshot-ai/app-core/api';

/**
 * Solo has no hosted account or membership gate. `login` and `upgrade` remain
 * in the type only for wire compatibility with upstream callers; this module
 * never returns them. Missing configuration is always a local BYOK action.
 */
export type ChatGateVerdict = 'ok' | 'login' | 'upgrade' | 'pick-model' | 'configure-model';

export interface ChatGateInput {
  chatModel: string | null;
  chatModelManaged: boolean;
  modelsReady: boolean;
  hasModels: boolean;
  signedIn: boolean;
  isFree: boolean;
}

export function resolveChatModel(
  sessionModel: string | null | undefined,
  draftModel: string | null | undefined,
  defaultModel: string | null | undefined,
  models: ReadonlyArray<{ id: string; model: string }>,
): string | null {
  const valid = (v: string | null | undefined): v is string =>
    v !== null &&
    v !== undefined &&
    v.length > 0 &&
    models.some((m) => m.id === v || m.model === v);
  if (valid(sessionModel)) return sessionModel;
  if (valid(draftModel)) return draftModel;
  if (valid(defaultModel)) return defaultModel;
  return null;
}

export function computeGateVerdict(input: ChatGateInput): ChatGateVerdict {
  // A resolved model is usable without any hosted identity or subscription.
  if (input.chatModel !== null) return 'ok';
  if (input.modelsReady) return 'ok';
  if (input.hasModels) return 'pick-model';
  // No provider/model configured: guide the user to local BYOK settings.
  return 'configure-model';
}

const AUTH_PROVISIONING_REQUIRED_CODE = 40110;
const AUTH_TOKEN_MISSING_CODE = 40111;
const AUTH_TOKEN_UNAUTHORIZED_CODE = 40112;
export const AUTH_MODEL_NOT_RESOLVED_CODE = 40113;

export function mapDaemonAuthError(
  err: unknown,
  opts: { hasModels: boolean },
): ChatGateVerdict | null {
  if (!isDaemonApiError(err)) return null;
  switch (err.code) {
    case AUTH_PROVISIONING_REQUIRED_CODE:
    case AUTH_TOKEN_MISSING_CODE:
    case AUTH_TOKEN_UNAUTHORIZED_CODE:
      // Legacy managed-provider errors stay local: configure BYOK instead of opening official login.
      return 'configure-model';
    case AUTH_MODEL_NOT_RESOLVED_CODE:
      return opts.hasModels ? 'pick-model' : 'configure-model';
    default:
      return null;
  }
}
