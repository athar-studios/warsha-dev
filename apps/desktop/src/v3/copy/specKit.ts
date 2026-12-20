import type { StructuredSpecKit } from '@warsha/client';

/**
 * Spec Kit rendering (W1). The daemon writes the specification as a plain English text block
 * (`BriefSlots::to_idea_text` in `crates/warshad/src/secretary.rs`) because that exact text is also
 * what the pipeline, Gate A and the HR consultant read. The owner must never see its machine
 * shape — the English labels, the snake_case topic ids, the `[covered]` / `[system_chosen]` status
 * codes — so this module reads the structured wire field when present or parses the known shape
 * into fields and the screen labels each one in the active language. Text that does not have the
 * known shape (a free-form idea, a hand-written brief) is returned as `null` so the caller shows
 * it unchanged: nothing is ever dropped.
 */

export type SpecTopicStatus = 'covered' | 'system_chosen';

export interface SpecTopic {
  /** Catalog key of the interview topic (`audience`, `non_goals`, …); unknown ids are kept verbatim. */
  topic: string;
  status: SpecTopicStatus;
  value: string;
}

export interface ParsedSpecKit {
  problem: string;
  targetUsers: string;
  keyFeatures: string[];
  technicalConstraints: string;
  successCriteria: string[];
  language: string;
  topics: SpecTopic[];
  /**
   * Owner-written notes appended by "Re-staff with HR", oldest first. Every re-staff appends one
   * (V2), so there can be several; each is the owner's own words with the machine label removed.
   */
  restaffRequests: string[];
}

const RESTAFF_MARKER = '\n\nRe-staffing request: ';
const TOPIC_LINE = /^- ([a-z][a-z0-9_]*) \[(covered|system_chosen)\]: ?(.*)$/;
/** The system-default values end with a language-specific hint that the status badge now says. */
const SYSTEM_DEFAULT_SUFFIX = /\s*\((?:system default|اختيار تلقائي)\)\s*$/;

/** A value with the machine hint removed, and whether Warsha (not the owner) chose it. */
export function splitSystemDefault(value: string): { text: string; system: boolean } {
  const text = value.replace(SYSTEM_DEFAULT_SUFFIX, '');
  return { text, system: text !== value };
}

/** Section labels in the exact order `to_idea_text` writes them. */
const LABELS = [
  'Problem:',
  'Target Users:',
  'Key Features:',
  'Technical Constraints:',
  'Success Criteria:',
  'Language:',
  'Direction Card:',
] as const;

/**
 * Bullet items of a list section. An item can span several lines (the owner's answer had line
 * breaks): every line that does not open a new `- ` bullet belongs to the item above it, in order.
 */
function bullets(block: string): string[] {
  const items: string[] = [];
  for (const line of block.split('\n')) {
    if (/^- ?/.test(line)) items.push(line.replace(/^- ?/, '').trimEnd());
    else if (items.length > 0) items[items.length - 1] += `\n${line.trimEnd()}`;
    else if (line.trim().length > 0) items.push(line.trimEnd());
  }
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

/** Convert the daemon's structured Spec Kit payload into display fields without ambiguity. */
export function fromStructuredSpecKit(structured: StructuredSpecKit): ParsedSpecKit {
  const cleanTopic = (entry: StructuredSpecKit['topics'][number]): SpecTopic => {
    const status: SpecTopicStatus = entry.status === 'system_chosen' ? 'system_chosen' : 'covered';
    const trimmed = entry.value.trim();
    return {
      topic: entry.topic,
      status,
      value: status === 'system_chosen' ? trimmed.replace(SYSTEM_DEFAULT_SUFFIX, '') : trimmed,
    };
  };
  return {
    problem: structured.problem.trim(),
    targetUsers: structured.target_users.trim(),
    keyFeatures: structured.key_features.map((item) => item.trim()).filter(Boolean),
    technicalConstraints: structured.technical_constraints.trim(),
    successCriteria: structured.success_criteria.map((item) => item.trim()).filter(Boolean),
    language: structured.language.trim(),
    topics: structured.topics.map(cleanTopic),
    restaffRequests: structured.restaff_requests.map((note) => note.trim()).filter(Boolean),
  };
}

/** All line-start indices where `\n<label>` appears strictly inside `[minIndex, maxIndex)`. */
function findLineLabelPositions(body: string, label: string, minIndex: number, maxIndex: number): number[] {
  const positions: number[] = [];
  let cursor = Math.max(0, minIndex - 1);
  const needle = `\n${label}`;
  while (cursor < maxIndex) {
    const found = body.indexOf(needle, cursor);
    if (found < 0) break;
    const at = found + 1;
    if (at >= maxIndex) break;
    positions.push(at);
    cursor = at + label.length;
  }
  return positions;
}

/** True when the heading at `at` stands alone on its line and its next non-empty line is a `- ` bullet. */
function isBulletSectionHeading(body: string, label: string, at: number, limit: number): boolean {
  const after = body.indexOf('\n', at);
  if (after < 0 || after >= limit) return false;
  if (body.slice(at + label.length, after).trim().length > 0) return false;
  const nextLineEnd = body.indexOf('\n', after + 1);
  const nextLine = body.slice(after + 1, nextLineEnd >= 0 && nextLineEnd < limit ? nextLineEnd : limit).trimStart();
  return nextLine === '' || nextLine.startsWith('- ');
}

/** Parse the daemon's Spec Kit text, or `null` when it is not in that shape. */
export function parseSpecKit(text: string): ParsedSpecKit | null {
  let body = text.replace(/\r\n/g, '\n');
  let restaffRequests: string[] = [];
  const restaffAt = body.indexOf(RESTAFF_MARKER);
  if (restaffAt >= 0) {
    // Each re-staff appends its own marked note, so split on every marker, not just the first.
    restaffRequests = body
      .slice(restaffAt)
      .split(RESTAFF_MARKER)
      .map((note) => note.trim())
      .filter((note) => note.length > 0);
    body = body.slice(0, restaffAt);
  }
  // Anchor from the rigid tail (`Language:` -> `Direction Card:` -> `- topic [status]:`) so an
  // owner answer starting with `Target Users: ...` or `Technical Constraints: ...` stays in its
  // own section rather than hijacking the section boundary.
  if (!body.startsWith(LABELS[0])) return null;
  const s0 = 0;

  const dirCandidates = findLineLabelPositions(body, LABELS[6], LABELS[0].length, body.length).filter((at) => {
    const nl = body.indexOf('\n', at);
    if (nl < 0) {
      return body.slice(at + LABELS[6].length).trim().length === 0;
    }
    if (body.slice(at + LABELS[6].length, nl).trim().length > 0) return false;
    const nextNl = body.indexOf('\n', nl + 1);
    const firstTopic = body.slice(nl + 1, nextNl < 0 ? body.length : nextNl).trim();
    return firstTopic === '' || TOPIC_LINE.test(firstTopic);
  });
  const s6 = dirCandidates.at(-1) ?? -1;
  if (s6 < 0) return null;

  // Parse the Direction Card topics first so they can disambiguate any embedded section labels
  // in legacy text-only proposals, while keeping multi-line topic continuations intact.
  const topics: SpecTopic[] = [];
  const rawDirection = body.slice(s6 + LABELS[6].length).replace(/^[ ]/, '').replace(/\n$/, '');
  for (const line of rawDirection.split('\n')) {
    const match = TOPIC_LINE.exec(line.trim());
    if (match) {
      topics.push({ topic: match[1], status: match[2] as SpecTopicStatus, value: match[3].trimEnd() });
    } else if (topics.length > 0) {
      topics[topics.length - 1].value += `\n${line.trimEnd()}`;
    }
  }
  for (const entry of topics) {
    const value = entry.value.trim();
    entry.value = entry.status === 'system_chosen' ? value.replace(SYSTEM_DEFAULT_SUFFIX, '') : value;
  }
  const topicText = (name: string): string | undefined => topics.find((t) => t.topic === name)?.value;
  const topicProblem = topicText('problem');
  const topicAudience = topicText('audience');
  const topicConstraints = topicText('constraints');

  const langCandidates = findLineLabelPositions(body, LABELS[5], LABELS[0].length, s6).filter((at) => {
    const nl = body.indexOf('\n', at);
    return nl + 1 === s6;
  });
  const s5 = langCandidates.at(-1) ?? -1;
  if (s5 < 0) return null;

  const successCandidates = findLineLabelPositions(body, LABELS[4], LABELS[0].length, s5).filter((at) =>
    isBulletSectionHeading(body, LABELS[4], at, s5)
  );
  const s4 = successCandidates.at(-1) ?? -1;
  if (s4 < 0) return null;

  const featuresCandidates = findLineLabelPositions(body, LABELS[2], LABELS[0].length, s4).filter((at) =>
    isBulletSectionHeading(body, LABELS[2], at, s4)
  );
  const sliceField = (from: number, labelLen: number, next: number): string =>
    body.slice(from + labelLen, next - 1).replace(/^[ ]/, '').replace(/\n$/, '').trim();

  // For legacy text-only proposals: prefer the heading whose text matches the Direction Card topic
  // (comparing with system-default suffixes stripped so `[system_chosen]` topics match too, which
  // resolves both "Problem contains Target Users:" and "Target Users contains Target Users:");
  // when no topic disambiguates, anchor on the FIRST heading (`candidates[0]`) so a repeated label
  // inside Target Users or Technical Constraints stays in its section.
  let s2 = -1;
  let s1 = -1;
  let s3 = -1;
  let bestMatched = -1;
  for (const candidateS2 of featuresCandidates) {
    const targetCandidates = findLineLabelPositions(body, LABELS[1], LABELS[0].length, candidateS2);
    const constraintsCandidates = findLineLabelPositions(body, LABELS[3], candidateS2 + LABELS[2].length, s4);
    if (targetCandidates.length === 0 || constraintsCandidates.length === 0) continue;

    let chosenS1 = targetCandidates[0];
    let matchedCount = 0;
    let bestTargetScore = 0;
    for (const cand of targetCandidates) {
      let score = 0;
      if (
        topicProblem !== undefined &&
        splitSystemDefault(sliceField(s0, LABELS[0].length, cand)).text === topicProblem
      ) {
        score += 1;
      }
      if (
        topicAudience !== undefined &&
        splitSystemDefault(sliceField(cand, LABELS[1].length, candidateS2)).text === topicAudience
      ) {
        score += 1;
      }
      if (score > bestTargetScore) {
        bestTargetScore = score;
        chosenS1 = cand;
      }
    }
    matchedCount += bestTargetScore;

    let chosenS3 = constraintsCandidates[0];
    if (topicConstraints !== undefined) {
      const exactC = constraintsCandidates.find(
        (cand) => splitSystemDefault(sliceField(cand, LABELS[3].length, s4)).text === topicConstraints
      );
      if (exactC !== undefined) {
        chosenS3 = exactC;
        matchedCount += 1;
      }
    }

    if (matchedCount > bestMatched) {
      bestMatched = matchedCount;
      s2 = candidateS2;
      s1 = chosenS1;
      s3 = chosenS3;
      if (matchedCount === 3) break;
    }
  }
  if (s1 < 0 || s2 < 0 || s3 < 0) return null;

  const starts = [s0, s1, s2, s3, s4, s5, s6];
  const section = (i: number): string => {
    const end = i + 1 < starts.length ? starts[i + 1] - 1 : body.length;
    return body.slice(starts[i] + LABELS[i].length, end).replace(/^[ ]/, '').replace(/\n$/, '');
  };
  return {
    problem: section(0).trim(),
    targetUsers: section(1).trim(),
    keyFeatures: bullets(section(2)),
    technicalConstraints: section(3).trim(),
    successCriteria: bullets(section(4)),
    language: section(5).trim(),
    topics,
    restaffRequests,
  };
}
