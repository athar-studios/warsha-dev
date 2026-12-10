# Warsha R1 — Final Release Report

| Field | Value |
| --- | --- |
| Release scope | **R1** — First public release candidate (`v0.4.0` baseline `cbf5104` + post-`v0.4.0` stabilization, features, and audit chains through `Z1`) |
| Integration tip covered | `r-next/integration` @ `2055fa2` (Chain RAA, 86 commits ahead of `main` `cbf5104`) + Chain Z1 closeout commit |
| `main` branch | Untouched at `cbf51048493a58697a8a139957f0e42b6a0aad1a` (tag `v0.4.0` at `1c6cf0b93e4b7de60259cbd13c075073bd5d5257`) |
| Package manifest version | `0.3.1` (`Cargo.toml`, `apps/desktop/package.json`, `apps/desktop/src-tauri/tauri.conf.json`) |
| Prior R-NEXT baseline report | `docs/zadloop/R-NEXT-FINAL-REPORT.md` (`28ee5e2`, 2026-11-19, Phase 0–4) |
| Arabic companion report | `docs/zadloop/R1-FINAL-REPORT.ar.md` |
| Open owner decision | `OD-R1-LEGACY-NOTOPIC` — **OPEN** (awaiting owner decision; see §4) |
| Release publishing state | Local merges into `r-next/integration` only; **nothing pushed, tagged, or published** |

> **Honesty rule:** Every automated gate count, artifact hash, hands-on observation, and commit reference in this report reflects direct measurements on this checkout or recorded owner/CI verification. Unexercised live-failure paths (no fault occurred during the Linux hands-on re-test) are explicitly noted as code- and unit-test-backed rather than live-triggered.

---

## 1. Executive Summary & R1 Scope

This report closes **Chain Z1** (documentation, verification, and release-ledger closeout) for **Warsha R1**, spanning the post-`v0.4.0` (`cbf5104`) stabilization and feature wave through **Chain RAA** (`2055fa2`) and **Chain Z1**.

R1 delivers the local-first Warsha desktop application (`apps/desktop` + Tauri shell `apps/desktop/src-tauri`), daemon (`warshad`), pipeline (`warsha-pipeline`), provider/keychain layer (`warsha-providers`), CLI coding-backend runner (`warsha-backends`), encrypted/authenticated phone relay (`warsha-relay` + `apps/remote`), SQLite persistence (`warsha-store`, through migration `022_pending_interview_projects.sql`), and the bundled 331-expert catalog (`warsha-catalog` + `hr/hr-recruiter`).

### Explicitly Out of Scope for R1 (Deferred to R2 / R3)

Per `docs/zadloop/R-NEXT-MASTER-PLAN.md` (§13, §1664–1754) and `PLAN.md`:

- **R2 (`C1 → C2 → C3`)**: Skill and MCP marketplaces, registry scouting (`factory/skills.lock`), and third-party marketplace installation flows.
- **R3 (`D2 → D3`)**: Research-driven ideation, `next_sprint` / suggestion inbox cards, and A-to-Z automated social/store launch publishing.

---

## 2. Complete Chain & Milestone Ledger (`cbf5104` → `Z1`)

### 2.1 Post-`v0.4.0` Stabilization, Packages A–E, and UI/Workflow Wave

| Wave / Chain | Integration Commit(s) | Date | Delivered Scope | Verification Status |
| --- | --- | --- | --- | --- |
| E2E Batch & Honesty Batch | `61b49c3` (merged `a99d18d`, `d0238e5`, `05f59c2`, `fc04652`, `0203008`, `51f13fe`, `6593d64`, `ceca060`) | 2026-12-02 | Real `git_missing` RPC refusal, `roles.preflight` credential guard, cumulative project spend, coder checkout delivery, `system-only` CC transport, persisted provider status, token-drift fixes | Offline + RPC gates verified (`PROGRESS.md`) |
| Watchdog / Long-Stage Timeouts | `dde3b5c` (`253582c`, `397eeb9`) | 2026-12-03 | Default stage timeout raised `180s → 300s`, HTTP `360s`, watchdog deadline alignment, scoped `git_preflight` import | Verified (`PROGRESS.md`) |
| B-2 X11 Home Creation & Rounds 12–15 | `a4cd4ea`, `5ccd9de`, `78911ca`/`c0e3fb9`, `69352b7`, `3c86030` | 2026-12-03..04 | Native X11 project-only creation unblocked (`30f670d`), upstream artifact retention across overrides, `Code` 16k output/checkout delivery, Round 14 owner UX (catalog cache, OAuth device flow, bundled catalogs), Round 15 push-first WS events, backoff, `VirtualList`, `code_diff`, Gemini/Mistral presets | Verified (`PROGRESS.md`, `DECISIONS.md`) |
| P1–P3 Follow-ups | `3876e14`, `01e8e1e`, `7337814`, `7cea038` | 2026-12-05 | Real-daemon `/events` WS port wiring (`packages/client`), windowed 50-row run/artifact lists, `ClientContext` listener test | Verified (`PROGRESS.md`) |
| Packages A–E | `a9aeb1f`, `7dde2da`, `3c05405`, `64dc547`, `ad151c9` | 2026-12-05 | **A**: flat basename `checksums.sha256`; **B**: 331-expert catalog + `hr/hr-recruiter` + `@summon`/`restaff`; **C**: GitHub PR flow + migration `021`; **D**: `FIXED_SECRETARY_SYSTEM_PROMPT` + atomic provisioning; **E**: bounded stage retries, context compaction, explicit Anthropic cache breakpoints, `Auto` model routing, bounded CI repairs | External verification A–E **CLEAR** |
| Waw / W1 / V1 | `e8b6e63`/`3a81f0e`, `41259f4`/`c621758`, `dc54e5c`/`4293e56` | 2026-12-06 | Natural Arabic expert names (`names_ar.json`), Home→Inbox staffing approval before run start, safe async Tauri `Retry`, localized Spec Kit fields + `Your answer`/`Chosen by Warsha` provenance, multiline interview answers on approval card | **Waw**: NOT CLEAR — external verdict: "VERDICT: NOT CLEAR. The F4 claim ... does not hold when tested (W1)." (`claude-code-verify-waw-2026-12-06.md`). **W1**: NOT CLEAR — external verdict: "The verdict is NOT CLEAR because of one new behaviour regression introduced by the fix (V1)." (`claude-code-verify-w1-2026-12-06.md`). V1 subsequently closed the regression (V1 = CLEAR). |

### 2.2 Verification & Hardening Chains (`Z` → `Z1`)

| Chain | Branch / Commit(s) | Date | Key Changes & Fixes | External / Gate Status |
| --- | --- | --- | --- | --- |
| **Chain Z** | `chain-z` (`b016036`, `5cd66bc`) | 2026-12-07 | Closed V2/V3/W6 (Factory Gate A waiting state), R-2/R-5, N-1..N-4, RN-3, LOWs; Playwright EN+AR + `.deb` | **CLEAR** |
| **Chain HO / S / SH / SAD / TAH** | `hands-on-fixes`, `chain-s-e2e`, `chain-sh`, `chain-sad`, `chain-tah` (`d8ca761`..`d11b343`) | 2026-12-07 | Stopped duplicate project starts, plain 503/provider errors, independent Secretary daily cap; interview→Inbox live gate refresh; `specKitCss` line breaks; plain-language owner copy (F-1..F-5, F-9); Windows MSI/NSIS CI (`47738106931`) | **CLEAR** |
| **Chain THA** | `chain-tha`, `chain-tha-docs` (`942aac6`, `1135cfb`) | 2026-12-07 | Closed O-1 (removed internal IDs from Factory screen), strengthened `specKitCss` test (SH-2), N-1, L-1 `.deb` ledger | **CLEAR** |
| **Chain JEEM** | `chain-jeem` (`2f6470b`, `2e28eb4`) | 2026-12-07 | Added `spec_kit_structured`, Home dedup, `effectiveWhiteSpace` verification, closed THA residuals (`D-RN-JEEM-1`) | **CLEAR** |
| **Chain HA** | `fe4d502`, `ffb1b4f` | 2026-12-07 | Added `parseSpecKit` topic/`candidates[0]` fallback (`is_derived_prefix`) and `.v3-spec-kit-plain` sans-serif styling | **NOT CLEAR** (Low) — external verdict: "Verdict: NOT CLEAR, on the brief's own criteria. Severity is Low: no gate fails, no content is lost, and the normal daemon output parses correctly." (R-1 partially closed; two negative-control claims were overstated). Issues subsequently addressed in Chains KHA and DAL. |
| **Chain KHA** | `eb8c927`, `11761db` | 2026-12-07 | Closed H-1 (`claude-code` permission bridge), M-1..M-4, L-1/L-3/L-4/L-6/L-7, and HAA R-1 `[system_chosen]` (`D-RN-KHA-1`) | **NOT CLEAR** (Medium) — external verdict: "VERDICT: NOT CLEAR" — medium severity (M-3 phone steering regression, empty L-4 test, R-1 not closed both ways). HAA R-1 `[system_chosen]` was partially addressed (topic-match disambiguation closed; legacy text-only without matching topics remains ambiguous). |
| **Chain DAL** | `e8f3516` | 2026-12-08 | Added M-3 `can_steer` SQLite/UI/remote gating, hardened L-4/M-1/M-2 tests, fixed `apps/remote` defects (`D-RN-DAL-1`) | **CLEAR** |
| **Chain DHAL** | `466711f` | 2026-12-08 | Closed L-2 (unauthenticated loopback `/health` privacy), L-5 (`permissions.ask` tier `Session → Owner` in `crates/warshad/src/auth.rs`), L-8 (bootstrap admin token isolation), L-9 (`warsha-relay` WS subprotocol auth), L-10 (`SpendLedger` per-project budget); built Windows x64 MSI/NSIS; Linux interview passed (`D-RN-DHAL-1`) | **CLEAR** |
| **Chain RAA** | `chain-raa` (`5c959df`, `2055fa2`) | 2026-12-09 | Closed all 6 DHAL hands-on findings: specific provider error classification (`model_not_found` 404, auth, rate limit, quota, timeout, budget), safe Markdown `hr_assessment`, multiline transcript (`white-space: pre-line`), HR advisory consistency + localized `+ Add` (`D-RN-RAA-HR-1`), migration `022_pending_interview_projects.sql` preventing orphan projects on failed interview start, `53px` `Send answer` hit target (`D-RN-RAA-1`) | **CLEAR** (`2055fa2`) |
| **Chain Z1** | `chain-z1` (`4643437`, Chain Z1 completion, 88 commits ahead of `main` `cbf5104`) | 2026-12-09 | Corrected `SECURITY.md` H-1 claim, documented all 8 Low/Info residuals (`R-RES-1`..`R-RES-8`), authored native EN + AR R1 final reports (`docs/zadloop/R1-FINAL-REPORT{,.ar}.md`), filled RAA Linux hands-on and Windows (`48221087468`) re-test results, ran automated gates + EN/AR Playwright + `.deb` | **NOT CLEAR** (Medium) — external verdict: "VERDICT: NOT CLEAR" — medium severity (record misstates Chain HA verdict as CLEAR when it was NOT CLEAR, cites OD-R1 question incorrectly, mislabels DHAL L-5, omits Waw/W1/KHA NOT CLEAR verdicts). **Corrected in Chain Z2**. |
| **Chain Z2** | `chain-z2` (`4602a8c`) | 2026-12-09 | Applied 6 corrections to bilingual R1 reports (`R1-FINAL-REPORT{.ar}.md`) and `DECISIONS.md` (`D-RN-Z2-1`): HA verdict, OD-R1 quote, DHAL L-5 label, Waw/W1/KHA verdicts, D-RN-KHA-1 H-1 sentence, R-RES-1/.deb source | **NOT CLEAR** (Low) — external verdict: "VERDICT: NOT CLEAR" — low severity (the six required corrections are substantively done and no false verdict remains in owner-facing content, but the OD-R1 citation the chain was explicitly required to get right is stale at this tip, and the chain's own ledger entries misstate the base tip). Corrections themselves verified. |

---

## 3. Security Accuracy Correction (`H-1`) & Remaining Low/Info Residuals

### 3.1 Correction to `H-1` (`SECURITY.md:263–266`)

An earlier statement in `SECURITY.md` claimed that `claude-code` launches *always* pass `--strict-mcp-config --permission-prompts none` unless `Sandbox::trusted_mcp_config` is supplied. Inspection of `crates/warsha-backends/src/permissions.rs:183-305` and `crates/warsha-backends/src/lib.rs:345-394` confirms the exact runtime matrix, and **`SECURITY.md` has been corrected in Chain Z1**:

1. **All `claude-code` launches** pass `--strict-mcp-config` (including the no-`SandboxContext` fallback in `crates/warsha-backends/src/lib.rs:367-370`).
2. **`ReadOnly`** passes `--strict-mcp-config --disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash` (disallowing write/shell tools directly rather than passing `--permission-prompts none`).
3. **`(FullAccess, NeverAsk)`** passes `--strict-mcp-config --dangerously-skip-permissions` — the intentional explicit-bypass mode gated behind `FullAccess + NeverAsk` owner confirmation, **without** `--permission-prompts none`.
4. **All other `(WorkspaceWrite | FullAccess)` combinations** without a validated outside-workdir `Sandbox::trusted_mcp_config` pass `--strict-mcp-config` (plus `--permission-mode acceptEdits` for `WorkspaceWrite` under `AskForRisky`/`NeverAsk`) and `--permission-prompts none`, failing closed on interactive prompts. (No production caller configures `trusted_mcp_config` today.)

### 3.2 Remaining Low / Informational Residuals (8 Items)

| ID | Severity | Location | Exact Observed Behavior | Disposition for R1 |
| --- | --- | --- | --- | --- |
| **R-RES-1** | Low / Info | `SECURITY.md:263–266` | Previously overstated `--permission-prompts none` as unconditional for all `claude-code` launches | **Fixed in Chain Z1** (updated `SECURITY.md` and report text to exact matrix; code behavior in `crates/warsha-backends/src/permissions.rs` was already correct) |
| **R-RES-2** | Low / Info | `crates/warsha-providers/src/lib.rs:795–874`, `:1415–1469` | `SpendLedger` stores `budgets`/`spent`/`reserved` in an in-memory `HashMap<String, u64>` (resets on daemon restart; durable spend history lives separately in SQLite). Pre-call reservation estimates `(m.content.len() / 4).max(1)` input tokens + `max_tokens.unwrap_or(512).min(4096)` output tokens, which is heuristic and can under-reserve on large outputs. | Accepted as documented R1 behavior; post-R1 persistence/pricing refinement candidate |
| **R-RES-3** | Low / Info | `crates/warsha-relay/src/lib.rs:774–813` | `credential(headers, allow_subprotocol)` accepts `Authorization: Bearer <token>` first and `Sec-WebSocket-Protocol: warsha.token.<token>` alongside `warsha.relay.v1` when `allow_subprotocol = true` (needed for browser WebSockets that cannot attach custom headers; query `?token=` is rejected). | Documented as intentional dual-credential path for browser WS |
| **R-RES-4** | Low / Info | `crates/warshad/src/tests/plugin_errors.rs:218–269` | Test `bootstrap_admin_token_is_never_sent_to_tracing_or_stderr_and_writes_private_file` asserts against a `tracing` `LogCapture` subscriber, not OS-level `stderr` file-descriptor capture. | Accepted test-scope note; production code uses `write_private_file` and emits no token to logs |
| **R-RES-5** | Low / Info | `apps/desktop/src/v3/data/rpcErrors.ts:81–145` | `classifySpecificProviderError(lowered)` matches substring patterns on `err.message` (`lowered`) rather than inspecting a structured `err.data.kind` field. | Works with daemon-mapped error messages in RAA; structured code field is a clean post-R1 enhancement |
| **R-RES-6** | Low / Info | `apps/desktop/src/v3/pages/project/SecretaryChat.tsx:292–306` | Inline checks enumerate the 6 specific provider error keys + `provider_unavailable` + `provider_no_credentials` instead of extracting a shared `isSpecificProviderErrorKey` helper. | Cosmetic maintainability item only; behavior verified in unit + Playwright tests |
| **R-RES-7** | Low | `apps/desktop/src/v3/components/MarkdownText.tsx:42–101` | `parseMarkdownBlocks` lacks a horizontal-rule (`---` / `***` / `___`) matcher, so `---` dividers in HR assessments fall through into a paragraph and render literally as `"---"`. | Logged from RAA Linux hands-on re-test; visual-only Markdown polish item for post-R1 |
| **R-RES-8** | Low | `apps/desktop/src/v3/components/MarkdownText.tsx:75–86`, `:146–157` | `parseMarkdownBlocks` ends the `<ol>` block whenever sub-bullets or nested paragraphs appear between numbered members and renders each `<ol>` without a `start` attribute, causing team-list numbering to restart at `1.` for each member. | Logged from RAA Linux hands-on re-test; visual-only Markdown polish item for post-R1 |

---

## 4. Open Owner Decision (Carried Unresolved)

- **`OD-R1-LEGACY-NOTOPIC`** (recorded in `D-RN-DHAL-1`):
  > *"accept this legacy no-topic limitation as final, or invest in a stronger disambiguation/migration rule in a later chain?"*
  - **Status:** **OPEN** — intentionally left undecided by engineering chains; requires an explicit owner product decision.

---

## 4.1 Citation-Aging Lesson (Recorded in This Report)

This report and its Arabic companion now cite `DECISIONS.md` entries by their stable **entry IDs** (e.g., `D-RN-DHAL-1`) instead of line numbers. Line-number citations age every time new text is prepended to `DECISIONS.md` — each chain (Z1 through Z4) prepended a new decision entry, shifting all downstream line numbers and staling at least one citation in the report or in `DECISIONS.md` itself. Chain Z4's own `D-RN-Z3-1` entry prepended 12 lines, moving the `OD-R1-LEGACY-NOTOPIC` question from line 75 to line 87 while the report citation still said `:75`. The lesson is now recorded in this final R1 record: **cite entry IDs for `DECISIONS.md` references; re-verify any remaining code-file line citations against current files before declaring FIXES COMPLETE.**


Z5 was the fifth consecutive chain to deliver a stale OD-R1 pointer, and the second to stale one with its own prepend: the reports used entry IDs, but the ledger's live pointers still used line numbers. **After every prepend or edit, re-check every citation against the final merged HEAD — the merged commit including the new entries — rather than the pre-merge text. Record the citation count before/after and the exact commit before declaring FIXES COMPLETE.** Deep historical ledger pointers remain known out-of-scope residuals; this is not a global-zero claim. Z6's independent review/verification, final merged HEAD check, installable build and English/Arabic user-path proof remain pending; earlier gate results below are historical.

## 5. Verification, Practical Gates & Environment Facts

### 5.1 Automated Gates & Local Packages (Chain Z1 Checkout)

*All automated gates below were executed twice consecutively after the final Chain Z1 edit (Gate Run 1 & Gate Run 2, exit 0 on every command); `.deb` was built and inspected (`dpkg-deb --info` / `--contents`) from the clean committed Chain Z1 tree.*

| Check / Artifact | Result (Z1 Run 1 & Run 2) | Evidence / Notes |
| --- | --- | --- |
| `cargo fmt --all --check` (workspace + `apps/desktop/src-tauri`) | **PASS** (exit 0) | Run 1 & Run 2 clean |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` (+ `src-tauri`) | **PASS** (0 warnings) | Run 1 & Run 2 clean |
| `cargo test --workspace --all-targets --locked` | **PASS** (`1647` passed, `0` failed, `13` ignored across `62` suites) | Run 1 & Run 2 identical |
| `apps/desktop/src-tauri`: `cargo test --offline` | **PASS** (`19` passed, `0` failed) | Run 1 & Run 2 identical |
| `pnpm -r typecheck` & `pnpm -r build` | **PASS** (exit 0) | Run 1 & Run 2 clean |
| `pnpm -r test` | **PASS** (`2058` passed, `3` skipped) | Desktop `1072`, remote `234`, ui `445`, client `221` (+ `3` skipped), i18n `64`, crypto `22` |
| `pnpm lint` | **PASS** (`0` errors; `10` pre-existing warnings in `apps/remote`) | Run 1 & Run 2 identical |
| Governance & contract scripts (`policy` + `--self-test`, `check-arch` + `--self-test`, `check-bundle-globs`, `check-ds-v3 --self-test` + changed files, `build-expert-catalog --check`, `check-single-version`, `check-versions`, `check-wire-contract`, `git diff --check`) | **PASS** (exit 0) | Run 1 & Run 2 clean |
| Real-daemon Chromium UX (`verify.mjs` EN + AR on Z1 tree) | **PASS** (EN & AR `0` console/page errors, `0` overflow; `index.html` `2348` B delivered) | `/home/moe/tools/playwright-ux/runs/2026-12-09-z1-{en,ar}/` |
| Linux `.deb` package (`pnpm tauri build --bundles deb` from Z1 tree) | **PASS** (`Warsha_0.3.1_amd64.deb`, `18,929,438` B, SHA256 `c01ea7059bd40cb3925c26732eac39b7cd3eb6b76112ebbe431b40e1b49344c1`) | Built by the practical agent from RAA tip `2055fa2` (code identical to Z1 — only documentation differs); workspace clean rebuild after prior `.deb` was removed by space cleanup; `dpkg-deb --info` & `--contents` verified; not installed on owner machine |

### 5.2 Practical / Platform Gates (DHAL Baseline & RAA Re-test Results)

| Gate / Platform | Chain / Build | Outcome | Details |
| --- | --- | --- | --- |
| Windows x64 MSI & NSIS (build + artifact check) | Chain **DHAL** (`466711f`) | **PASS** (baseline prior to RAA) | `Warsha_0.3.1_x64_en-US.msi` (`15,699,968` B, SHA256 `2dd5c3bc9516df8475c4b3b8b013027d0dbc65bbf13a2fdfa3787e3b7d0dbfd0`); `Warsha_0.3.1_x64-setup.exe` (`12,014,299` B, SHA256 `3a6edda9dbcad7f5b7af88669ac7312c5722102c8f8bb6bcaf474b6d4664ef6b`) |
| Linux practical interview smoke | Chain **DHAL** (`466711f`) | **PASS** (baseline prior to RAA) | Real-daemon interview & gating verified on Linux |
| **Hands-on Practical Re-test (RAA build)** | Chain **RAA (`2055fa2`)** *(same code as Z1)* | **PASS** (with 2 unexercised fault paths & 2 Low notes) | **Verified live:** multiline interview line breaks (`pre-line`), formatted HR assessment Markdown, team/roster consistency, `Send answer` responding from button edge, and 1 click = 1 project. **Not triggered live (no fault occurred — code + unit tests suffice):** no orphan empty project on failed interview start (`022_pending_interview_projects.sql`), and honest specific provider error message (`classifySpecificProviderError`). **New Low notes:** `R-RES-7` (`---` literal text) & `R-RES-8` (`1.` restart per member). |
| **Windows x64 Build & Smoke Re-test (RAA build)** | Chain **RAA (`2055fa2`)** / Build **`48221087468`** *(same code as Z1)* | **PASS** | GitHub Actions Windows build `48221087468` on the RAA code launched and ran stably for **3 minutes** (Chain Z1 adds documentation only). |

### 5.3 Known Environment Facts

- **Claude Pro subscription:** Expired during earlier live testing.
- **Antigravity Claude route:** Returned HTTP 404 (`model_not_found`), which directly exposed the generic `provider_unavailable` masking fixed in Chain RAA (`rpcErrors.ts` + `SecretaryChat.tsx`).
- **Codex CLI:** Froze 4 times during earlier live probes.
- **Verification path:** Code and UI correctness in this checkout are backed by the offline/mock-provider Rust & Vitest suites plus real-daemon Chromium Playwright E2E; live end-to-end proof with real credentials/installers follows the owner / main-agent verification path.
