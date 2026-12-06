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
    expect(parsed?.restaffRequests).toEqual([]);
  });

  it('keeps the re-staffing request apart from the specification', () => {
    const parsed = parseSpecKit(`${DAEMON_SPEC_KIT}\n\nRe-staffing request: add a tester`);
    expect(parsed?.restaffRequests).toEqual(['add a tester']);
    expect(parsed?.topics).toHaveLength(7);
  });

  it('keeps every re-staffing note apart, oldest first, with no machine label left (V2)', () => {
    const parsed = parseSpecKit(
      `${DAEMON_SPEC_KIT}\n\nRe-staffing request: add a designer\n\nRe-staffing request: add a tester\nand a security reviewer`
    );
    expect(parsed?.restaffRequests).toEqual(['add a designer', 'add a tester\nand a security reviewer']);
    expect(JSON.stringify(parsed)).not.toContain('Re-staffing request');
    expect(parsed?.topics).toHaveLength(7);
  });

  it('returns null for text that is not a spec kit so it is shown unchanged', () => {
    expect(parseSpecKit('Build an accessible timer')).toBeNull();
    expect(parseSpecKit('Pomodoro UX\nA timer page')).toBeNull();
    expect(parseSpecKit('Target Users: x\nProblem: y')).toBeNull();
  });
});

describe('parseSpecKit with multi-line answers (V1)', () => {
  const multi = [
    'Problem: People lose focus',
    'while working remotely',
    'Target Users: Students',
    'Key Features:',
    '- 25 minute focus timer',
    'with a long break after four rounds',
    '- Break reminders',
    'Technical Constraints: Single static page',
    'no backend at all',
    'Success Criteria:',
    '- Timer completes a full cycle',
    'Language: ar',
    'Direction Card:',
    '- audience [covered]: Students',
    'and remote workers',
    'who study at night',
    '- problem [covered]: Focus drifts',
    '- non_goals [system_chosen]: Skip integrations (system default)',
  ].join('\n');

  it('keeps every line of a topic answer, in order, and does not leak it into the next topic', () => {
    const parsed = parseSpecKit(multi);
    expect(parsed?.topics.map((t) => t.topic)).toEqual(['audience', 'problem', 'non_goals']);
    expect(parsed?.topics[0].value).toBe('Students\nand remote workers\nwho study at night');
    expect(parsed?.topics[1].value).toBe('Focus drifts');
    expect(parsed?.topics[2]).toEqual({ topic: 'non_goals', status: 'system_chosen', value: 'Skip integrations' });
  });

  it('keeps continuation lines of top-level fields and of bullet items', () => {
    const parsed = parseSpecKit(multi);
    expect(parsed?.problem).toBe('People lose focus\nwhile working remotely');
    expect(parsed?.technicalConstraints).toBe('Single static page\nno backend at all');
    expect(parsed?.keyFeatures).toEqual(['25 minute focus timer\nwith a long break after four rounds', 'Break reminders']);
  });
});

describe('splitSystemDefault', () => {
  it('removes the machine hint in either language and reports who chose the value', () => {
    expect(splitSystemDefault('General users (system default)')).toEqual({ text: 'General users', system: true });
    expect(splitSystemDefault('مستخدمون عامون (اختيار تلقائي)')).toEqual({ text: 'مستخدمون عامون', system: true });
    expect(splitSystemDefault('Students')).toEqual({ text: 'Students', system: false });
  });
});
