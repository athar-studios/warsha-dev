# Repair iteration 1 — A0 source fixture isolation

Run: `2026-12-15-ui-assets`. Authority: lead bounded repair iteration 1, 2026-12-17. Prior independent verifier evidence is preserved at `/home/moe/Downloads/Warsha/.agents/worktrees/goal-round2-intake/bridge-io/policy/2026-12-15-ui-assets/verifier-20261217T1458Z/` (state/checkpoint seq4, repair1).

Confirmed failure: A0 at committed helper HEAD `c72a33db53b8e045ae7e2d9b50b9f8b243920548` exited1 because buildBaseManifest incorrectly equated implementation HEAD with pinned asset source `f67788c31b10b59b2d41dd12c3416759d0154df2`. A1/A2/A2b/A3 remain not-run. Prior precommit selfcheck was insufficient evidence of committed-helper usability.

Repair scope: `asset-contract.test.mjs` only. A0 now creates a disposable local shared-object clone (no remote/network) with a detached checkout of the exact frozen source commit. Positive/negative manifests use that separate fixture, regardless of implementation HEAD. SourceCommit assertions, production checker, gate commands/cwd and all previous controls remain unchanged. Added an actual dirty-tracked-source regression at exact source HEAD, rather than relying only on a different-HEAD rejection. The fixture is not an acceptance build checkout; no install/build is performed. Temporary fixtures are retained; no worktree/index reset or cleanup is performed.

Precommit A0 selfcheck: `A0-precommit.log` + `A0-precommit.exit`, 14/14 pass exit0, under exact frozen 60-second command from implementation cwd. A second exact A0 selfcheck will run after committing this repair, with its reviewed-target commit recorded separately. Both are implementer-selfchecks only, not independent acceptance or permission to retry verification before rereview.

Original selfcheck log and original verifier failure evidence are immutable and not replaced. No source edits, A1/install, A2/build, A2b/assembly, A3/acceptance execution, Cargo/Tauri, daemon, model/API, merge, push or publication. PROGRESS is recorded here because only the packet directory is writable for this assignment. Review returns to z6-review before z6-doc-verify may retry.
