# 2026-12-15-ui-assets helper handoff (implementer only)

- Implementation worktree: `/home/moe/Downloads/Warsha/.agents/worktrees/z6-ui-assets-impl`, branch `z6-ui-assets-impl`, base and HEAD `f67788c31b10b59b2d41dd12c3416759d0154df2`.
- Frozen plan: `PLAN.v2.json` SHA256 `997d8ef5a3f0c00a3470e211d5ae89333b8b0d81478c5beb854b111891c95540` (planner worktree, unchanged). State seq 2. Roles: planner `agent:ux-intake`, implementer `agent:ui-assets-impl`, reviewer `agent:z6-review`, verifier `agent:z6-doc-verify`.
- Allowlist honoured: only `bridge-io/policy/2026-12-15-ui-assets/**` written in this worktree. No `pnpm install`, no `vite build`, no Cargo/Tauri/daemon/model calls, no merge/push/publish in this worktree. A1/A2/A2b/A3 were NOT run by the implementer; only the A0 implementer-selfcheck (`node --test` on `asset-contract.test.mjs`) executed.

## Scripts (Node builtins only)

| script | purpose |
| --- | --- |
| `asset-contract.mjs` | Shared fail-closed contract: pinned source/tree/input object IDs, per-file mode+SHA256 for all mandatory inputs incl. `tsconfig.json`, optional-config absence, minimal pnpm-lock parser (importers/packages/snapshots), `.pnpm` node_modules map with symlink-escape rejection, dist hash map, manifest validator, forbidden installer-claim guard (top-level/gate keys only, so lockfile dep names are not false claims). |
| `asset-contract.test.mjs` | A0 negative controls + positive synthetic manifest: missing `tsconfig.json`, sourceInput mode mismatch, dependencyClosure tampering, lockfile hash tampering, escaping symlink, missing/extra/symlink dist file, wrong tool hash, nonzero exit, forbidden key, dirty/non-source checkout. |
| `assemble-provenance.mjs` | Gate A2b. Read-only over a clean build worktree; reads `<EVIDENCE_DIR>/{install.log,build.log,gate-records.json}`; emits `capture-result.json` + `asset-provenance.json` with exclusive-create (`wx`); stamps raw log hashes, tool executable hashes (node/pnpm/tsc/vite), timestamps; writes `assemble-result.json` receipt; preserves partial evidence on failure. Invocation: `node assemble-provenance.mjs --build-root <BUILD_DIR> --evidence-dir <EVIDENCE_DIR>`. |
| `verify-assets.mjs` | Gate A3 checker. `node verify-assets.mjs <EVIDENCE_DIR>/asset-provenance.json`. Machine-readable OK JSON on success; exit 1 with the failing assertion message on any mismatch. |

## Selfcheck evidence

- `implementer-selfcheck.log`: full A0 run — 13 tests, 13 pass, 0 fail, exit 0, inside the frozen 60s env-isolated `node --test` invocation.
- Defects caught and repaired during selfcheck: lockfile parser list entries (`- supports-color`), unexpected-importer assertion (real importers include `apps/remote`, `packages/crypto`), `typeof`+`&&` assertion bug on gate logPath, forbidden-claim regex false-positives on lockfile dependency names (`@tauri-apps/*`).

## Verifier sequence (pinned, manual; not run here)

1. Confirm reviewed SHA256 of the four scripts at this commit in `<IMPL_DIR>`.
2. Create a NEW clean `<BUILD_DIR>` at exact `f67788c` (empty tracked status, no pre-existing `dist`/`node_modules`, no helper scripts inside).
3. A0 in `<IMPL_DIR>`, then A1 (offline frozen install, store `/home/moe/.local/share/pnpm/store/v3`, `--ignore-scripts`) in `<BUILD_DIR>` capturing raw stdout/stderr to `<EVIDENCE_DIR>/install.log` and a gate record; A2 desktop build similarly to `build.log`; A2b `assemble-provenance.mjs`; A3 `verify-assets.mjs`. Stop on first nonzero; no online fallback, no script enabling.

Note: pnpm in this nested environment printed a `pnpm.overrides`-ignored warning during the version probe; the frozen gates run with the exact env-isolated commands from `PLAN.v2.json` and may surface that prerequisite as recorded raw-log evidence — never a reason to edit gates.
