import { describe, expect, it } from 'vitest';

import { parseSpecKit, splitSystemDefault } from './specKit';
import { DAEMON_SPEC_KIT } from './specKitFixture';

describe('parseSpecKit', () => {
  it('splits the daemon text into named fields and status-tagged topics', () => {
    const parsed = parseSpecKit(DAEMON_SPEC_KIT);
    expect(parsed).not.toBeNull();
    expect(parsed?.problem).toBe('People lose focus while working');
    expect(parsed?.targetUsers).toBe('Students and remote workers');
    expect(parsed?.keyFeatures).toEqual(['25 minute focus timer', 'Break reminders']);
    expect(parsed?.technicalConstraints).toBe('Single static page');
    expect(parsed?.successCriteria).toEqual(['Timer completes a full cycle']);
    expect(parsed?.language).toBe('ar');
    expect(parsed?.topics).toHaveLength(7);
    expect(parsed?.topics[2]).toEqual({ topic: 'status_quo_alternative', status: 'system_chosen', value: 'Manual workflows or ad-hoc general tools' });
    expect(parsed?.topics[3].value).toBe('إصدار أولي مركّز');
    expect(parsed?.restaffRequest).toBeNull();
  });

  it('keeps the re-staffing request apart from the specification', () => {
    const parsed = parseSpecKit(`${DAEMON_SPEC_KIT}\n\nRe-staffing request: add a tester`);
    expect(parsed?.restaffRequest).toBe('add a tester');
    expect(parsed?.topics).toHaveLength(7);
  });

  it('returns null for text that is not a spec kit so it is shown unchanged', () => {
    expect(parseSpecKit('Build an accessible timer')).toBeNull();
    expect(parseSpecKit('Pomodoro UX\nA timer page')).toBeNull();
    expect(parseSpecKit('Target Users: x\nProblem: y')).toBeNull();
  });
});

describe('splitSystemDefault', () => {
  it('removes the machine hint in either language and reports who chose the value', () => {
    expect(splitSystemDefault('General users (system default)')).toEqual({ text: 'General users', system: true });
    expect(splitSystemDefault('مستخدمون عامون (اختيار تلقائي)')).toEqual({ text: 'مستخدمون عامون', system: true });
    expect(splitSystemDefault('Students')).toEqual({ text: 'Students', system: false });
  });
});
