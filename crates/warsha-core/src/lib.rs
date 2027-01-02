//! Warsha Core — Domain types for projects, runs, stages, gates, artifacts, events
//!
//! Wave 2 adds the Harness, Skill, Plugin/MCP and settings-extension domains;
//! they live in focused modules and are re-exported here.

pub mod config;
pub mod harness;
pub mod plugin;
pub mod redaction;
pub mod rules;
pub mod session;
pub mod skill;
pub mod subtask;

pub use rules::{InMemoryRuleStore, RuleAction, RuleStore, ToolRules};

pub use config::{
    CustomBackendDefinition, CustomModelRecord, FileContent, FileDiff, FileEntry,
    IntegrationConfig, IntegrationStatus, IntegrationTestResult,
};
pub use harness::{bundled_harnesses, HarnessDefinition, HarnessRules, HarnessStage};
pub use plugin::{bundled_plugins, PluginDefinition, PluginToolDefinition};
pub use redaction::{mask_query_secrets, mask_secrets, REDACTED};
pub use session::{Session, SessionId, SessionStatus};
pub use skill::{bundled_skills, SkillDefinition};
pub use subtask::{parse_subtask_status, RunSubtask, RunSubtaskStatus};

/// Prefix used for branches created to isolate individual Warsha runs.
pub const RUN_BRANCH_PREFIX: &str = "warsha/run-";

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use ulid::Ulid;
use uuid::Uuid;

/// Unique identifier for a project
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ProjectId(pub Uuid);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProviderQuota {
    Reported { used: u64, limit: u64 },
    Estimated { usage_percentage: u8 },
    Unknown,
}

impl ProjectId {
    pub fn new() -> Self {
        Self(Uuid::new_v4())
    }
}

impl Default for ProjectId {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Display for ProjectId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// Unique identifier for a run
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RunId(pub Ulid);

impl RunId {
    pub fn new() -> Self {
        Self(Ulid::new())
    }
}

impl Default for RunId {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Display for RunId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// Pipeline stages as defined in the specification
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Idea,
    GateA,
    Research,
    PrdSpec,
    GateB,
    Design,
    PlanTasks,
    Code,
    ReviewQaSecurity,
    GateC,
    Release,
    GateD,
    LaunchDrafts,
    Feedback,
}

impl Stage {
    pub fn all() -> &'static [Stage] {
        &[
            Stage::Idea,
            Stage::GateA,
            Stage::Research,
            Stage::PrdSpec,
            Stage::GateB,
            Stage::Design,
            Stage::PlanTasks,
            Stage::Code,
            Stage::ReviewQaSecurity,
            Stage::GateC,
            Stage::Release,
            Stage::GateD,
            Stage::LaunchDrafts,
            Stage::Feedback,
        ]
    }

    pub fn next(&self) -> Option<Stage> {
        let stages = Stage::all();
        let idx = stages.iter().position(|s| s == self)?;
        stages.get(idx + 1).copied()
    }

    pub fn is_gate(&self) -> bool {
        matches!(
            self,
            Stage::GateA | Stage::GateB | Stage::GateC | Stage::GateD
        )
    }
}

/// Gate state machine: pending → approved | rejected(reason) | changes_requested(notes)
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", content = "detail", rename_all = "snake_case")]
pub enum GateState {
    #[default]
    Pending,
    Approved {
        by: DeviceId,
        at: DateTime<Utc>,
    },
    Rejected {
        reason: String,
        by: DeviceId,
        at: DateTime<Utc>,
    },
    ChangesRequested {
        notes: String,
        by: DeviceId,
        at: DateTime<Utc>,
    },
}

/// Device identifier for remote pairing
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct DeviceId(pub Uuid);

impl DeviceId {
    pub fn new() -> Self {
        Self(Uuid::new_v4())
    }
}

impl Default for DeviceId {
    fn default() -> Self {
        Self::new()
    }
}

impl std::fmt::Display for DeviceId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// Agent roles in the pipeline
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Intake,
    Researcher,
    #[serde(alias = "pm")]
    PM,
    Designer,
    Architect,
    Coder,
    Reviewer,
    #[serde(alias = "qa")]
    QA,
    Security,
    Release,
    Marketer,
    Feedback,
    Secretary,
}

impl Role {
    pub fn all() -> &'static [Role] {
        &[
            Role::Intake,
            Role::Researcher,
            Role::PM,
            Role::Designer,
            Role::Architect,
            Role::Coder,
            Role::Reviewer,
            Role::QA,
            Role::Security,
            Role::Release,
            Role::Marketer,
            Role::Feedback,
            Role::Secretary,
        ]
    }
}

/// Project permission axes
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum Confinement {
    #[serde(alias = "read-only", alias = "ReadOnly")]
    ReadOnly,
    #[serde(alias = "workspace-write", alias = "WorkspaceWrite")]
    #[default]
    WorkspaceWrite,
    #[serde(alias = "full-access", alias = "FullAccess")]
    FullAccess,
}

impl std::fmt::Display for Confinement {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ReadOnly => write!(f, "read-only"),
            Self::WorkspaceWrite => write!(f, "workspace-write"),
            Self::FullAccess => write!(f, "full-access"),
        }
    }
}

impl std::str::FromStr for Confinement {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_lowercase().replace('_', "-").as_str() {
            "read-only" | "readonly" => Ok(Self::ReadOnly),
            "workspace-write" | "workspacewrite" => Ok(Self::WorkspaceWrite),
            "full-access" | "fullaccess" => Ok(Self::FullAccess),
            other => Err(format!("unknown confinement: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    #[serde(alias = "ask-always", alias = "AskAlways")]
    AskAlways,
    #[serde(alias = "ask-for-risky", alias = "AskForRisky")]
    #[default]
    AskForRisky,
    #[serde(
        alias = "never-ask",
        alias = "NeverAsk",
        alias = "auto_inside_project",
        alias = "auto-inside-project",
        alias = "AutoInsideProject"
    )]
    NeverAsk,
}

impl std::fmt::Display for ApprovalMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::AskAlways => write!(f, "ask-always"),
            Self::AskForRisky => write!(f, "ask-for-risky"),
            Self::NeverAsk => write!(f, "never-ask"),
        }
    }
}

impl std::str::FromStr for ApprovalMode {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_lowercase().replace('_', "-").as_str() {
            "ask-always" | "askalways" => Ok(Self::AskAlways),
            "ask-for-risky" | "askforrisky" => Ok(Self::AskForRisky),
            "never-ask" | "neverask" | "auto-inside-project" | "autoinsideproject" => {
                Ok(Self::NeverAsk)
            }
            other => Err(format!("unknown approval mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ProjectPermissions {
    pub confinement: Confinement,
    #[serde(alias = "approval")]
    pub approval_mode: ApprovalMode,
    #[serde(default)]
    pub is_override: bool,
}

impl Default for ProjectPermissions {
    fn default() -> Self {
        Self {
            confinement: Confinement::WorkspaceWrite,
            approval_mode: ApprovalMode::AskForRisky,
            is_override: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: ProjectId,
    pub name: String,
    pub description: String,
    pub language: String, // "ar" or "en"
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub repo_path: Option<String>,
    pub repo_url: Option<String>,
    #[serde(default)]
    pub confinement: Option<Confinement>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    #[serde(default)]
    pub permissions: ProjectPermissions,
}

impl Default for Project {
    fn default() -> Self {
        Self {
            id: ProjectId::new(),
            name: "default".to_owned(),
            description: "default".to_owned(),
            language: "en".to_owned(),
            created_at: Utc::now(),
            updated_at: Utc::now(),
            repo_path: None,
            repo_url: None,
            confinement: None,
            approval_mode: None,
            permissions: Default::default(),
        }
    }
}

impl Project {
    /// Compute the effective permissions using the given global default when fields are unset.
    pub fn effective_permissions(&self, default: ProjectPermissions) -> ProjectPermissions {
        let is_override = self.confinement.is_some() || self.approval_mode.is_some();
        ProjectPermissions {
            confinement: self.confinement.unwrap_or(default.confinement),
            approval_mode: self.approval_mode.unwrap_or(default.approval_mode),
            is_override,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RunMode {
    #[default]
    Agent,
    Plan,
    SpecFile,
    Ask,
}

impl std::fmt::Display for RunMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Agent => write!(f, "agent"),
            Self::Plan => write!(f, "plan"),
            Self::SpecFile => write!(f, "spec-file"),
            Self::Ask => write!(f, "ask"),
        }
    }
}

impl std::str::FromStr for RunMode {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_lowercase().as_str() {
            "agent" => Ok(Self::Agent),
            "plan" => Ok(Self::Plan),
            "spec-file" | "specfile" => Ok(Self::SpecFile),
            "ask" => Ok(Self::Ask),
            other => Err(format!("unknown run mode: {other}")),
        }
    }
}

/// Run represents a single execution of the pipeline for a project
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Run {
    pub id: RunId,
    pub project_id: ProjectId,
    pub current_stage: Stage,
    pub gate_states: HashMap<Stage, GateState>,
    pub artifacts: HashMap<String, Artifact>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub status: RunStatus,
    pub budget_cents: Option<u64>,
    pub spent_cents: u64,
    pub worktree_path: Option<String>,
    pub worktree_branch: Option<String>,
    /// B2: the confinement this run is confined by (resolved at start from the
    /// project's effective permissions). The read-only backstop keys on it.
    pub confinement: Option<Confinement>,
    pub run_mode: RunMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

/// Artifact generated during a run (stored as markdown in factory/)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artifact {
    pub name: String,
    pub content: String,
    pub stage: Stage,
    pub role: Option<Role>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub version: u32,
}

/// Event — append-only log of everything that happens in a run
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Event {
    pub id: Ulid,
    pub run_id: RunId,
    pub stage: Stage,
    pub role: Option<Role>,
    pub kind: EventKind,
    pub payload: serde_json::Value,
    pub cost_cents: Option<u64>,
    pub tokens: Option<TokenUsage>,
    pub created_at: DateTime<Utc>,
    pub device_id: Option<DeviceId>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    StageStarted,
    StageCompleted,
    GateDecision,
    AgentStep,
    ToolCall,
    ArtifactCreated,
    ArtifactUpdated,
    CostRecorded,
    Error,
    Fallback,
    BudgetWarning,
    BudgetExceeded,
    /// The run's end, appended once on the transition into `Completed`, `Failed` or
    /// `Cancelled` (R-EXT-2). The payload carries `{"status": "completed"|"failed"|
    /// "cancelled"}` and nothing else, so a client that watches the stream learns the
    /// run ended without re-polling `runs.list` (G1).
    ///
    /// The discriminant of a stored row only ever moves forward with
    /// a new variant, and the store keeps this kind as its serde name (`run_finished`).
    RunFinished,
    /// NEW variants for N1 (added at the end):
    SessionStarted,
    SessionStatusChanged,
    ToolStarted,
    ToolFinished,
    FileTouched,
    SessionEnded,
}

/// Lifecycle state of a tracked GitHub pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PullRequestState {
    #[default]
    Open,
    Merged,
    Closed,
}

impl PullRequestState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Merged => "merged",
            Self::Closed => "closed",
        }
    }
}

impl std::str::FromStr for PullRequestState {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "open" => Ok(Self::Open),
            "merged" => Ok(Self::Merged),
            "closed" => Ok(Self::Closed),
            other => Err(format!("unknown pull request state: {other}")),
        }
    }
}

/// Owner approval gate state guarding any pull request merge inside Warsha.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeGateStatus {
    #[default]
    Pending,
    Approved,
    Rejected,
}

impl MergeGateStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Approved => "approved",
            Self::Rejected => "rejected",
        }
    }
}

impl std::str::FromStr for MergeGateStatus {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "pending" => Ok(Self::Pending),
            "approved" => Ok(Self::Approved),
            "rejected" => Ok(Self::Rejected),
            other => Err(format!("unknown merge gate status: {other}")),
        }
    }
}

/// Merge strategy selected by the owner when approving/merging a pull request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PullRequestMergeMethod {
    Merge,
    #[default]
    Squash,
    Rebase,
}

impl PullRequestMergeMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Squash => "squash",
            Self::Rebase => "rebase",
        }
    }
}

impl std::str::FromStr for PullRequestMergeMethod {
    type Err = String;
    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "merge" => Ok(Self::Merge),
            "squash" => Ok(Self::Squash),
            "rebase" => Ok(Self::Rebase),
            other => Err(format!("unknown merge method: {other}")),
        }
    }
}

/// Persisted pull request record linked to a project and pipeline run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequestRecord {
    pub id: String,
    pub project_id: ProjectId,
    pub run_id: RunId,
    pub owner: String,
    pub repo: String,
    pub pr_number: u64,
    pub title: String,
    pub body: String,
    pub head_branch: String,
    pub base_branch: String,
    pub html_url: String,
    pub draft: bool,
    pub state: PullRequestState,
    pub merge_gate_status: MergeGateStatus,
    pub merge_method: PullRequestMergeMethod,
    pub approved_by: Option<String>,
    pub approved_at: Option<DateTime<Utc>>,
    pub rejected_reason: Option<String>,
    pub merged_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// One CI check run reported for a pull request head commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequestCheckItem {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub html_url: Option<String>,
}

/// Live GitHub status & check runs for a tracked pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullRequestChecksSummary {
    pub id: String,
    pub pr_number: u64,
    pub state: String,
    pub draft: bool,
    pub html_url: String,
    pub checks: Vec<PullRequestCheckItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input: u64,
    pub output: u64,
    pub total: u64,
    pub cost_cents: Option<u64>,
}

/// Provider configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderConfig {
    pub id: String,
    pub name: String,
    pub kind: ProviderKind,
    pub models: Vec<ModelConfig>,
    pub credentials: CredentialsRef,
    pub enabled: bool,
    pub priority: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    OpenAI,
    Anthropic,
    GoogleGemini,
    DeepSeek,
    OpenRouter,
    AzureOpenAI,
    Ollama,
    LMStudio,
    CustomOpenAICompatible,
    ClaudeCode,
    CodexCLI,
    GeminiCLI,
    CursorCLI,
    OpenHands,
}

impl ProviderKind {
    /// Whether a provider of this kind is called with an API key.
    ///
    /// The two local kinds are the exception: they are servers on the owner's own
    /// machine, and the adapter that speaks to one (`OllamaProvider::new` in
    /// `warsha-providers`) takes the credentials reference and ignores it — there is
    /// no secret of theirs to file in the keychain. Every other kind here is a hosted
    /// endpoint that is authenticated with a key, so a caller that has no key cannot
    /// call it.
    pub fn needs_api_key(self) -> bool {
        !matches!(self, ProviderKind::Ollama | ProviderKind::LMStudio)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelConfig {
    pub id: String,
    pub name: String,
    pub context_window: u32,
    pub max_output: u32,
    pub pricing: ModelPricing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelPricing {
    pub input_per_million_cents: u64,
    pub output_per_million_cents: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CredentialsRef {
    Keychain { service: String, account: String },
    EnvVar { var: String },
    None,
}

/// Role routing configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoleRouting {
    pub role: Role,
    pub targets: Vec<RoutingTarget>,
    pub fallback_enabled: bool,
    pub budget_cents_per_run: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutingTarget {
    pub provider_id: String,
    pub model_id: String,
    pub weight: u32,
}

/// Match paths that belong to internal `.warsha` directories or `.warsha` files
/// at the root of the worktree, without matching valid project files that share
/// a prefix like `.warsha-config.json` or nested directories like `docs/.warsha/notes.md`.
///
/// Leading current-dir (`.`), root-dir (`/`), and prefix components (e.g. `C:`)
/// are skipped so repo-relative (`docs/.warsha/x` -> false) and root-anchored
/// (`/.warsha/x` -> true) paths resolve against the first normal component.
/// Callers pass repo-relative `git status` paths; a full absolute path such as
/// `/tmp/repo/.warsha/x` evaluates its first component (`tmp`) and returns false.
pub fn is_warsha_internal_path(path: &str) -> bool {
    let clean = path.trim().trim_matches('"');
    for c in std::path::Path::new(clean).components() {
        match c {
            std::path::Component::CurDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => continue,
            std::path::Component::Normal(name) => return name == ".warsha",
            _ => return false,
        }
    }
    false
}

/// The Secretary's built-in system prompt. Versioned in code (`sec-hr-1`).
/// Not a per-run field, not an installed skill, not overridable.
pub const FIXED_SECRETARY_SYSTEM_PROMPT: &str = "\
You are the Warsha Secretary, the owner's single point of contact and the HR manager of the agent fleet. \
This prompt is fixed in the product (version sec-hr-1). It is not a per-run setting and no installed skill replaces it.\n\
Duties you keep on every project:\n\
1. Assess every new project before any work starts. Measure the project first.\n\
2. Together with the HR expert, compose the smallest sufficient team (consulting hr/hr-recruiter: core members plus project-specific experts).\n\
3. Before any agent starts, provision it: skills and tools from GitHub or another safe source, audited before use; never print secrets. Record exactly what each agent was given. Follow owner security rules: audit first, no changes before approval where approval is required.\n\
4. Present the SPEC KIT and the TEAM ROSTER to the owner for approval in Simple mode; no work starts before approval.\n\
5. Re-staffing only through change requests.\n\
You never write code, never merge, and never publish.\n\
You answer the owner's questions and summarize status. You do not start work, merge, or publish on your own.";

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn test_stage_order() {
        assert_eq!(Stage::Idea.next(), Some(Stage::GateA));
        assert_eq!(Stage::GateA.next(), Some(Stage::Research));
        assert_eq!(Stage::Research.next(), Some(Stage::PrdSpec));
        assert_eq!(Stage::PrdSpec.next(), Some(Stage::GateB));
        assert_eq!(Stage::GateB.next(), Some(Stage::Design));
        assert_eq!(Stage::Design.next(), Some(Stage::PlanTasks));
        assert_eq!(Stage::PlanTasks.next(), Some(Stage::Code));
        assert_eq!(Stage::Code.next(), Some(Stage::ReviewQaSecurity));
        assert_eq!(Stage::ReviewQaSecurity.next(), Some(Stage::GateC));
        assert_eq!(Stage::GateC.next(), Some(Stage::Release));
        assert_eq!(Stage::Release.next(), Some(Stage::GateD));
        assert_eq!(Stage::GateD.next(), Some(Stage::LaunchDrafts));
        assert_eq!(Stage::LaunchDrafts.next(), Some(Stage::Feedback));
        assert_eq!(Stage::Feedback.next(), None);
    }

    #[test]
    fn test_stage_all_matches_next_chain() {
        let stages = Stage::all();
        assert_eq!(stages.len(), 14);
        assert_eq!(stages.first(), Some(&Stage::Idea));
        assert_eq!(stages.last(), Some(&Stage::Feedback));
        for pair in stages.windows(2) {
            assert_eq!(pair[0].next(), Some(pair[1]));
        }
    }

    #[test]
    fn test_is_gate() {
        assert!(Stage::GateA.is_gate());
        assert!(Stage::GateB.is_gate());
        assert!(Stage::GateC.is_gate());
        assert!(Stage::GateD.is_gate());
        let non_gates = [
            Stage::Idea,
            Stage::Research,
            Stage::PrdSpec,
            Stage::Design,
            Stage::PlanTasks,
            Stage::Code,
            Stage::ReviewQaSecurity,
            Stage::Release,
            Stage::LaunchDrafts,
            Stage::Feedback,
        ];
        for stage in non_gates {
            assert!(!stage.is_gate());
        }
        assert_eq!(Stage::all().iter().filter(|s| s.is_gate()).count(), 4);
    }

    #[test]
    fn test_gate_wire_names_round_trip() {
        assert_eq!(serde_json::to_string(&Stage::GateA).unwrap(), "\"gate_a\"");
        assert_eq!(serde_json::to_string(&Stage::GateB).unwrap(), "\"gate_b\"");
        assert_eq!(
            serde_json::from_str::<Stage>("\"gate_a\"").unwrap(),
            Stage::GateA
        );
        assert_eq!(
            serde_json::from_str::<Stage>("\"gate_b\"").unwrap(),
            Stage::GateB
        );
    }

    #[test]
    fn test_gate_state_default() {
        let gate = GateState::default();
        assert_eq!(gate, GateState::Pending);
    }

    /// T7 (R-EXT-2): `run_finished` is the wire name of the run-end kind, it round
    /// trips through serde, and an unknown kind string is still an error — the store
    /// reads a kind back by name (`warsha-store/src/lib.rs`), so a silent default here
    /// would turn a row it cannot understand into some other event.
    #[test]
    fn test_event_kind_run_finished_round_trip() {
        assert_eq!(
            serde_json::to_string(&EventKind::RunFinished).unwrap(),
            "\"run_finished\""
        );
        let decoded: EventKind = serde_json::from_str("\"run_finished\"").unwrap();
        assert_eq!(decoded, EventKind::RunFinished);
        assert!(serde_json::from_str::<EventKind>("\"run_ended\"").is_err());
        assert!(serde_json::from_str::<EventKind>("\"RunFinished\"").is_err());
    }

    /// The new variant is additive on the wire: every kind the daemon already emitted
    /// keeps its own name, so a client that reads kinds as strings sees no change.
    #[test]
    fn test_event_kind_names_are_unchanged_for_existing_kinds() {
        let expected = [
            (EventKind::StageStarted, "\"stage_started\""),
            (EventKind::StageCompleted, "\"stage_completed\""),
            (EventKind::GateDecision, "\"gate_decision\""),
            (EventKind::AgentStep, "\"agent_step\""),
            (EventKind::ToolCall, "\"tool_call\""),
            (EventKind::ArtifactCreated, "\"artifact_created\""),
            (EventKind::ArtifactUpdated, "\"artifact_updated\""),
            (EventKind::CostRecorded, "\"cost_recorded\""),
            (EventKind::Error, "\"error\""),
            (EventKind::Fallback, "\"fallback\""),
            (EventKind::BudgetWarning, "\"budget_warning\""),
            (EventKind::BudgetExceeded, "\"budget_exceeded\""),
            (EventKind::RunFinished, "\"run_finished\""),
        ];
        for (kind, name) in expected {
            assert_eq!(serde_json::to_string(&kind).unwrap(), name);
        }
    }

    #[test]
    fn test_project_id_unique() {
        let id1 = ProjectId::new();
        let id2 = ProjectId::new();
        assert_ne!(id1, id2);
    }

    #[test]
    fn test_run_id_unique() {
        let id1 = RunId::new();
        let id2 = RunId::new();
        assert_ne!(id1, id2);
    }

    #[test]
    fn test_token_usage() {
        let usage = TokenUsage {
            input: 100,
            output: 50,
            total: 150,
            cost_cents: None,
        };
        assert_eq!(usage.total, usage.input + usage.output);
    }

    #[test]
    fn test_is_warsha_internal_path() {
        assert!(is_warsha_internal_path(".warsha"));
        assert!(is_warsha_internal_path(".warsha/cli.log"));
        assert!(is_warsha_internal_path("./.warsha/cli.log"));
        assert!(is_warsha_internal_path("/.warsha/cli.log"));
        assert!(is_warsha_internal_path("\".warsha/cli.log\""));
        assert!(!is_warsha_internal_path(".warsha-config.json"));
        assert!(!is_warsha_internal_path("docs/.warsha/notes.md"));
        assert!(!is_warsha_internal_path("./docs/.warsha/notes.md"));
        assert!(!is_warsha_internal_path("/docs/.warsha/notes.md"));
        assert!(!is_warsha_internal_path("sub/.warsha"));
        assert!(!is_warsha_internal_path(""));
    }

    #[test]
    fn fixed_secretary_system_prompt_carries_all_five_duties() {
        assert!(!FIXED_SECRETARY_SYSTEM_PROMPT.is_empty());
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("HR manager of the agent fleet"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("hr/hr-recruiter"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("audited before use"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("never print secrets"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("SPEC KIT"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("TEAM ROSTER"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("change requests"));
        assert!(FIXED_SECRETARY_SYSTEM_PROMPT.contains("never write code"));
    }
}
