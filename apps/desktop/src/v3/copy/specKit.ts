/**
 * Spec Kit rendering (W1). The daemon writes the specification as a plain English text block
 * (`BriefSlots::to_idea_text` in `crates/warshad/src/secretary.rs`) because that exact text is also
 * what the pipeline, Gate A and the HR consultant read. The owner must never see its machine
 * shape — the English labels, the snake_case topic ids, the `[covered]` / `[system_chosen]` status
 * codes — so this module parses the known shape into fields and the screen labels each one in the
 * active language. Text that does not have the known shape (a free-form idea, a hand-written
 * brief) is returned as `null` so the caller shows it unchanged: nothing is ever dropped.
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

/** Parse the daemon's Spec Kit text, or `null` when it is not in that shape. */
export function parseSpecKit(text: string): ParsedSpecKit | null {
  let body = text;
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
  // Every label must open a line, in order; anything else is not a Spec Kit.
  const starts: number[] = [];
  let from = 0;
  for (const label of LABELS) {
    let at: number;
    if (starts.length === 0) {
      at = body.startsWith(label) ? 0 : -1;
    } else {
      const found = body.indexOf(`\n${label}`, from);
      at = found < 0 ? -1 : found + 1;
    }
    if (at < 0) return null;
    starts.push(at);
    from = at + label.length;
  }
  const section = (i: number): string => {
    const end = i + 1 < starts.length ? starts[i + 1] - 1 : body.length;
    return body.slice(starts[i] + LABELS[i].length, end).replace(/^[ ]/, '').replace(/\n$/, '');
  };
  // A topic answer can span several lines; lines that do not open a new `- topic [status]:` entry
  // continue the entry above them, so the owner sees the whole answer in its original order.
  const topics: SpecTopic[] = [];
  for (const line of section(6).split('\n')) {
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
