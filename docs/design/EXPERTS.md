# Experts, teams and staffing — design (Package B, EX1)

Status: design accepted by the lead on 2026-12-05 (self-review, not independent). It builds on the staffing
slice that already ships (`crates/warshad/src/staffing.rs`, migration `019_agent_provisioning.sql`, the fixed
Secretary prompt). Nothing in that slice is rebuilt.

## 1. Data model

An **expert** is data, never code.

| field | meaning |
| --- | --- |
| `id` | `<category>/<slug>`, e.g. `hr/hr-recruiter` (the staffing slice already uses this id) |
| `name` / `name_ar` | English name from the persona; Arabic name written natively |
| `category` | one of the 22 catalog categories |
| `icon` | the persona emoji |
| `description` / `description_ar` | one sentence; Arabic is written natively where present |
| `persona` | the markdown persona prompt, stored apart from the index and loaded on demand |
| `routing_key` | suggested model routing key (one of the 13 `Role` wire names) |
| `tools_policy` | `none` \| `read_only` \| `workspace_write` |
| `source` | `builtin` \| `custom` \| `imported` |
| `enabled` | per-owner switch, persisted in the store, never in the shipped data |

A **team** has 2 to 8 distinct experts and one lead. A **roster** is one project's hired set: core members plus
project-specific experts. A **spec kit** is the Secretary's written proposal for the project (goal, scope,
acceptance criteria, risks). Roster and spec kit are approved together.

## 2. Shipped catalog

- Source: the `agency-agents` persona set (331 experts, 22 categories, 5 teams), MIT. The licence text and a
  source-attribution file ship next to the data (`data/experts/LICENSE-agency-agents`,
  `data/experts/ATTRIBUTION.md`); the HR expert `hr/hr-recruiter` is mandatory and verified by a test.
- Layout: `data/experts/index.json` (small, `include_str!`) and `data/experts/personas.ndjson.gz` (the 4 MB of
  persona prompts, gzip, `include_bytes!`, decoded only when one persona is requested). Round 15 removed a
  6.4 MB `include_str!`; the index stays small and the bodies are never parsed at start-up.
- Built by `scripts/build-expert-catalog.mjs` from the upstream tree; the build is deterministic (sorted ids) and a
  test pins counts (331 / 22 / 5) and the checksum of the committed files.
- Arabic: category names, team names, every expert name, and the core and HR descriptions are written natively;
  the remaining descriptions fall back to English until written. The fallback is shown in the UI as English text,
  never as a machine translation.

## 3. Staffing algorithm (extends `staffing.rs`)

1. Interview completes → `assess_brief` (existing) produces a `ProjectAssessment`.
2. `compose_roster` (existing) returns the core preset (PM, Secretary, Reviewer) plus project-specific roles. New:
   each rostered role is bound to a catalog expert (`expert_for_role`), the HR expert is named as the consultant.
3. `propose_staffing` (existing) writes one provisioning record per member; new: it also persists the roster
   (`project_rosters`, status `proposed`) and the spec kit.
4. The owner sees the proposal in the Simple-mode inbox: **Approve**, **Edit roster**, **Re-staff**. No stage past
   intake starts while the roster is `proposed`.
5. Approve → status `approved`; the run starts with a pipeline generated from the roster (section 4).
6. Re-staffing after approval only goes through a change request or a stage outcome and passes the same
   approval; a direct edit of an approved roster is refused.

## 4. Pipeline generation

`stages_for_roster(roster) -> Vec<Stage>`: gates and the Idea/Feedback bookends are always present; a work stage is
present only when its role is on the roster:

| stage | needs role |
| --- | --- |
| Research | Researcher |
| PrdSpec | PM |
| Design | Designer |
| PlanTasks | Architect |
| Code | Coder |
| ReviewQaSecurity | Reviewer, QA or Security |
| Release | Release |
| LaunchDrafts | Marketer |

The fixed pipeline stays as the preset **Core team** (the full 13-role roster) and is the fallback when a project
has no roster, so every existing run behaves exactly as before.

## 5. Budget, Factory, summon, suggestions

- Only hired roles consume budget; per-expert spend appears in Developers mode only.
- The Factory shows hired experts only.
- `@expert` in chat summons one enabled expert for that message (no roster change).
- Suggestions are decision-inbox cards produced from the brief ("this project mentions payments → add a security
  expert"). A suggestion never hires; only the owner's approval does.

## 6. Acceptance and proving tests

| piece | acceptance | proving test |
| --- | --- | --- |
| catalog | 331 experts, 22 categories, 5 teams, `hr/hr-recruiter` present, licence and attribution files present | `warsha-catalog` test pins counts, ids and file presence; fails if any file is removed |
| enable/disable | state persists across a store reopen; shipped data is never mutated | store + RPC test |
| teams | a team has 2 to 8 distinct experts and one lead | validation test (1 and 9 rejected) |
| staffing | proposal persists roster + spec kit; nothing starts before approval | daemon test: start is refused while `proposed`, accepted after approve |
| pipeline | roster without Designer/Marketer skips those stages; core preset equals the fixed pipeline | pure unit test over `stages_for_roster` |
| approval | re-staffing an approved roster directly is refused | RPC test |
| UI | Experts screen lists, filters, toggles; roster card approves in Simple mode (ar + en, RTL) | component tests + Playwright hands-on |

## 7. Out of scope here (disclosed)

Imported experts from arbitrary URLs and auto-hiring from external marketplaces; both need a security design of
their own. Custom experts are created by duplicating a built-in one.
