# Bounded repair2 (max3) — REVIEW-004 R1–R4

Lead authorized repair2; checkpoint005-repair.json created before code edits. Original evidence/gates/cwd/thresholds unchanged. Only packet files edited; no install, build, assembly gate, or acceptance checker executed.

R1: walk excludes only exact workspace node_modules roots and desktop dist; still walks/rejects unexpected source entries and source symlinks. Live maps no longer cached. Dist/dependency outputs remain separately enumerated.
R2: restricted indentation-aware YAML parsing preserves nested importer specifier/version and inline resolution/integrity, with duplicate/malformed syntax rejection and mandatory package integrity. Tests assert known real lockfile values and reject integrity deletion/replacement.
R3: dependency maps include root plus four workspace node_modules directories. Tools bind exact desktop-local .bin paths, wrapper and underlying package executable hashes, package.json hashes and lockfile-pinned versions. Root node/pnpm are exact frozen paths with live version probes. Fixtures construct realistic pnpm workspace links/.bin wrappers without install/build. Negative controls replace workspace links, route tsc/vite to node, invent versions, and misroute wrapper bytes.
R4: both install/build require explicit empty before/after statuses, ISO timestamps, per-gate start<=finish and install-before-build. Assembler no longer fabricates defaults. Tests reject absent/dirty statuses and reversed times.

Selfchecks only. Prior precommit logs preserved; final postcommit log/receipt will identify tested commit. Independent rereview required before any verifier retry. No product/installer/Playwright/Cargo/Tauri success is inferred. Temporary local fixture checkouts retained without cleanup.
