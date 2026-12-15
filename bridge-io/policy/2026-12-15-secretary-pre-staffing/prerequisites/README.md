# Binary prerequisite — pending separate clean build

Status: **pending-separate-clean-build-not-executed**.

This implementer packet intentionally does **not** contain
`prerequisites/binary-manifest.json`. A separate clean build at
`f67788c31b10b59b2d41dd12c3416759d0154df2` must supply it before P0 can pass:

- build command: `cargo build --locked -p warshad --bin warshad`
- manifest path: `bridge-io/policy/2026-12-15-secretary-pre-staffing/prerequisites/binary-manifest.json`
- required fields: `schema`, `source_commit`, `clean_worktree`,
  `git_root_tree_sha256`, `build_command`, `build_exit`, `build_timestamp_utc`,
  `build_log_path`, `build_log_sha256`, `binary_path`, `binary_sha256`,
  `fresh_baseline_ref`

Until then, `validate.mjs --check-binary-manifest` must exit `2`. Do not infer
provenance from mtime or path, and do not build inside the runtime harness.
