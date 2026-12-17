# Bounded repair3 (iteration 3 of max 3) — REVIEW-005 R5

Lead authorized repair3; checkpoint `repair3/006-repair.json` created before edits referencing `REVIEW-005.z6-review.20261217.json` (`894c3d67d793195eb6def648b67661f7e219734b6e9ecaf1846e7ef0ad2345f1`). Original evidence, frozen gates, cwd, and thresholds unchanged. Only `bridge-io/policy/2026-12-15-ui-assets/**` edited; `assemble-provenance.mjs` and `verify-assets.mjs` unchanged.

R5 fix:
1. `asset-contract.mjs` normalizes `pkg.bin` with `path.posix.normalize` (`./bin/tsc` -> `bin/tsc`, `bin/vite.js` -> `bin/vite.js`), rejects leading `/`, `\`, `\0`, `.`, `..`, and `..` escapes, and verifies `realpath(join(pkgRoot, normBin))` stays inside `pkgRoot`.
2. Wrapper verification strips `#` comment lines and blank lines, requires at least one non-comment `exec` invocation, and checks every `exec` line matches `exec <node> <targetArg> [$@]` whose normalized path ends with `/${pkgName}/${normBin}` and `realpath`-resolves (`$basedir/` anchored at `dirname(resolvedPath)`) to exact `targetPath`.
3. `asset-contract.test.mjs` fixture updated to `./bin/tsc` and `./bin/vite.js` with real pnpm-style `if [ -x "$basedir/node" ]; then exec ... else exec ... fi` wrappers omitting `./`, plus R5 tests for plain `bin/vite.js`, comment spoof with wrong `exec`, inline comment spoof, comment-only wrapper, and escaping/absolute `pkg.bin`.

Implementer selfchecks only (precommit and postcommit `A0`); no `A1`/install, `A2`/build, `A2b`/assembly, or `A3`/acceptance executed. Independent rereview by `z6-review` required before any verifier retry.
