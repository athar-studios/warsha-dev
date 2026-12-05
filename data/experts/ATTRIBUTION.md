# Expert catalog — source attribution

`index.json` and `personas.ndjson.gz` in this directory are derived from the **agency-agents** persona set
(331 personas in 22 categories), as redistributed in the npm package `@michengai/dsh-agency-agents` v1.3.1.

- Upstream: https://github.com/msitarzewski/agency-agents — Copyright (c) 2025 AgentLand Contributors / Michael Sitarzewski
  (baseline commit `3c9588880b7cafaec325a104899fd8bbe27e7d72`, 2026-08-26).
- Chinese descriptions: https://github.com/jnMetaCode/agency-agents-zh — Copyright (c) 2026 jnMetaCode.
- Licence: MIT. The full text is in `LICENSE-agency-agents` next to this file and must stay with any redistribution.

What Warsha changed: frontmatter was flattened into `index.json` (name, icon, description, category, routing key,
tools policy); the markdown persona bodies are kept verbatim in `personas.ndjson.gz`. Regenerate with
`node scripts/build-expert-catalog.mjs <agency-agents dir>`; verify with `--check`.
Warsha's own code is licensed separately (PolyForm Noncommercial 1.0.0); this data stays MIT.
