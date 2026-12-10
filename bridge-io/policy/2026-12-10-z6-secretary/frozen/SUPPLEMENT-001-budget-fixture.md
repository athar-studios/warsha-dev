# Supplemental planning authorization 001 — budget fixture only

Status: awaiting separate reviewer approval BEFORE implementation. Planner: agent:secretary-lane. Authorized by lead message to create a separate supplemental artifact, not to change frozen gates. Original state.json, checkpoints/001-plan.json and HANDOFF.md remain unchanged. G1-G3 and every original summary assertion remain mandatory.

## Source evidence at ee566f68dcc55c41db461231646b5a6b1820b893

- apps/desktop/src/v3/pages/home/index.tsx:1120-1134 creates the pending interview project, then unconditionally calls setProjectBudget(project.id, round(Number(defaultBudget)*100)) at 1128-1129 before interviewStart at 1130.
- packages/client/src/index.ts:3637-3638 maps this call to JSON-RPC method budget.set with params { projectId, cents }.
- apps/desktop/src/v3/pages/home/ProjectSourcePicker.tsx:29-37 defaults mode=new_folder with empty parentDir/folderName. Validation at 86-95 permits both empty. resolveProjectSource at 122-127 returns {kind:'ready'} immediately for both empty, WITHOUT repoStatus/prepare/attach/clone.
- apps/desktop/src/v3/pages/home/index.tsx:1039-1047 calls createProject without repo path/url in that case. Therefore NO folder methods are necessary or authorized. Keep initial source controls unchanged/empty; do not type a real or fixture folder path.

## Narrow supplemental scope

Allow exactly budget.set as one additional deterministic, locally fulfilled fixture method ONLY. It must never be forwarded, invoke a backend, write a budget/DB/config/file, perform provider/model calls or mutate a real project. Return local JSON-RPC result null for a recognized fixture projectId and finite nonnegative integer cents matching the UI-selected fixture budget; reject any other params. Store at most browser-run in-memory fixture bookkeeping. Log method/count only, not payloads.

Expected transport request: browser POST to the intercepted synthetic local /rpc endpoint, JSON-RPC envelope method=budget.set, params={projectId:<current fixture pending project ID>,cents:<round(displayed selected default budget*100)>}, id=<client-generated>. Immediately fulfill locally with {jsonrpc:'2.0',id:<same id>,result:null}. Expected ordered journey RPC mutation subsequence on each start attempt: projects.create_pending -> budget.set -> interview.start. Failure/retry repetitions remain governed by existing fixture project assertions; no upstream calls exist. Subsequent interview.turn fixtures complete seven answers and display proposed roster/SpecKit at Inbox; STOP before any staffing or gate decision.

Everything else remains denied by default, in particular projects.prepare_existing_folder, projects.prepare_folder, projects.attach, any clone/create Github repo method, staffing approvals, gates.*, runs.start/resume/advance and unknown methods. No existing acceptance assertion is removed or weakened. Add instrumentation asserting budget.set was fulfilled locally at least once and budgetUpstreamRequests=0; preserve upstreamRequests=0, modelCalls=0, approvalsSent=0, runsBefore=0, runsAfter=0, forbiddenAttempts=0 and safety self-test.

## Review and handoff

Reviewer must confirm the source evidence, unchanged original artifacts, no folder methods, local-only fulfillment and preservation of G1-G3/all assertions. Record review in a separate artifact identifying this supplement before implementer adds this fixture. Until that approval, implementer retains deny-by-default for budget.set. This is a narrowly authorized planning supplement for an unimplemented prerequisite, not a repair-time redefinition of acceptance.
