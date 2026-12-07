//! Wave 2 support — the conversions, seeding, import parsers and file-browser
//! guards the `harness.*`, `skills.*`, `plugins.*`, `models.*`, `integrations.*`
//! and `files.*` RPC methods are built from (PLAN.md Wave 2).
//!
//! Three rules run through this whole module, and they are the reason it exists as
//! a file of its own rather than as more methods in `lib.rs`:
//!
//! - **The store row is the record; the core definition is the wire shape.** A
//!   `StoredHarness` keeps its `HarnessDefinition` as JSON in `data_json` because
//!   the row's flat columns (`id`, `name`, `description`) exist for listing and
//!   searching while the stages and rules belong to the definition. Both halves are
//!   written from the same value, so they cannot drift, and a read that finds a
//!   damaged `data_json` rebuilds the definition from the columns rather than
//!   dropping the row from the catalog.
//! - **A bundled preset is never the copy the owner edited.** Seeding writes the
//!   presets only into a catalog that has nothing in it yet, so an owner who deleted
//!   or edited a bundled row is not overwritten by the next start — and a first run
//!   still gets a picker with content in it.
//! - **Nothing here reaches the network, and nothing here keeps a secret.** Import
//!   takes content, not a URL; a plugin's environment is stored as a *reference*
//!   with the material filed in the OS keychain; an integration's token is written
//!   to the keychain and redacted in the row, so no read can echo it.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use warsha_core::{
    CustomModelRecord, FileContent, FileDiff, FileEntry, HarnessDefinition, HarnessRules,
    HarnessStage, IntegrationConfig, IntegrationStatus, PluginDefinition, PluginToolDefinition,
    Role, SkillDefinition,
};
use warsha_store::{
    StoredCustomModel, StoredHarness, StoredIntegration, StoredPlugin, StoredSkill,
};

use crate::{DaemonError, Result, SettingsStore};

/// A refusal the RPC surface turns into a JSON-RPC error.
///
/// It is a sentence addressed to the owner — what went wrong and what to send
/// instead — never a stack trace or a path that could carry a secret.
pub type Refusal = String;

/// The result of a check that can only refuse: `Err` is always owner-addressable.
pub type Checked<T> = std::result::Result<T, Refusal>;

/// The file-extension table behind [`guess_mime`].
///
/// Deliberately short: these are the types the in-app viewer actually renders, and
/// anything else is reported as `text/plain` rather than guessed at by a table that
/// would be wrong the day a new language lands.
const MIME_TYPES: &[(&str, &str)] = &[
    ("md", "text/markdown"),
    ("markdown", "text/markdown"),
    ("txt", "text/plain"),
    ("json", "application/json"),
    ("jsonc", "application/json"),
    ("toml", "text/plain"),
    ("yaml", "text/yaml"),
    ("yml", "text/yaml"),
    ("rs", "text/rust"),
    ("ts", "text/typescript"),
    ("tsx", "text/tsx"),
    ("js", "text/javascript"),
    ("jsx", "text/javascript"),
    ("mjs", "text/javascript"),
    ("css", "text/css"),
    ("html", "text/html"),
    ("htm", "text/html"),
    ("svg", "image/svg+xml"),
    ("py", "text/x-python"),
    ("sh", "text/x-shellscript"),
    ("sql", "text/plain"),
    ("csv", "text/csv"),
];

/// The largest file `files.read` answers with.
///
/// The viewer pane is a text pane; a 400 MB log read into a JSON-RPC reply is a
/// daemon that stalls, and the honest refusal is cheaper than the incident.
const MAX_READ_BYTES: u64 = 1_048_576;

/// Match one simple glob pattern (`*` wildcards) against a name (case-insensitive).
pub fn matches_protected_glob(candidate: &str, pattern: &str) -> bool {
    let candidate = candidate.to_lowercase();
    let pattern = pattern.trim().to_lowercase();
    if pattern.is_empty() {
        return false;
    }
    if !pattern.contains('*') {
        return candidate == pattern;
    }
    let parts: Vec<&str> = pattern.split('*').collect();
    let mut rest = candidate.as_str();
    for (idx, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if idx == 0 {
            if let Some(after) = rest.strip_prefix(part) {
                rest = after;
            } else {
                return false;
            }
        } else if idx == parts.len() - 1 {
            return rest.ends_with(part);
        } else if let Some(pos) = rest.find(part) {
            rest = &rest[pos + part.len()..];
        } else {
            return false;
        }
    }
    true
}

/// Protected file detection using the built-in patterns and directories.
pub fn is_protected(name: &str) -> bool {
    let name = name.to_lowercase();
    let protected_patterns = [
        ".env",
        ".env.*",
        ".envrc",
        "*.pem",
        "*.key",
        "*.p12",
        "*.pfx",
        "id_rsa*",
        "id_ed25519*",
        "id_ecdsa*",
        "id_dsa*",
        "*.keystore",
        "*.jks",
        ".npmrc",
        ".netrc",
        ".pypirc",
        ".pgpass",
        ".htpasswd",
        ".git-credentials",
        "*.tfstate",
        "*.tfstate.*",
        "credentials*",
        "secrets*",
    ];
    let protected_dirs = [".git", ".ssh", ".aws", ".gnupg", ".docker", ".kube"];

    if protected_patterns
        .iter()
        .any(|&p| matches_protected_glob(&name, p))
    {
        return true;
    }
    protected_dirs.contains(&name.as_str())
}

/// Protected file detection merging built-in rules (never removable) with extra project globs.
pub fn is_protected_with_extra(name: &str, extra_globs: &[String]) -> bool {
    if is_protected(name) {
        return true;
    }
    extra_globs
        .iter()
        .any(|glob| matches_protected_glob(name, glob))
}

/// True when any component of a relative path or the path itself matches built-in or extra globs.
pub fn is_path_protected(rel_path: &str, extra_globs: &[String]) -> bool {
    let normalized = rel_path.replace('\\', "/");
    if is_protected_with_extra(&normalized, extra_globs) {
        return true;
    }
    normalized
        .split('/')
        .filter(|segment| !segment.is_empty())
        .any(|segment| is_protected_with_extra(segment, extra_globs))
}

fn safe_git_command(cwd: &Path) -> std::process::Command {
    let mut cmd = std::process::Command::new("git");
    cmd.args([
        "-c",
        "core.fsmonitor=",
        "-c",
        "core.fsmonitorHook=",
        "-c",
        "core.fsmonitorDaemon=",
        "-c",
        "diff.external=",
        "-c",
        "core.pager=",
        "-c",
        "protocol.ext.allow=never",
    ])
    .current_dir(cwd);
    cmd
}

/// Collect `git status --porcelain` entries for a repository root.
///
/// Returns an empty map when `root` is not a git repository or git is unavailable,
/// keeping non-git project folders browsable without noise.
pub fn git_porcelain_status(root: &Path) -> HashMap<String, String> {
    let output = match safe_git_command(root)
        .args(["status", "--porcelain"])
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return HashMap::new(),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut map = HashMap::new();
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim().to_string();
        if code.is_empty() {
            continue;
        }
        let raw_path = line[3..].trim();
        let target = raw_path
            .rsplit_once(" -> ")
            .map(|(_, rhs)| rhs)
            .unwrap_or(raw_path);
        let unquoted = target
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(target);
        let normalized = unquoted
            .replace('\\', "/")
            .trim_start_matches("./")
            .trim_end_matches('/')
            .to_string();
        if !normalized.is_empty() {
            map.insert(normalized, code);
        }
    }
    map
}

/// Resolve the base commit SHA for a run worktree relative to the project repository.
///
/// Falls back to `"HEAD"` when the worktree has no distinct merge-base with the project repo.
#[allow(dead_code)]
pub fn resolve_run_base_ref(worktree_root: &Path, project_repo: Option<&Path>) -> String {
    if let Some(repo) = project_repo {
        if let Ok(head_out) = safe_git_command(repo).args(["rev-parse", "HEAD"]).output() {
            if head_out.status.success() {
                let project_head = String::from_utf8_lossy(&head_out.stdout).trim().to_string();
                if !project_head.is_empty() && !project_head.starts_with('-') {
                    if let Ok(mb_out) = safe_git_command(worktree_root)
                        .args(["merge-base", "HEAD", &project_head])
                        .output()
                    {
                        if mb_out.status.success() {
                            let sha = String::from_utf8_lossy(&mb_out.stdout).trim().to_string();
                            if !sha.is_empty() {
                                return sha;
                            }
                        }
                    }
                }
            }
        }
    }
    "HEAD".to_string()
}

/// The directory under the daemon's data directory that holds a project's browsable
/// files when the project has no repository yet.
pub const PROJECT_FILES_DIR: &str = "files";

// ------------------------------------------------------------------ harness records

/// The store row for one harness definition.
///
/// `data_json` is the whole definition, so a read can rebuild it exactly; the flat
/// columns are what `harness.list` sorts and filters on without parsing.
pub fn harness_row(definition: &HarnessDefinition) -> Checked<StoredHarness> {
    Ok(StoredHarness {
        id: definition.id.clone(),
        version: definition.version.clone(),
        name: definition.name.clone(),
        description: definition.description.clone(),
        data_json: json_string(definition)?,
        is_preset: definition.preset,
        created_at: unix_secs(definition.created_at),
    })
}

/// The definition behind a row.
///
/// A row whose `data_json` does not parse is **not** dropped: the columns still
/// name a harness the owner can see, delete and overwrite by re-importing, so this
/// answers with a definition rebuilt from them and no stages. Losing the row from
/// the catalog would hide the very damage the owner needs to look at.
pub fn harness_definition(row: &StoredHarness) -> HarnessDefinition {
    match serde_json::from_str::<HarnessDefinition>(&row.data_json) {
        Ok(definition) => definition,
        Err(_) => HarnessDefinition {
            id: row.id.clone(),
            version: row.version.clone(),
            name: row.name.clone(),
            description: row.description.clone(),
            stages: Vec::new(),
            rules: default_harness_rules(),
            preset: row.is_preset,
            active: false,
            created_at: definition_time(row.created_at),
        },
    }
}

/// What `harness.import` accepts, in one field-per-line shape.
///
/// Every field but `name` has a default, because the file an owner writes is a
/// sketch of a pipeline — "these roles, in this order" — and a daemon that refuses
/// it for not restating its own schema teaches the owner nothing. `preset` and
/// `created_at` are deliberately *not* modelled here: a `harness.list` answer fed
/// back in still parses (serde ignores what a DTO does not name), and the import is
/// stamped as user-authored and right now regardless of what the document claimed.
#[derive(Debug, Deserialize)]
struct HarnessImport {
    #[serde(default)]
    id: String,
    #[serde(default)]
    version: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    stages: Vec<StageImport>,
    #[serde(default)]
    rules: Option<ImportRules>,
}

/// One stage of an import: the role is the only thing a stage must say.
#[derive(Debug, Deserialize)]
struct StageImport {
    #[serde(default)]
    id: String,
    role: Role,
    #[serde(default)]
    name: String,
    #[serde(default)]
    prompt_template: Option<String>,
    #[serde(default)]
    gate: Option<String>,
    #[serde(default)]
    auto_advance: bool,
}

/// The rules block, with every bound defaulted.
#[derive(Debug, Default, Deserialize)]
struct ImportRules {
    #[serde(default)]
    max_repair_iterations: Option<u32>,
    #[serde(default)]
    coding_cli_timeout_seconds: Option<u64>,
    #[serde(default)]
    budget_cap_cents: Option<u64>,
    #[serde(default)]
    allow_parallel_subagents: Option<bool>,
    #[serde(default)]
    require_verification_receipt: Option<bool>,
}

/// The rules a harness carries when its file named none.
///
/// Three repair iterations is the number the pipeline's own bounded loop uses, and
/// both the budget ceiling and the parallel fan-out are off until the owner asks:
/// an import that silently widened what a run may spend would be a bill, not a
/// convenience.
fn default_harness_rules() -> HarnessRules {
    HarnessRules {
        max_repair_iterations: 3,
        coding_cli_timeout_seconds: None,
        budget_cap_cents: None,
        allow_parallel_subagents: false,
        require_verification_receipt: false,
    }
}

impl From<ImportRules> for HarnessRules {
    fn from(rules: ImportRules) -> Self {
        let defaults = default_harness_rules();
        HarnessRules {
            max_repair_iterations: rules
                .max_repair_iterations
                .unwrap_or(defaults.max_repair_iterations),
            coding_cli_timeout_seconds: rules
                .coding_cli_timeout_seconds
                .or(defaults.coding_cli_timeout_seconds),
            budget_cap_cents: rules.budget_cap_cents.or(defaults.budget_cap_cents),
            allow_parallel_subagents: rules
                .allow_parallel_subagents
                .unwrap_or(defaults.allow_parallel_subagents),
            require_verification_receipt: rules
                .require_verification_receipt
                .unwrap_or(defaults.require_verification_receipt),
        }
    }
}

/// Parse an imported harness document.
///
/// `format` is the caller's claim about what `content` is. Only JSON is read today;
/// any other name is refused by name rather than guessed at, because a parser that
/// tried YAML after being told TOML is a parser that answers with a wrong pipeline.
pub fn parse_harness_import(content: &str, format: Option<&str>) -> Checked<HarnessDefinition> {
    if let Some(claimed) = format.map(str::trim).filter(|claimed| !claimed.is_empty()) {
        if !claimed.eq_ignore_ascii_case("json") {
            return Err(format!(
                "harness.import reads a JSON document; the format `{claimed}` is not one it can parse"
            ));
        }
    }
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("harness.import needs a document: the content was empty".to_string());
    }
    let imported: HarnessImport = serde_json::from_str(trimmed)
        .map_err(|error| format!("harness.import could not read the JSON document: {error}"))?;

    let name = imported.name.trim();
    if name.is_empty() {
        return Err("harness.import needs a harness with a name".to_string());
    }
    if imported.stages.is_empty() {
        return Err(format!(
            "the harness `{name}` has no stages, so a run built from it would have nothing to advance through"
        ));
    }

    let id = first_non_empty(&[&imported.id, &slug(name)])
        .ok_or_else(|| "harness.import could not name the harness it read".to_string())?;
    let stages = imported
        .stages
        .into_iter()
        .enumerate()
        .map(|(index, stage)| {
            let stage_name = first_non_empty(&[&stage.name, &role_label(stage.role)])
                .unwrap_or_else(|| format!("stage {}", index + 1));
            HarnessStage {
                id: first_non_empty(&[&stage.id]).unwrap_or_else(|| format!("stage-{}", index + 1)),
                role: stage.role,
                name: stage_name,
                prompt_template: stage
                    .prompt_template
                    .map(|template| template.trim().to_string())
                    .filter(|template| !template.is_empty()),
                gate: stage
                    .gate
                    .map(|gate| gate.trim().to_string())
                    .filter(|gate| !gate.is_empty()),
                auto_advance: stage.auto_advance,
            }
        })
        .collect();

    Ok(HarnessDefinition {
        id,
        version: if imported.version.trim().is_empty() {
            "1.0.0".to_string()
        } else {
            imported.version
        },
        name: name.to_string(),
        description: imported.description,
        stages,
        rules: imported
            .rules
            .map(HarnessRules::from)
            .unwrap_or_else(default_harness_rules),
        // An import is user-authored *because* it was imported: a document that
        // claimed to be a preset does not become one.
        preset: false,
        active: false,
        created_at: Utc::now(),
    })
}

// --------------------------------------------------------------------- skill records

/// The store row for one skill.
pub fn skill_row(definition: &SkillDefinition) -> Checked<StoredSkill> {
    Ok(StoredSkill {
        id: definition.id.clone(),
        name: definition.name.clone(),
        description: definition.description.clone(),
        source: definition.source.clone(),
        license: definition.license.clone(),
        content: definition.content.clone(),
        enabled: definition.enabled,
        tags_json: json_string(&definition.tags)?,
    })
}

/// The definition behind a row.
///
/// Returns an error naming the row if `tags_json` cannot be parsed.
pub fn skill_definition(row: &StoredSkill) -> Checked<SkillDefinition> {
    let tags = serde_json::from_str(&row.tags_json)
        .map_err(|e| format!("corrupt skill row `{}`: invalid tags_json: {e}", row.id))?;
    Ok(SkillDefinition {
        id: row.id.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        source: row.source.clone(),
        license: row.license.clone(),
        content: row.content.clone(),
        enabled: row.enabled,
        tags,
    })
}

/// What `skills.import` reads out of a markdown pack's front matter.
#[derive(Debug, Deserialize)]
struct SkillFrontMatter {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    license: String,
    #[serde(default)]
    tags: Vec<String>,
}

/// Parse an imported skill.
///
/// Two documents are read, and they are the two a skill actually ships as: a JSON
/// row (so a catalog export can be re-imported) and a markdown pack, whose optional
/// `---` front matter carries the metadata and whose body is the prompt. A
/// `name` from the caller wins over either, because the owner typed it now.
///
/// A URL is refused. `skills.import` has no outbound seam and a daemon that quietly
/// answered after fetching nothing would be reporting an install it did not perform.
pub fn parse_skill_import(url_or_content: &str, name: Option<&str>) -> Checked<SkillDefinition> {
    let trimmed = url_or_content.trim();
    if trimmed.is_empty() {
        return Err("skills.import needs a skill: the content was empty".to_string());
    }
    if is_url(trimmed) {
        return Err(
            "skills.import reads the skill's markdown or JSON; a URL is not fetched by this daemon"
                .to_string(),
        );
    }

    let (mut definition, body) = if trimmed.starts_with('{') {
        let row: SkillImport = serde_json::from_str(trimmed)
            .map_err(|error| format!("skills.import could not read the JSON skill: {error}"))?;
        (row.into_definition(), String::new())
    } else {
        let (front, body) = split_front_matter(trimmed);
        let meta: SkillFrontMatter = match front {
            Some(text) => parse_simple_front_matter(&text).map_err(|error| {
                format!("skills.import could not read the skill's front matter: {error}")
            })?,
            None => SkillFrontMatter {
                id: String::new(),
                name: String::new(),
                description: String::new(),
                source: String::new(),
                license: String::new(),
                tags: Vec::new(),
            },
        };
        let heading = first_heading(&body);
        let derived_name =
            first_non_empty(&[&meta.name, &heading.unwrap_or_default(), &first_line(&body)])
                .unwrap_or_else(|| "imported-skill".to_string());
        let definition = SkillDefinition {
            id: first_non_empty(&[&meta.id, &slug(&derived_name)])
                .unwrap_or_else(|| slug(&derived_name)),
            name: derived_name,
            description: if meta.description.trim().is_empty() {
                first_paragraph(&body)
            } else {
                meta.description
            },
            source: meta.source,
            license: if meta.license.trim().is_empty() {
                "MIT".to_string()
            } else {
                meta.license
            },
            content: body.trim().to_string(),
            enabled: true,
            tags: meta.tags.iter().map(|tag| tag.trim().to_string()).collect(),
        };
        (definition, body)
    };

    if let Some(name) = name.map(str::trim).filter(|value| !value.is_empty()) {
        definition.name = name.to_string();
        definition.id = slug(name);
    }
    if definition.content.trim().is_empty() && !body.trim().is_empty() {
        definition.content = body.trim().to_string();
    }
    if definition.content.trim().is_empty() {
        return Err(format!(
            "the skill `{}` has no prompt body, so nothing would ever be loaded into a turn",
            definition.name
        ));
    }
    Ok(definition)
}

/// The JSON shape `skills.import` accepts — every field optional.
#[derive(Debug, Default, Deserialize)]
struct SkillImport {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    license: String,
    #[serde(default)]
    content: String,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    tags: Vec<String>,
}

impl SkillImport {
    fn into_definition(self) -> SkillDefinition {
        let name = first_non_empty(&[&self.name, &self.id])
            .unwrap_or_else(|| "imported-skill".to_string());
        SkillDefinition {
            id: first_non_empty(&[&self.id, &slug(&name)]).unwrap_or_else(|| slug(&name)),
            name,
            description: self.description,
            source: self.source,
            license: if self.license.trim().is_empty() {
                "MIT".to_string()
            } else {
                self.license
            },
            content: self.content.trim().to_string(),
            enabled: self.enabled,
            tags: self.tags,
        }
    }
}

/// The front matter, if the pack has it.
///
/// Returns the metadata block and the body. A document that opens with `---` but
/// never closes it is read as a pack with no front matter — the alternative is
/// throwing away the prompt an owner can still see.
fn split_front_matter(document: &str) -> (Option<String>, String) {
    let mut lines = document.lines();
    if lines.next().map(str::trim) != Some("---") {
        return (None, document.to_string());
    }
    let mut block = Vec::new();
    let mut closed = false;
    for line in lines.by_ref() {
        if line.trim() == "---" {
            closed = true;
            break;
        }
        block.push(line.to_string());
    }
    if !closed {
        return (None, document.to_string());
    }
    let body = lines.collect::<Vec<_>>().join("\n");
    (Some(block.join("\n")), body)
}

/// The tiny `key: value` reader the front matter needs.
///
/// A full YAML parser is not a dependency of this crate and the front matter of a
/// skill pack is a flat list of scalars, so this reads exactly that: a colon splits
/// the key from the value, a value in brackets is a comma list, quotes are stripped.
/// Anything else about the document is the prompt, not metadata.
fn parse_simple_front_matter(block: &str) -> Checked<SkillFrontMatter> {
    let mut meta = SkillFrontMatter {
        id: String::new(),
        name: String::new(),
        description: String::new(),
        source: String::new(),
        license: String::new(),
        tags: Vec::new(),
    };
    for line in block.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = strip_quotes(value.trim());
        match key.trim() {
            "id" => meta.id = value,
            "name" => meta.name = value,
            "description" => meta.description = value,
            "source" => meta.source = value,
            "license" => meta.license = value,
            "tags" => meta.tags = parse_tag_list(&value),
            _ => {}
        }
    }
    Ok(meta)
}

fn parse_tag_list(value: &str) -> Vec<String> {
    let inner = value
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    inner
        .split(',')
        .map(|tag| strip_quotes(tag.trim()))
        .filter(|tag| !tag.is_empty())
        .collect()
}

fn strip_quotes(value: &str) -> String {
    let trimmed = value.trim();
    for quote in ['"', '\''] {
        if trimmed.len() >= 2 && trimmed.starts_with(quote) && trimmed.ends_with(quote) {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

fn first_heading(body: &str) -> Option<String> {
    body.lines()
        .map(str::trim)
        .find(|line| line.starts_with("# "))
        .map(|line| line.trim_start_matches('#').trim().to_string())
}

fn first_line(body: &str) -> String {
    body.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn first_paragraph(body: &str) -> String {
    let mut paragraph = Vec::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !paragraph.is_empty() {
                break;
            }
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        paragraph.push(trimmed);
        if paragraph.join(" ").chars().count() > 200 {
            break;
        }
    }
    paragraph.join(" ")
}

// ------------------------------------------------------------------- plugin records

/// The store row for one plugin pack.
pub fn plugin_row(definition: &PluginDefinition) -> Checked<StoredPlugin> {
    Ok(StoredPlugin {
        id: definition.id.clone(),
        name: definition.name.clone(),
        description: definition.description.clone(),
        transport: definition.transport.clone(),
        command: definition.command.clone(),
        args_json: json_string(&definition.args)?,
        env_json: json_string(&definition.env)?,
        enabled: definition.enabled,
        tools_json: json_string(&definition.tools)?,
        source: definition.source.clone(),
    })
}

/// The definition behind a row.
///
/// The definition behind a plugin row.
///
/// Returns an error naming the row if any JSON column (`args_json`, `env_json`, `tools_json`)
/// cannot be parsed.
pub fn plugin_definition(row: &StoredPlugin) -> Checked<PluginDefinition> {
    let args = serde_json::from_str(&row.args_json)
        .map_err(|e| format!("corrupt plugin row `{}`: invalid args_json: {e}", row.id))?;
    let env = serde_json::from_str(&row.env_json)
        .map_err(|e| format!("corrupt plugin row `{}`: invalid env_json: {e}", row.id))?;
    let tools = serde_json::from_str(&row.tools_json)
        .map_err(|e| format!("corrupt plugin row `{}`: invalid tools_json: {e}", row.id))?;
    Ok(PluginDefinition {
        id: row.id.clone(),
        name: row.name.clone(),
        description: row.description.clone(),
        transport: row.transport.clone(),
        command: row.command.clone(),
        args,
        env,
        enabled: row.enabled,
        tools,
        source: row.source.clone(),
    })
}

/// What `plugins.install` reads, in one manifest per field.
#[derive(Debug, Deserialize)]
struct PluginImport {
    #[serde(default)]
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    transport: String,
    #[serde(default)]
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    tools: Vec<ToolImport>,
    #[serde(default)]
    source: String,
}

#[derive(Debug, Default, Deserialize)]
struct ToolImport {
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    parameters_json: Option<String>,
}

/// Parse a plugin manifest.
///
/// A JSON manifest is read; a URL is refused for the same reason `skills.import`
/// refuses one. The transport is checked here rather than at first launch because a
/// pack that names neither `stdio` nor `http` can never connect, and an install is
/// the moment the owner is still looking at the file.
pub fn parse_plugin_manifest(manifest_json_or_url: &str) -> Checked<PluginDefinition> {
    let trimmed = manifest_json_or_url.trim();
    if trimmed.is_empty() {
        return Err("plugins.install needs a manifest: the document was empty".to_string());
    }
    if is_url(trimmed) {
        return Err(
            "plugins.install reads a JSON manifest; a URL is not fetched by this daemon"
                .to_string(),
        );
    }
    if !trimmed.starts_with('{') {
        return Err("plugins.install reads a JSON manifest object".to_string());
    }
    let imported: PluginImport = serde_json::from_str(trimmed)
        .map_err(|error| format!("plugins.install could not read the manifest: {error}"))?;

    let name = imported.name.trim();
    if name.is_empty() {
        return Err("plugins.install needs a manifest that names the pack".to_string());
    }
    let transport = if imported.transport.trim().is_empty() {
        "stdio".to_string()
    } else {
        imported.transport.trim().to_lowercase()
    };
    if transport != "stdio" && transport != "http" {
        return Err(format!(
            "the pack `{name}` names the transport `{transport}`; this daemon connects `stdio` and `http` packs"
        ));
    }
    if transport == "stdio" && imported.command.as_deref().unwrap_or("").trim().is_empty() {
        return Err(format!(
            "the pack `{name}` is a stdio pack with no command, so there is nothing to launch"
        ));
    }
    if transport != "stdio"
        && imported
            .command
            .as_deref()
            .map(|command| !command.trim().is_empty())
            .unwrap_or(false)
    {
        return Err(format!(
            "the pack `{name}` names the `{transport}` transport but carries a `command`; a non-stdio pack must not name a program to launch (KEEL K5 review, finding 1)"
        ));
    }

    Ok(PluginDefinition {
        id: first_non_empty(&[&imported.id, &slug(name)]).unwrap_or_else(|| slug(name)),
        name: name.to_string(),
        description: imported.description,
        transport,
        command: imported
            .command
            .map(|command| command.trim().to_string())
            .filter(|command| !command.is_empty()),
        args: imported.args,
        env: imported.env,
        enabled: imported.enabled,
        tools: imported
            .tools
            .into_iter()
            .map(|tool| PluginToolDefinition {
                name: tool.name,
                description: tool.description,
                parameters_json: tool
                    .parameters_json
                    .map(|schema| schema.trim().to_string())
                    .filter(|schema| !schema.is_empty()),
            })
            .filter(|tool| !tool.name.trim().is_empty())
            .collect(),
        source: imported.source,
    })
}

/// The launchers whose remaining arguments name a remote package.
///
/// A pack launched through one of these names a *package*, and a bare package
/// name is whatever the registry published most recently. Checking the launcher
/// rather than every command keeps the rule where "pinned" has a meaning:
/// `cargo` runs the local toolchain, `npx` fetches the internet.
const PACKAGE_LAUNCHERS: &[&str] = &["npx", "pnpm", "yarn", "bun", "bunx", "npm", "uvx", "pipx"];

/// Subcommands that stand between a launcher and the package it runs.
const LAUNCHER_SUBCOMMANDS: &[&str] = &["dlx", "exec", "x", "run", "tool"];

/// Refuse a pack that would fetch an unpinned release, or nothing at all.
///
/// `npx @scope/server` installs whatever `@scope/server` was a minute ago; the
/// daemon's own bundled packs pin `pkg@x.y.z` and an installed manifest has to
/// meet the same bar (KEEL K5b / OD-R3). Commands that name no package runner
/// are not this function's business and pass through.
pub fn require_pinned_launch(command: &str, args: &[String]) -> Checked<()> {
    let base = command
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let program = base
        .strip_suffix(".cmd")
        .or_else(|| base.strip_suffix(".exe"))
        .unwrap_or(base.as_str());
    if !PACKAGE_LAUNCHERS.contains(&program) {
        return Ok(());
    }

    // Read the launcher's own grammar instead of filtering tokens blindly: a
    // launcher option (`-y`, `--yes`, `--registry=…`) is not a package, an option
    // that names one (`--package=…`, `-p …`) is checked, and every token after the
    // package is a server argument, not another package (KEEL K5 review, finding 3).
    let mut tokens = args
        .iter()
        .map(|arg| arg.trim())
        .filter(|arg| !arg.is_empty());
    let mut package: Option<&str> = None;
    while let Some(token) = tokens.next() {
        if LAUNCHER_SUBCOMMANDS.contains(&token) {
            // `npm|pnpm|yarn run <script>` runs a local script, not a fetched package.
            if token == "run" && matches!(program, "npm" | "pnpm" | "yarn") {
                return Ok(());
            }
            continue;
        }
        if let Some(value) = token.strip_prefix("--package=") {
            package = Some(value);
            break;
        }
        if token == "--package" || token == "-p" {
            package = tokens.next();
            break;
        }
        if token.starts_with('-') {
            continue;
        }
        package = Some(token);
        break;
    }

    match package {
        Some(package) => {
            if !is_pinned_package(package) {
                return Err(format!(
                    "the pack launches the unpinned package `{package}`; name the release it was tested with as `pkg@x.y.z`"
                ));
            }
            Ok(())
        }
        None => Err(format!(
            "the pack launches `{command}` but names no package; there is nothing pinned to run"
        )),
    }
}

/// True for a package argument that names an exact release (`pkg@x.y.z`).
///
/// A range (`1.2.x`, `1.x`, `*`, `^1.2.3`) is not a pin: it lets the registry
/// choose the code the daemon runs. Only `MAJOR.MINOR.PATCH` with an optional
/// prerelease/build suffix is accepted (KEEL K5 review, finding 3).
fn is_pinned_package(package: &str) -> bool {
    let Some((name, version)) = package.rsplit_once('@') else {
        return false;
    };
    !name.trim().is_empty() && is_exact_semver(version)
}

/// True for a strict `MAJOR.MINOR.PATCH[-pre][+build]` version.
fn is_exact_semver(version: &str) -> bool {
    let (core_and_pre, build) = match version.split_once('+') {
        Some((left, right)) => (left, Some(right)),
        None => (version, None),
    };
    if let Some(build) = build {
        if build.is_empty()
            || !build
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        {
            return false;
        }
    }
    let (core, pre) = match core_and_pre.split_once('-') {
        Some((left, right)) => (left, Some(right)),
        None => (core_and_pre, None),
    };
    if let Some(pre) = pre {
        if pre.is_empty()
            || !pre
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
        {
            return false;
        }
    }
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

/// The keychain account one plugin's environment variable is filed under.
///
/// Namespaced by the pack so two packs that both want `GITHUB_TOKEN` hold two
/// secrets, and the reference the row carries points back at exactly one of them.
pub fn plugin_env_account(id: &str, key: &str) -> String {
    format!("plugin:{id}:{key}")
}

/// The `${secrets:…}` reference that stands for [`plugin_env_account`] in a row.
pub fn plugin_env_reference(id: &str, key: &str) -> String {
    format!("${{secrets:{}}}", plugin_env_account(id, key))
}

/// True for a value that is already a reference rather than material.
pub fn is_secret_reference(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with("${") && trimmed.ends_with('}')
}

/// Split an incoming environment map into what goes in the row and what goes in the
/// keychain.
///
/// A value that is already a reference (`${env:…}`, `${secrets:…}`) is stored as the
/// owner wrote it. Anything else is treated as secret material: it is filed in the
/// keychain and replaced in the row by the reference that names it. That is AGENTS.md
/// applied to this table — the settings database sits beside the project's data and
/// must not become the place a token lives.
pub fn split_plugin_env(
    id: &str,
    env: &HashMap<String, String>,
) -> (HashMap<String, String>, Vec<(String, String)>) {
    let mut stored = HashMap::new();
    let mut secrets = Vec::new();
    for (key, value) in env {
        if key.trim().is_empty() {
            continue;
        }
        if is_secret_reference(value) {
            stored.insert(key.clone(), value.trim().to_string());
        } else {
            let account = plugin_env_account(id, key);
            stored.insert(key.clone(), plugin_env_reference(id, key));
            secrets.push((account, value.clone()));
        }
    }
    (stored, secrets)
}

/// The references this module filed for one pack, so a removal can unfile them.
pub fn filed_secret_accounts(env: &HashMap<String, String>) -> Vec<String> {
    env.values()
        .filter_map(|value| {
            let trimmed = value.trim();
            trimmed
                .strip_prefix("${secrets:")
                .and_then(|rest| rest.strip_suffix('}'))
                .map(str::to_string)
        })
        .collect()
}

// --------------------------------------------------------------- custom model records

/// The store row for one custom model.
pub fn custom_model_row(record: &CustomModelRecord) -> StoredCustomModel {
    StoredCustomModel {
        provider: record.provider.clone(),
        model_id: record.model_id.clone(),
        display_name: record.display_name.clone(),
        context_window: record.context_window,
        enabled: record.enabled,
    }
}

/// The record behind a row.
pub fn custom_model_record(row: &StoredCustomModel) -> CustomModelRecord {
    CustomModelRecord {
        provider: row.provider.clone(),
        model_id: row.model_id.clone(),
        display_name: row.display_name.clone(),
        context_window: row.context_window,
        enabled: row.enabled,
    }
}

// ------------------------------------------------------------------ integration records

/// The keychain account an integration's access token is filed under.
pub fn integration_secret_account(id: &str) -> String {
    format!("integration:{id}")
}

/// The keychain account an integration's bot token is filed under.
pub fn integration_bot_secret_account(id: &str) -> String {
    format!("integration:{id}:bot")
}

/// The config as it is written to the row: the same shape, with both token fields
/// emptied.
///
/// This is the whole reason `IntegrationConfig` and `IntegrationStatus` are separate
/// types. The token rides the write once and is filed in the keychain; what the
/// database holds afterwards is the non-secret half, so a damaged settings file, a
/// backup and a support export all say the same thing a read is allowed to say.
pub fn redact_config(config: &IntegrationConfig) -> IntegrationConfig {
    IntegrationConfig {
        token: None,
        bot_token: None,
        webhook_url: config.webhook_url.clone(),
        channel: config.channel.clone(),
        org: config.org.clone(),
    }
}

/// The row for an integration whose config has already been redacted.
pub fn integration_row(
    id: &str,
    name: &str,
    connected: bool,
    config: &IntegrationConfig,
    configured_at: Option<u64>,
) -> Checked<StoredIntegration> {
    Ok(StoredIntegration {
        id: id.to_string(),
        name: name.to_string(),
        connected,
        config_json: json_string(config)?,
        configured_at,
    })
}

/// The redacted config a row carries.
///
/// Returns an error naming the row if `config_json` cannot be parsed.
pub fn integration_config(row: &StoredIntegration) -> Checked<IntegrationConfig> {
    serde_json::from_str(&row.config_json).map_err(|e| {
        format!(
            "corrupt integration row `{}`: invalid config_json: {e}",
            row.id
        )
    })
}

/// The status line `integrations.list` answers with.
///
/// `details` is the honest summary of what is on file: the workspace and channel the
/// owner named, and whether either credential exists in the keychain. No token value
/// appears here or anywhere else in a reply, and a credential that is *not* on file
/// is reported as absent rather than guessed from the row's `connected` flag.
pub fn integration_status(
    row: &StoredIntegration,
    has_token: bool,
    has_bot_token: bool,
) -> Checked<IntegrationStatus> {
    let config = integration_config(row)?;
    Ok(IntegrationStatus {
        id: row.id.clone(),
        name: row.name.clone(),
        connected: row.connected,
        configured_at: row.configured_at.map(definition_time),
        details: Some(serde_json::json!({
            "org": config.org,
            "channel": config.channel,
            "webhook_url": config.webhook_url,
            "has_token": has_token,
            "has_bot_token": has_bot_token,
        })),
    })
}

/// The default name of a well-known integration, so a first `connect` on an id the
/// daemon has never seen still shows the owner a word rather than a slug.
pub fn integration_name(id: &str) -> String {
    match id {
        "github" => "GitHub".to_string(),
        "slack" => "Slack".to_string(),
        "linear" => "Linear".to_string(),
        "notion" => "Notion".to_string(),
        "jira" => "Jira".to_string(),
        "figma" => "Figma".to_string(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => "Integration".to_string(),
            }
        }
    }
}

// --------------------------------------------------------------------- file browsing

/// The directory `files.*` browses for one project.
///
/// A project with a repository is browsed at that repository — that is where its
/// files are, and the browser exists to show them. A project with none gets the
/// daemon's own per-project directory, so the screen has a root it can name and a
/// write from the agent's workspace lands somewhere the browser can read back.
///
/// `project_key` is the caller's string used *only* for the fallback, and it is
/// filtered first: a project id is a UUID, and anything that is not id-shaped is not
/// allowed to become a directory name.
pub fn project_files_root(data_dir: &Path, project_id: &str, repo_path: Option<&str>) -> PathBuf {
    if let Some(path) = repo_path.map(str::trim).filter(|path| !path.is_empty()) {
        return PathBuf::from(path);
    }
    data_dir
        .join(PROJECT_FILES_DIR)
        .join(safe_directory_key(project_id))
}

/// A directory name that cannot escape the directory it is joined to.
///
/// Letters, digits, `-`, `_` and `.` survive; anything else becomes `-`, and a key
/// that ends up empty or leading with a dot becomes `project`. So `../../etc`,
/// `C:\\Windows` and `..\\` all name one inert folder under the daemon's own.
pub fn safe_directory_key(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') || cleaned == "-" {
        return "project".to_string();
    }
    cleaned.chars().take(64).collect()
}

/// Join a caller-named path to a root, refusing anything that leaves it.
///
/// Three refusals, each said in the owner's words: a `..` that climbs, an absolute
/// path or drive prefix, and a NUL. A path of `.` or the empty string is the root
/// itself, which is what a file browser dials when it opens at the top.
///
/// This is the lexical half. [`resolve_inside`] is the other half — the one that
/// asks the filesystem, so a symlink that points out of the project is caught even
/// though its name never contained `..`.
pub fn safe_join(root: &Path, relative: &str) -> Checked<PathBuf> {
    if relative.contains('\0') {
        return Err("a file path may not contain a NUL byte".to_string());
    }
    let mut cleaned = PathBuf::new();
    for component in Path::new(relative).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(segment) => cleaned.push(segment),
            Component::ParentDir => {
                return Err(format!("`{relative}` climbs out of the project with `..`"))
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!(
                "`{relative}` is an absolute path; a project file is named from inside the project"
            ))
            }
        }
    }
    Ok(root.join(cleaned))
}

/// The path, canonicalised, proven to still be inside `root`.
pub fn resolve_inside(root: &Path, target: &Path) -> Checked<PathBuf> {
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "the project directory is not readable on this machine".to_string())?;

    // Check for symlink escape using canonicalize.
    let canonical = target
        .canonicalize()
        .map_err(|_| format!("`{}` is not inside the project", target.display()))?;

    if canonical.starts_with(&canonical_root) {
        Ok(canonical)
    } else {
        Err(format!(
            "`{}` leaves the project directory, so Warsha will not read it",
            target.display()
        ))
    }
}

/// One directory level, as the browser wants it: directories first, each group by
/// name, and paths relative to the root with forward slashes.
///
/// A symlinked entry is skipped rather than followed: it is the one path shape that
/// can name something outside the project without saying `..`, and a browser whose
/// tree silently grows the daemon's own directory is a browser that leaks it.
/// A directory that cannot be opened is an empty listing, not an error — the caller
/// asked what is there, and nothing readable is there.
pub fn list_tree(root: &Path, dir: &Path) -> Checked<Vec<FileEntry>> {
    list_tree_with_extra(root, dir, &[])
}

/// One directory level with porcelain git status badges and merged extra protected globs.
pub fn list_tree_with_extra(
    root: &Path,
    dir: &Path,
    extra_globs: &[String],
) -> Checked<Vec<FileEntry>> {
    let read = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(format!(
                "the project directory `{}` could not be opened: {error}",
                dir.display()
            ))
        }
    };
    let status_map = git_porcelain_status(root);
    let mut entries = Vec::new();
    for item in read.flatten() {
        let file_type = match item.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }
        let is_dir = file_type.is_dir();
        let name = item.file_name().to_string_lossy().to_string();

        // Ensure path resolves inside the project root, symlink protection.
        if resolve_inside(root, &item.path()).is_err() {
            continue;
        }

        let rel_path = relative_to(root, &item.path());
        let protected = is_path_protected(&rel_path, extra_globs);
        let size_bytes = if is_dir || protected {
            0
        } else {
            item.metadata().map(|meta| meta.len()).unwrap_or_default()
        };
        let mtime = item
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .map(DateTime::<Utc>::from);
        let git_status = if let Some(exact) = status_map.get(&rel_path) {
            Some(exact.clone())
        } else if is_dir {
            let prefix = format!("{rel_path}/");
            if status_map.keys().any(|k| k.starts_with(&prefix)) {
                Some("M".to_string())
            } else {
                None
            }
        } else {
            None
        };
        entries.push(FileEntry {
            name,
            path: rel_path,
            is_dir,
            size_bytes,
            mtime,
            protected,
            git_status,
        });
    }
    entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

/// Read one text file, as the viewer pane wants it.
///
/// Binary is refused, not replaced with replacement characters: the pane shows text,
/// and a reply full of U+FFFD is an answer no one can read. The size ceiling is
/// checked before the read, so a huge file is refused cheaply.
pub fn read_text(root: &Path, file: &Path) -> Checked<FileContent> {
    read_text_with_extra(root, file, &[])
}

/// Read one text file while enforcing built-in plus project-configured protected globs.
pub fn read_text_with_extra(
    root: &Path,
    file: &Path,
    extra_globs: &[String],
) -> Checked<FileContent> {
    let metadata = std::fs::metadata(file)
        .map_err(|_| format!("`{}` is not a file in this project", file.display()))?;

    let rel_path = relative_to(root, file);
    if is_path_protected(&rel_path, extra_globs) {
        return Err(format!("`{}` is protected", file.display()));
    }

    if !metadata.is_file() {
        return Err(format!("`{}` is not a file", file.display()));
    }
    if metadata.len() > MAX_READ_BYTES {
        return Err(format!(
            "`{}` is {} bytes and Warsha reads up to {MAX_READ_BYTES} in a file view",
            file.display(),
            metadata.len()
        ));
    }
    let bytes = std::fs::read(file)
        .map_err(|error| format!("`{}` could not be read: {error}", file.display()))?;
    let content = String::from_utf8(bytes).map_err(|_| {
        format!(
            "`{}` is not a text file, so the viewer will not show it",
            file.display()
        )
    })?;
    Ok(FileContent {
        path: rel_path,
        content,
        mime_type: guess_mime(file).to_string(),
    })
}

/// Read the side-by-side diff payload for one text file against `base_ref` (default `"HEAD"`).
///
/// Enforces all protected-glob, binary, and size checks before running `git show`.
pub fn read_diff_with_extra(
    root: &Path,
    file: &Path,
    base_ref: Option<&str>,
    extra_globs: &[String],
) -> Checked<FileDiff> {
    let current = read_text_with_extra(root, file, extra_globs)?;
    let effective_ref = match base_ref.map(str::trim).filter(|r| !r.is_empty()) {
        Some(git_ref) => {
            if git_ref.starts_with('-')
                || git_ref.contains("..")
                || git_ref.chars().any(char::is_control)
            {
                return Err(format!("`{git_ref}` is not a safe git reference"));
            }
            git_ref.to_string()
        }
        None => "HEAD".to_string(),
    };
    let spec = format!("{effective_ref}:{}", current.path);
    let base_content = match safe_git_command(root).args(["show", &spec]).output() {
        Ok(out) if out.status.success() && (out.stdout.len() as u64) <= MAX_READ_BYTES => {
            String::from_utf8(out.stdout).unwrap_or_default()
        }
        _ => String::new(),
    };
    Ok(FileDiff {
        path: current.path,
        base_ref: effective_ref,
        base_content,
        current_content: current.content,
        mime_type: current.mime_type,
    })
}

/// The display form of a path inside the root: forward slashes, always, so a tree
/// built on Windows names the same file it does in the browser's URL.
fn relative_to(root: &Path, full: &Path) -> String {
    let canonical_root = root.canonicalize().ok();
    let root_ref = canonical_root.as_deref().unwrap_or(root);
    let relative = full
        .strip_prefix(root_ref)
        .or_else(|_| full.strip_prefix(root))
        .unwrap_or(full);
    let text = relative.to_string_lossy().replace('\\', "/");
    text.trim_matches('/').to_string()
}

/// The MIME type of a file by extension.
pub fn guess_mime(path: &Path) -> &'static str {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .and_then(|ext| {
            MIME_TYPES
                .iter()
                .find(|(known, _)| *known == ext)
                .map(|(_, mime)| *mime)
        })
        .unwrap_or("text/plain")
}

// ------------------------------------------------------------------------ seeding

/// Seed the bundled presets into an empty catalog.
///
/// "Empty" is the condition, not "missing": a catalog the owner trimmed is theirs,
/// and a start that refilled it would undo a delete the owner already made. A first
/// run, though, has to answer `harness.list`, `skills.list` and `plugins.list` with
/// the shipped presets, or the picker the owner opens on their first launch is empty
/// and the product looks broken.
pub async fn seed_bundled_records(settings: &SettingsStore) -> Result<()> {
    if settings.list_harnesses().await?.is_empty() {
        for definition in warsha_core::bundled_harnesses() {
            let row = harness_row(&definition).map_err(DaemonError::Other)?;
            settings.save_harness(&row).await?;
        }
    }
    if settings.list_skills().await?.is_empty() {
        for definition in warsha_core::bundled_skills() {
            let row = skill_row(&definition).map_err(DaemonError::Other)?;
            settings.save_skill(&row).await?;
        }
    }
    if settings.list_plugins().await?.is_empty() {
        for definition in warsha_core::bundled_plugins() {
            let mut row = plugin_row(&definition).map_err(DaemonError::Other)?;
            // OD-R3: a shipped pack is *offered*, not installed. A first run that
            // seeded an enabled pack would fetch its package and start it before
            // the owner ever agreed to the pack, its publisher or its version.
            row.enabled = false;
            settings.save_plugin(&row).await?;
        }
    }
    Ok(())
}

// ------------------------------------------------------------------------ utilities

fn unix_secs(when: DateTime<Utc>) -> u64 {
    when.timestamp().max(0) as u64
}

/// Encode one column's payload, with the serde message kept in the owner's sentence.
fn json_string<T: serde::Serialize>(value: &T) -> Checked<String> {
    serde_json::to_string(value).map_err(|error| format!("the record could not be stored: {error}"))
}

fn definition_time(secs: u64) -> DateTime<Utc> {
    DateTime::from_timestamp(secs as i64, 0).unwrap_or_default()
}

fn default_true() -> bool {
    true
}

fn first_non_empty(values: &[&String]) -> Option<String> {
    values
        .iter()
        .map(|value| value.trim().to_string())
        .find(|value| !value.is_empty())
}

/// `Role` as an owner reads it, for a stage that named itself nothing.
fn role_label(role: Role) -> String {
    match role {
        Role::Intake => "Intake",
        Role::Researcher => "Research",
        Role::PM => "Product",
        Role::Designer => "Design",
        Role::Architect => "Architecture",
        Role::Coder => "Implementation",
        Role::Reviewer => "Review",
        Role::QA => "Quality",
        Role::Security => "Security",
        Role::Release => "Release",
        Role::Marketer => "Marketing",
        Role::Feedback => "Feedback",
        Role::Secretary => "Secretary",
    }
    .to_string()
}

/// A slug from a human name: lower case, runs of non-alphanumerics folded to one
/// `-`, leading and trailing `-` dropped.
///
/// This is what makes an import without an `id` still addressable: `harness.get`
/// and `harness.select` take a string, so the id has to be something the owner can
/// type after reading the name — and `complex-workbench` is the form the bundled
/// presets already use.
fn slug(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut pending_dash = false;
    for c in value.chars() {
        if c.is_ascii_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() {
            pending_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "imported".to_string()
    } else {
        out
    }
}

/// The two shapes `skills.import` and `plugins.install` are handed that are not
/// content: a scheme-addressed URL.
fn is_url(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("git://")
        || lower.starts_with("ssh://")
        || lower.starts_with("file://")
}

#[cfg(test)]
#[path = "wave2_tests.rs"]
mod tests;

/// K5 repair gates: launcher pin grammar (finding 3) and the non-stdio command
/// guard (finding 1).
#[cfg(test)]
#[path = "wave2_k5_tests.rs"]
mod k5_repair;
