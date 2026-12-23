import { registerConfigSection } from '#/app/config/configSectionContributions';
import { isPlainObject } from '#/app/config/configPure';

import { AutoReviewConfigSchema } from './autoReviewConfig';

export { AutoReviewConfigSchema, type AutoReviewConfig } from './autoReviewConfig';

export const AUTO_REVIEW_SECTION = 'autoReview';

export function mergeAutoReview(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch ?? base;
  const out: Record<string, unknown> = { ...base };
  for (const key of Object.keys(patch)) {
    if (patch[key] === null) delete out[key];
    else out[key] = patch[key];
  }
  return out;
}

registerConfigSection(AUTO_REVIEW_SECTION, AutoReviewConfigSchema, { merge: mergeAutoReview });
