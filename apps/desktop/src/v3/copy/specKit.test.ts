import { describe, expect, it } from 'vitest';

import { fromStructuredSpecKit, parseSpecKit, splitSystemDefault } from './specKit';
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

  it('keeps an answer line that starts with a later section label inside its own section (V1 label mis-attribution)', () => {
    const tricky = [
      'Problem: Line 1',
      'Target Users: everyone in the building',
      'Target Users: Students',
      'Key Features:',
      '- Timer',
      'Technical Constraints: Line A',
      'Success Criteria: pass fast',
      'Success Criteria:',
      '- Works offline',
      'Language: en',
      'Direction Card:',
      '- audience [covered]: Students',
    ].join('\n');
    const parsed = parseSpecKit(tricky);
    expect(parsed?.problem).toBe('Line 1\nTarget Users: everyone in the building');
    expect(parsed?.targetUsers).toBe('Students');
    expect(parsed?.keyFeatures).toEqual(['Timer']);
    expect(parsed?.technicalConstraints).toBe('Line A\nSuccess Criteria: pass fast');
    expect(parsed?.successCriteria).toEqual(['Works offline']);
    expect(parsed?.language).toBe('en');
  });

  it('keeps Target Users and Technical Constraints answers that repeat their own heading on line 2 (R-1)', () => {
    const repeatedSameHeading = [
      'Problem: Need focus',
      'Target Users: Students',
      'Target Users: teachers too',
      'Key Features:',
      '- Timer',
      'Technical Constraints: Single static page',
      'Technical Constraints: no external fonts',
      'Success Criteria:',
      '- Works offline',
      'Language: en',
      'Direction Card:',
      '- non_goals [covered]: None',
    ].join('\n');
    const parsed = parseSpecKit(repeatedSameHeading);
    expect(parsed?.problem).toBe('Need focus');
    expect(parsed?.targetUsers).toBe('Students\nTarget Users: teachers too');
    expect(parsed?.keyFeatures).toEqual(['Timer']);
    expect(parsed?.technicalConstraints).toBe('Single static page\nTechnical Constraints: no external fonts');
  });

  it('keeps an embedded Technical Constraints line inside Key Features when Direction Card matches the real constraints (R-1)', () => {
    const featureEmbedded = [
      'Problem: Need focus',
      'Target Users: Students',
      'Key Features:',
      '- Timer',
      'Technical Constraints: none',
      'Technical Constraints: Single static page',
      'Success Criteria:',
      '- Works offline',
      'Language: en',
      'Direction Card:',
      '- constraints [covered]: Single static page',
    ].join('\n');
    const parsed = parseSpecKit(featureEmbedded);
    expect(parsed?.keyFeatures).toEqual(['Timer\nTechnical Constraints: none']);
    expect(parsed?.technicalConstraints).toBe('Single static page');
  });

  it('disambiguates embedded Target Users in Problem even when audience is a system default (HAA R-1)', () => {
    const sysDefaultAudience = [
      'Problem: Line 1',
      'Target Users: everyone in the room',
      'Target Users: General users (system default)',
      'Key Features:',
      '- Timer',
      'Technical Constraints: Static page (system default)',
      'Success Criteria:',
      '- Works offline',
      'Language: en',
      'Direction Card:',
      '- audience [system_chosen]: General users (system default)',
      '- constraints [system_chosen]: Static page (system default)',
    ].join('\n');
    const parsed = parseSpecKit(sysDefaultAudience);
    expect(parsed?.problem).toBe('Line 1\nTarget Users: everyone in the room');
    expect(parsed?.targetUsers).toBe('General users (system default)');
  });

  it('documents the no-topic tie-break on legacy text by anchoring on the first candidate heading', () => {
    const noTopicMatch = [
      'Problem: Line 1',
      'Target Users: everyone',
      'Target Users: Students',
      'Key Features:',
      '- Timer',
      'Technical Constraints: Static',
      'Success Criteria:',
      '- Works',
      'Language: en',
      'Direction Card:',
      '- non_goals [covered]: None',
    ].join('\n');
    const parsed = parseSpecKit(noTopicMatch);
    expect(parsed?.problem).toBe('Line 1');
    expect(parsed?.targetUsers).toBe('everyone\nTarget Users: Students');
  });
});

describe('fromStructuredSpecKit', () => {
  it('maps the structured payload without mis-attributing embedded section labels anywhere', () => {
    const parsed = fromStructuredSpecKit({
      problem: 'Line 1\nTarget Users: everyone',
      target_users: 'Students\nTarget Users: also teachers',
      key_features: ['Timer\nTechnical Constraints: none'],
      technical_constraints: 'Static page',
      success_criteria: ['One full cycle'],
      language: 'ar',
      topics: [
        { topic: 'audience', status: 'covered', value: 'Students' },
        { topic: 'non_goals', status: 'system_chosen', value: 'Skip integrations (اختيار تلقائي)' },
      ],
      restaff_requests: ['Add a reviewer'],
    });
    expect(parsed.problem).toBe('Line 1\nTarget Users: everyone');
    expect(parsed.targetUsers).toBe('Students\nTarget Users: also teachers');
    expect(parsed.keyFeatures).toEqual(['Timer\nTechnical Constraints: none']);
    expect(parsed.topics[1]).toEqual({ topic: 'non_goals', status: 'system_chosen', value: 'Skip integrations' });
    expect(parsed.restaffRequests).toEqual(['Add a reviewer']);
  });
});

describe('splitSystemDefault', () => {
  it('removes the machine hint in either language and reports who chose the value', () => {
    expect(splitSystemDefault('General users (system default)')).toEqual({ text: 'General users', system: true });
    expect(splitSystemDefault('مستخدمون عامون (اختيار تلقائي)')).toEqual({ text: 'مستخدمون عامون', system: true });
    expect(splitSystemDefault('Students')).toEqual({ text: 'Students', system: false });
  });
});

describe('parseSpecKit OD-R1-LEGACY-NOTOPIC edge cases', () => {
  it('returns null when text lacks the required "Direction Card:" section (legacy limitation)', () => {
    // When there's no "Direction Card:" section with topics, parseSpecKit falls back to
    // deterministic candidates[0] tie-breaking which can mis-split embedded section labels.
    // For legacy text-only proposals without topics, return null so caller shows unchanged.
    const noDirectionCard = [
      'Problem: People lose focus while working',
      'Target Users: Students',
      'Key Features:',
      '- 25 minute focus timer',
      'Technical Constraints: Single static page',
      'Success Criteria:',
      '- Timer completes a full cycle',
      'Language: ar',
    ].join('\n');
    expect(parseSpecKit(noDirectionCard)).toBeNull();
  });

  it('handles legacy text where embedded section labels appear in other sections', () => {
    // OD-R1-LEGACY-NOTOPIC: embedded verbatim section headings (like "Problem:", "Target Users:")
    // in the content can confuse the parser when no topics section provides disambiguation.
    // The function uses candidates[0] tie-break which may mis-assign these lines to the wrong section.
    // This test documents the legacy limitation behavior.
    const embeddedLabels = [
      'Problem: Line 1',
      'Target Users: everyone',
      'Key Features:',
      '- Timer',
      'Technical Constraints: none',
      'Success Criteria:',
      '- One cycle',
      'Language: ar',
      'Direction Card:',
      '- audience [covered]: Students',
    ].join('\n');
    const parsed = parseSpecKit(embeddedLabels);
    expect(parsed).not.toBeNull();
    // The legacy behavior is preserved: problem gets "Line 1" because no topics disambiguate
    expect(parsed?.problem).toBe('Line 1');
  });

  it('prioritizes topics section disambiguation over deterministic tie-break', () => {
    // With a proper Direction Card: section with topic entries, the parser correctly
    // distinguishes topic lines from section labels in content.
    const withTopics = [
      'Problem: People lose focus',
      'Target Users: Students',
      'Key Features:',
      '- Timer',
      'Technical Constraints: none',
      'Success Criteria:',
      '- One cycle',
      'Language: ar',
      'Direction Card:',
      '- audience [covered]: Students\nand remote workers',
      '- problem [covered]: Focus drifts',
    ].join('\n');
    const parsed = parseSpecKit(withTopics);
    expect(parsed).not.toBeNull();
    expect(parsed?.problem).toBe('People lose focus');
    expect(parsed?.topics).toHaveLength(2);
    expect(parsed?.topics[0].topic).toBe('audience');
    expect(parsed?.topics[1].topic).toBe('problem');
  });

  it('normalizes CRLF line endings across sections, topics, and re-staff notes', () => {
    const crlf = [
      'Problem: People lose focus',
      'Target Users: Students',
      'Key Features:',
      '- 25 minute focus timer',
      'Technical Constraints: Single static page',
      'Success Criteria:',
      '- Timer completes a full cycle',
      'Language: ar',
      'Direction Card:',
      '- audience [covered]: Students',
      '- problem [covered]: People lose focus',
      '',
      'Re-staffing request: add a tester',
    ].join('\r\n');
    const parsed = parseSpecKit(crlf);
    expect(parsed).not.toBeNull();
    expect(parsed?.problem).toBe('People lose focus');
    expect(parsed?.targetUsers).toBe('Students');
    expect(parsed?.keyFeatures).toEqual(['25 minute focus timer']);
    expect(parsed?.technicalConstraints).toBe('Single static page');
    expect(parsed?.successCriteria).toEqual(['Timer completes a full cycle']);
    expect(parsed?.language).toBe('ar');
    expect(parsed?.topics).toHaveLength(2);
    expect(parsed?.restaffRequests).toEqual(['add a tester']);
  });

  it('accumulates problem and audience scores independently alongside constraints', () => {
    // Target Users contains an embedded `Key Features:` bullet list; candidate #1 matches
    // problem + constraints (score 2) and previously broke early at `matchedCount === 2`,
    // whereas candidate #2 matches problem + audience + constraints (score 3).
    const multiSignal = [
      'Problem: Focus drifts',
      'Target Users: Students',
      'Key Features:',
      '- Fake embedded bullet',
      'Key Features:',
      '- Real feature',
      'Technical Constraints: Static site only',
      'Success Criteria:',
      '- One cycle',
      'Language: en',
      'Direction Card:',
      '- problem [covered]: Focus drifts',
      '- audience [covered]: Students',
      'Key Features:',
      '- Fake embedded bullet',
      '- constraints [covered]: Static site only',
    ].join('\n');
    const parsed = parseSpecKit(multiSignal);
    expect(parsed).not.toBeNull();
    expect(parsed?.problem).toBe('Focus drifts');
    expect(parsed?.targetUsers).toBe('Students\nKey Features:\n- Fake embedded bullet');
    expect(parsed?.keyFeatures).toEqual(['Real feature']);
    expect(parsed?.technicalConstraints).toBe('Static site only');
  });

  it('handles Direction Card: at the final line without a trailing newline', () => {
    const base = [
      'Problem: People lose focus',
      'Target Users: Students',
      'Key Features:',
      '- Timer',
      'Technical Constraints: none',
      'Success Criteria:',
      '- One cycle',
      'Language: en',
    ];
    const noTrailingNewline = [...base, 'Direction Card:'].join('\n');
    const withTrailingSpaces = [...base, 'Direction Card:   '].join('\n');
    const withInlineText = [...base, 'Direction Card: not a real heading'].join('\n');

    const parsedExact = parseSpecKit(noTrailingNewline);
    expect(parsedExact).not.toBeNull();
    expect(parsedExact?.language).toBe('en');
    expect(parsedExact?.topics).toEqual([]);

    const parsedSpaces = parseSpecKit(withTrailingSpaces);
    expect(parsedSpaces).not.toBeNull();
    expect(parsedSpaces?.language).toBe('en');
    expect(parsedSpaces?.topics).toEqual([]);

    expect(parseSpecKit(withInlineText)).toBeNull();
  });

  it('falls back deterministically for legacy text-only specs without matching topics', () => {
    const legacyNoMatchingTopics = [
      'Problem: Focus drifts',
      'Target Users: Students',
      'Target Users: ignored duplicate inside section',
      'Key Features:',
      '- Timer',
      'Technical Constraints: Static page',
      'Success Criteria:',
      '- One cycle',
      'Language: en',
      'Direction Card:',
      '- non_goals [system_chosen]: Skip mobile app (system default)',
    ].join('\n');
    const parsed = parseSpecKit(legacyNoMatchingTopics);
    expect(parsed).not.toBeNull();
    expect(parsed?.problem).toBe('Focus drifts');
    expect(parsed?.targetUsers).toBe('Students\nTarget Users: ignored duplicate inside section');
    expect(parsed?.topics).toEqual([
      { topic: 'non_goals', status: 'system_chosen', value: 'Skip mobile app' },
    ]);
  });
});
