import { describe, expect, it } from 'vitest';

import { mergeAutoReview } from '#/features/autoReview/configSection';

describe('mergeAutoReview', () => {
  it('deletes a key whose patch value is null', () => {
    expect(mergeAutoReview({ model: 'custom/fast', effort: 'high' }, { model: null })).toEqual({
      effort: 'high',
    });
  });

  it('sets a key whose patch value is a string', () => {
    expect(mergeAutoReview({ effort: 'low' }, { model: 'custom/slow' })).toEqual({
      effort: 'low',
      model: 'custom/slow',
    });
  });

  it('keeps unknown keys untouched', () => {
    expect(mergeAutoReview({ model: 'a', extra: 1 }, { effort: 'high' })).toEqual({
      model: 'a',
      extra: 1,
      effort: 'high',
    });
  });

  it('replaces the whole section when the base is missing', () => {
    expect(mergeAutoReview(undefined, { model: 'custom/fast' })).toEqual({ model: 'custom/fast' });
  });
});
