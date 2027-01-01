import type {
  GateSummary,
  McpApproval,
  ProjectId,
  ProjectSummary,
  RunId,
  RunSummary,
  Stage,
} from '@warsha/client';

import { findPendingGateAtCurrentStage } from './pages/inbox/gateHelpers';

/**
 * The one place that decides what is "waiting for the owner" (D-RN-E2E-UI-1).
 *
 * The Frame's Decisions badge, the Decisions page list, its empty state and its total badge all read
 * `selectWaitingDecisions`, so they cannot disagree. A run that ended (completed / cancelled / failed /
 * superseded) never waits on a gate, a gate only counts at its run's CURRENT stage (Amendment §5.5-b),
 * and a run whose project is no longer listed is stale.
 */

/** Run statuses that can never wait on the owner. */
const ENDED_RUN_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'cancelled',
  'failed',
  'superseded',
]);

export function isRunEnded(run: Pick<RunSummary, 'status'>): boolean {
  return ENDED_RUN_STATUSES.has(run.status);
}

/** One waiting gate decision. */
export interface InboxDecisionItem {
  kind: 'gate';
  id: string;
  projectId: ProjectId;
  projectName: string;
  runId: RunId;
  runStage: Stage;
  gateStage: Stage;
  updatedAt: string;
  runMode?: string;
}

/** One MCP tool call waiting for the owner's answer (`warshad::McpApproval`). */
export interface InboxMcpItem {
  kind: 'mcp';
  id: string;
  runId: RunId;
  server: string;
  tool: string;
  role: string;
  summary: string;
  requestedAt: string;
  updatedAt: string;
}

export type InboxItem = InboxDecisionItem | InboxMcpItem;

export function collectPendingDecisions(
  projects: readonly ProjectSummary[],
  runsByProject: Readonly<Record<string, readonly RunSummary[]>>,
  gatesByRun: Readonly<Record<string, readonly GateSummary[]>>
): InboxDecisionItem[] {
  const items: InboxDecisionItem[] = [];

  for (const project of projects) {
    const runs = runsByProject[project.id] ?? [];
    for (const run of runs) {
      if (isRunEnded(run)) continue;

      const gates = gatesByRun[run.id] ?? [];
      const pendingGate = findPendingGateAtCurrentStage(gates, run);
      if (pendingGate) {
        const updatedAt =
          run.updatedAt || run.startedAt || project.updatedAt || project.createdAt || '';
        items.push({
          kind: 'gate',
          id: `${project.id}-${run.id}-${pendingGate.stage}`,
          projectId: project.id,
          projectName: project.name,
          runId: run.id,
          runStage: run.stage,
          gateStage: pendingGate.stage,
          updatedAt,
          runMode: run.runMode,
        });
      }
    }
  }

  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return items;
}

/** One item per pending MCP approval, answered or not. */
export function collectMcpItems(approvals: readonly McpApproval[]): InboxMcpItem[] {
  return approvals.map((approval) => ({
    kind: 'mcp',
    id: approval.id,
    runId: approval.runId as RunId,
    server: approval.server,
    tool: approval.tool,
    role: approval.role,
    summary: approval.summary,
    requestedAt: approval.requestedAt,
    updatedAt: approval.requestedAt,
  }));
}

/** Both collectors merged and sorted once, newest first. */
export function mergeInboxItems(
  gates: readonly InboxDecisionItem[],
  mcp: readonly InboxMcpItem[]
): InboxItem[] {
  const items: InboxItem[] = [...gates, ...mcp];
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return items;
}

export interface WaitingDecisionsInput {
  projects: readonly ProjectSummary[] | null | undefined;
  runsByProject: Readonly<Record<string, readonly RunSummary[]>>;
  gatesByRun: Readonly<Record<string, readonly GateSummary[]>>;
  mcpApprovals?: readonly McpApproval[];
  /** Items the owner answered locally and the daemon has not yet reflected. */
  decidedIds?: ReadonlySet<string>;
}

/**
 * THE selector: every item waiting for the owner, newest first. The Decisions page renders it, the
 * empty state tests its length and the Frame badge shows its length.
 */
export function selectWaitingDecisions(input: WaitingDecisionsInput): InboxItem[] {
  const mcpItems = collectMcpItems(input.mcpApprovals ?? []);
  const merged = input.projects
    ? mergeInboxItems(
        collectPendingDecisions(input.projects, input.runsByProject, input.gatesByRun),
        mcpItems
      )
    : mcpItems;
  const decided = input.decidedIds;
  return decided && decided.size > 0 ? merged.filter((item) => !decided.has(item.id)) : merged;
}

/** The badge number: by construction the length of the list the Decisions page shows. */
export function countWaitingDecisions(input: WaitingDecisionsInput): number {
  return selectWaitingDecisions(input).length;
}

/** Newest run first: start time, then the run id so equal timestamps order deterministically. */
function compareRunsNewestFirst(a: RunSummary, b: RunSummary): number {
  return b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id);
}

/**
 * ONE failure card per project. Older failed runs of a project collapse into the newest failed run's
 * card (counted, not listed), and a project whose newest run is not failed — a retry or any later run
 * was started — has no failure card at all: the new run supersedes the old failure.
 */
export function selectFailedRunCards(
  runs: readonly RunSummary[]
): { run: RunSummary; count: number }[] {
  const byProject = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const list = byProject.get(run.projectId);
    if (list) list.push(run);
    else byProject.set(run.projectId, [run]);
  }
  const cards: { run: RunSummary; count: number }[] = [];
  for (const projectRuns of byProject.values()) {
    const ordered = [...projectRuns].sort(compareRunsNewestFirst);
    const newest = ordered[0];
    if (!newest || newest.status !== 'failed') continue;
    cards.push({ run: newest, count: ordered.filter((r) => r.status === 'failed').length });
  }
  return cards;
}

/**
 * Decisions the owner answered locally before the daemon's next list reflects it. One module-level
 * store so the Decisions page and the Frame badge drop an answered item at the same moment.
 */
let decidedDecisionIds: ReadonlySet<string> = new Set();
const decidedListeners = new Set<() => void>();

function emitDecided(): void {
  for (const listener of decidedListeners) listener();
}

export function markDecisionDecided(id: string): void {
  if (decidedDecisionIds.has(id)) return;
  decidedDecisionIds = new Set(decidedDecisionIds).add(id);
  emitDecided();
}

export function clearDecidedDecisions(): void {
  if (decidedDecisionIds.size === 0) return;
  decidedDecisionIds = new Set();
  emitDecided();
}

export function getDecidedDecisionIds(): ReadonlySet<string> {
  return decidedDecisionIds;
}

export function subscribeDecidedDecisions(listener: () => void): () => void {
  decidedListeners.add(listener);
  return () => {
    decidedListeners.delete(listener);
  };
}

// Client identity is the session boundary, not navigation or a failed reload.
let decisionClient: object | null = null;
export function bindDecisionClient(client: object | null): void {
  if (decisionClient === client) return;
  decisionClient = client;
  clearDecidedDecisions();
}
