import { describe, expect, it } from 'vitest';

import { isEngineBehind } from './engineVersion';

describe('engine version update eligibility', () => {
  it('offers updates only for a known newer semantic version', () => {
    expect(isEngineBehind('Claude Code 1.9.9', '2.0.0')).toBe(true);
    expect(isEngineBehind('2.0.0', '2.0.0')).toBe(false);
    expect(isEngineBehind('2.1.0', '2.0.0')).toBe(false);
    expect(isEngineBehind(null, '2.0.0')).toBe(false);
    expect(isEngineBehind('unknown', undefined)).toBe(false);
  });
});
