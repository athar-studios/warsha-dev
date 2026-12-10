# Static frontend helper implementation

Source-only clean build checkout: `/home/moe/Downloads/Warsha/.agents/worktrees/ui-assets-build` at `9a7f237789a9c7174a8072a6272d6ff59e0b79d1`. Implementation and acceptance are separate roles. Helpers never modify tracked source files; ignored frontend outputs are the only build edits.

Independent verifier runs capture once, after independent review, from this helper checkout, with a NEW absolute evidence directory (its parent must exist):

```
node bridge-io/policy/2026-12-11-z6-ui-assets/capture-assets.mjs /home/moe/Downloads/Warsha/.agents/worktrees/ui-assets-build /ABSOLUTE/NEW/EVIDENCE
```

Capture runs read-only version probes first, then exact frozen A1/A2 sequentially with inherited environment stripped. A failed prerequisite or gate is a STOP, not permission to retry, install tools, enable scripts, fetch online, or substitute a command. Raw command streams go directly to exclusive log files without pipelines. Receipt and logs remain on failure; no manifest is emitted. Existing dist/evidence is refused, not deleted.

For frozen A3, copy the successful generated manifest to `bridge-io/policy/2026-12-11-z6-ui-assets/asset-provenance.json` in this helper checkout (keep original capture output intact), then run exactly:

```
node bridge-io/policy/2026-12-11-z6-ui-assets/verify-assets.mjs bridge-io/policy/2026-12-11-z6-ui-assets/asset-provenance.json
```

Checker validates the real clean build checkout's pinned HEAD/tree/input object IDs, exact file set and hashes, successful raw log hashes, command strings, ordering, tracked-status attestations/current clean status and executable metadata. Source root is separate from helper HEAD; evidence and checker do not contaminate the source checkout. Use the canonical absolute build path above. Copying the manifest does not change its bytes or hash. Preserve all outputs for the fixture runner.

No A1/A2 executed during implementation. No browser, Rust, installer or product success is implied. Frozen plan/state/checkpoint remain at the planner's evidence directory; this file does not redefine gates.
