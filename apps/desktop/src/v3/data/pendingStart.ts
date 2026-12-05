/**
 * Pending start (F3). A project started from Home or onboarding no longer calls `runs.start`
 * directly: the Secretary first evaluates it, consults the HR expert and proposes the SPEC KIT +
 * TEAM ROSTER (`staffing.restaff`). The owner's idea and budget wait here, persisted so a reload
 * between "proposed" and "approved" does not lose them, and the run starts only once the owner
 * approves the team.
 */
const KEY = 'warsha.pending-start.v1';

export interface PendingStart {
  idea: string;
  budgetCents?: number;
}

function read(): Record<string, PendingStart> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, PendingStart>)
      : {};
  } catch {
    return {};
  }
}

function write(value: Record<string, PendingStart>): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(value));
  } catch {
    // Storage unavailable: the owner can still start the run from the project page.
  }
}

export function setPendingStart(projectId: string, start: PendingStart): void {
  write({ ...read(), [projectId]: start });
}

export function getPendingStart(projectId: string): PendingStart | null {
  return read()[projectId] ?? null;
}

export function clearPendingStart(projectId: string): void {
  const all = read();
  delete all[projectId];
  write(all);
}
