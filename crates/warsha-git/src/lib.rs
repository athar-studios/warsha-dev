//! Warsha Git — Git + GitHub integration: repos, branches, issues, PRs, checks.
//!
//! Git operations shell out to the `git` CLI through [`std::process::Command`],
//! so the crate compiles on stable Rust without native bindings. GitHub
//! operations are plain REST calls issued with `reqwest`.

#[cfg(test)]
use tokio as _;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use thiserror::Error;
use warsha_core::RunId;

/// Maximum number of characters kept when deriving a branch slug.
const MAX_SLUG_LEN: usize = 60;

/// Slug used when a title contains no usable ASCII alphanumeric characters.
const FALLBACK_SLUG: &str = "warsha-work";

/// Base URL of the GitHub REST API.
const GITHUB_API_BASE: &str = "https://api.github.com";

/// `User-Agent` sent with every GitHub request; GitHub rejects requests without it.
const USER_AGENT: &str = "warsha";

/// `Accept` header required by the GitHub REST API.
const GITHUB_ACCEPT: &str = "application/vnd.github+json";

/// Errors produced by Git and GitHub operations.
#[derive(Error, Debug)]
pub enum GitError {
    /// The `git` CLI could not be run, failed, or produced unusable output.
    #[error("Git error: {0}")]
    Git(String),
    /// A GitHub REST call failed or returned an unusable response.
    #[error("GitHub error: {0}")]
    GitHub(String),
    /// No repository exists at the requested path.
    #[error("Repository not found: {0}")]
    RepoNotFound(String),
    /// The requested branch does not exist.
    #[error("Branch not found: {0}")]
    BranchNotFound(String),
    /// The requested pull request does not exist.
    #[error("PR not found: {0}")]
    PRNotFound(u64),
    /// A GitHub token is required but was not provided.
    #[error("Authentication required")]
    AuthRequired,
    /// Local filesystem failure.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    /// Anything that does not fit the variants above.
    #[error("Other: {0}")]
    Other(String),
}

/// Result alias used throughout this crate.
pub type Result<T> = std::result::Result<T, GitError>;

/// Reject ref/remote arguments that `git` would read as options, or that cannot
/// be a valid name, so shelling out to the CLI stays predictable.
fn validate_ref_arg(kind: &str, name: &str) -> Result<()> {
    let invalid = name.is_empty()
        || name.starts_with('-')
        || name.contains("..")
        || name.contains(char::is_whitespace);
    if invalid {
        return Err(GitError::Other(format!("invalid {kind}: {name}")));
    }
    Ok(())
}

/// Normalise a free-form title into a branch-name-friendly slug.
///
/// ASCII letters are lowercased, every run of other characters collapses into a
/// single `-`, and the result is capped at [`MAX_SLUG_LEN`] characters. Titles
/// without ASCII alphanumerics (for example Arabic-only titles) yield
/// [`FALLBACK_SLUG`].
pub fn slugify_branch_name(title: &str) -> String {
    let mut slug = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }

    let limited: String = slug
        .trim_end_matches('-')
        .chars()
        .take(MAX_SLUG_LEN)
        .collect();
    let limited = limited.trim_end_matches('-');
    if limited.is_empty() {
        FALLBACK_SLUG.to_string()
    } else {
        limited.to_string()
    }
}

/// Branch name used for the work branch of a pipeline run.
pub fn branch_name_for_run(run_id: RunId) -> String {
    format!("warsha/{run_id}")
}

/// Return `true` only when `url` targets `github.com` over HTTPS without userinfo or non-443 ports.
pub fn is_github_https_url(url: &str) -> bool {
    let trimmed = url.trim();
    let Some(scheme_rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("HTTPS://"))
    else {
        let Some(prefix) = trimmed.get(..8) else {
            return false;
        };
        if !prefix.eq_ignore_ascii_case("https://") {
            return false;
        }
        return is_github_https_authority(&trimmed[8..]);
    };
    is_github_https_authority(scheme_rest)
}

fn is_github_https_authority(after_scheme: &str) -> bool {
    let authority = after_scheme
        .split(['/', '?', '#', '\\'])
        .next()
        .unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return false;
    }
    let host = authority.strip_suffix(":443").unwrap_or(authority);
    host.eq_ignore_ascii_case("github.com")
}

/// Extract `(owner, repo)` from a GitHub remote or repository URL.
pub fn parse_github_owner_repo(url: &str) -> Option<(String, String)> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let path_part = if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("ssh://git@github.com/") {
        rest
    } else {
        let idx = trimmed.find("://")?;
        let after_scheme = &trimmed[idx + 3..];
        let (host_port, rest) = after_scheme.split_once('/')?;
        let host_without_user = host_port.rsplit_once('@').map_or(host_port, |(_, h)| h);
        let host = host_without_user
            .split_once(':')
            .map_or(host_without_user, |(h, _)| h);
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        rest
    };

    let clean = path_part.strip_suffix(".git").unwrap_or(path_part);
    let mut parts = clean.split('/').filter(|s| !s.is_empty());
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() || parts.next().is_some() {
        return None;
    }
    if owner.contains("..") || repo.contains("..") {
        return None;
    }
    Some((owner.to_string(), repo.to_string()))
}

/// A local Git repository driven through the `git` CLI.
pub struct GitRepo {
    path: PathBuf,
}

impl GitRepo {
    /// Open the repository at `path`, verifying that `git` can address it.
    pub fn open(path: &Path) -> Result<Self> {
        let repo = Self {
            path: path.to_path_buf(),
        };
        repo.run(&["rev-parse", "--git-dir"])?;
        Ok(repo)
    }

    /// Create the directory if needed and initialise a repository at `path`.
    pub fn init(path: &Path) -> Result<Self> {
        std::fs::create_dir_all(path)?;
        let repo = Self {
            path: path.to_path_buf(),
        };
        repo.run(&["init"])?;
        Ok(repo)
    }

    /// Path this instance was created with.
    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    /// Paths with uncommitted changes, as reported by `git status --porcelain`.
    pub fn status(&self) -> Result<Vec<String>> {
        let output = self.run(&["status", "--porcelain"])?;
        let mut entries = Vec::new();
        for line in output.lines() {
            let Some(rest) = line.get(3..) else {
                continue;
            };
            let path = rest.rsplit_once(" -> ").map_or(rest, |(_, target)| target);
            let path = path.trim().trim_matches('"');
            if !path.is_empty() {
                entries.push(path.to_string());
            }
        }
        Ok(entries)
    }

    /// Current commit identity, independent of uncommitted edits.
    pub fn head_commit(&self) -> Result<String> {
        Ok(self.run(&["rev-parse", "HEAD"])?.trim().to_string())
    }

    /// Tracked paths changed since a known commit, including backend commits.
    pub fn changed_since(&self, base: &str) -> Result<Vec<String>> {
        validate_ref_arg("base revision", base)?;
        Ok(self
            .run(&["diff", "--name-only", base, "--"])?
            .lines()
            .map(str::to_string)
            .collect())
    }

    /// Create `name` pointing at whatever `base` resolves to.
    pub fn create_branch(&self, name: &str, base: &str) -> Result<()> {
        validate_ref_arg("branch name", name)?;
        validate_ref_arg("base revision", base)?;
        self.run(&["branch", name, base])?;
        Ok(())
    }

    /// Check out an existing branch.
    pub fn checkout(&self, branch: &str) -> Result<()> {
        validate_ref_arg("branch name", branch)?;
        self.run(&["checkout", branch])?;
        Ok(())
    }

    /// Stage every change and commit it, returning the new commit id.
    pub fn commit(&self, message: &str) -> Result<String> {
        if message.trim().is_empty() {
            return Err(GitError::Other("empty commit message".to_string()));
        }
        self.run(&["add", "-A"])?;
        self.run(&[
            "-c",
            "user.name=Warsha",
            "-c",
            "user.email=warsha@local",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            message,
        ])?;
        let head = self.run(&["rev-parse", "HEAD"])?;
        Ok(head.trim().to_string())
    }

    /// Push `branch` to `remote`.
    pub fn push(&self, remote: &str, branch: &str) -> Result<()> {
        self.push_with_token(remote, branch, None)
    }

    /// Return the currently checked-out branch name (`HEAD` when detached).
    pub fn current_branch(&self) -> Result<String> {
        let branch = self.run(&["rev-parse", "--abbrev-ref", "HEAD"])?;
        Ok(branch.trim().to_string())
    }

    /// Return the configured URL for `remote`, if present.
    pub fn remote_url(&self, remote: &str) -> Result<Option<String>> {
        validate_ref_arg("remote name", remote)?;
        let output = Command::new("git")
            .arg("-C")
            .arg(self.path.as_os_str())
            .args(["remote", "get-url", remote])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| GitError::Git(format!("could not run git: {e}")))?;
        if !output.status.success() {
            return Ok(None);
        }
        let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if url.is_empty() {
            Ok(None)
        } else {
            Ok(Some(url))
        }
    }

    /// Resolve the default branch name for `remote`, falling back to local `main`/`master`.
    pub fn default_branch(&self, remote: &str) -> Option<String> {
        if validate_ref_arg("remote name", remote).is_ok() {
            let ref_name = format!("refs/remotes/{remote}/HEAD");
            if let Ok(sym) = self.run(&["symbolic-ref", "--short", &ref_name]) {
                let trimmed = sym.trim();
                let prefix = format!("{remote}/");
                let branch = trimmed.strip_prefix(&prefix).unwrap_or(trimmed).trim();
                if !branch.is_empty() {
                    return Some(branch.to_string());
                }
            }
        }
        for candidate in ["main", "master"] {
            let ref_path = format!("refs/heads/{candidate}");
            if self
                .run(&["show-ref", "--verify", "--quiet", &ref_path])
                .is_ok()
            {
                return Some(candidate.to_string());
            }
        }
        None
    }

    /// Push `branch` to `remote`, injecting a transient HTTP Authorization header
    /// ONLY when `remote` is an `https://github.com/...` URL and a token is provided.
    pub fn push_with_token(&self, remote: &str, branch: &str, token: Option<&str>) -> Result<()> {
        validate_ref_arg("remote name", remote)?;
        validate_ref_arg("branch name", branch)?;
        let clean_token = token.map(str::trim).filter(|t| !t.is_empty());
        let is_github_https = self
            .remote_url(remote)?
            .as_deref()
            .is_some_and(is_github_https_url);

        let mut cmd = Command::new("git");
        cmd.arg("-C")
            .arg(self.path.as_os_str())
            .args(["push", "-u", remote, branch])
            .env("GIT_TERMINAL_PROMPT", "0");

        if is_github_https {
            if let Some(tok) = clean_token {
                let encoded = encode_base64(format!("x-access-token:{tok}").as_bytes());
                cmd.env("GIT_CONFIG_COUNT", "1")
                    .env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraHeader")
                    .env(
                        "GIT_CONFIG_VALUE_0",
                        format!("Authorization: Basic {encoded}"),
                    );
            }
        }

        let output = cmd
            .output()
            .map_err(|e| GitError::Git(format!("could not run git: {e}")))?;

        if !output.status.success() {
            let mut stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if let Some(tok) = clean_token {
                stderr = stderr.replace(tok, "[REDACTED]");
            }
            let detail = if stderr.is_empty() {
                output.status.to_string()
            } else {
                stderr
            };
            return Err(GitError::Git(format!(
                "git push -u {remote} {branch} failed: {detail}"
            )));
        }

        Ok(())
    }

    /// Run `git` inside this repository and return its raw stdout.
    fn run(&self, args: &[&str]) -> Result<String> {
        let output = Command::new("git")
            .arg("-C")
            .arg(self.path.as_os_str())
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| GitError::Git(format!("could not run git: {e}")))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let detail = if stderr.is_empty() {
                output.status.to_string()
            } else {
                stderr
            };
            let command = args.join(" ");
            return Err(GitError::Git(format!("git {command} failed: {detail}")));
        }

        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    }
}

/// Merge strategy accepted by the GitHub merge endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum MergeMethod {
    /// Create a merge commit.
    #[default]
    Merge,
    /// Squash every commit into one.
    Squash,
    /// Rebase the commits onto the base branch.
    Rebase,
}

impl MergeMethod {
    /// Value expected by the GitHub REST API.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Squash => "squash",
            Self::Rebase => "rebase",
        }
    }
}

impl std::fmt::Display for MergeMethod {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Whether a new pull request opens as a draft.
///
/// Mirrors [`MergeMethod`]: a two-valued pull request option is a typed mode,
/// not a `bool` argument the caller has to decode at the call site.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PrDraft {
    /// The pull request opens review-ready.
    #[default]
    Ready,
    /// The pull request opens as a draft, before it is review-ready.
    Draft,
}

impl PrDraft {
    /// Whether this mode asks GitHub for a draft pull request.
    pub fn is_draft(self) -> bool {
        match self {
            Self::Ready => false,
            Self::Draft => true,
        }
    }
}

/// Subset of the GitHub repository payload Warsha relies on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Repository {
    /// Numeric repository id.
    #[serde(default)]
    pub id: u64,
    /// Repository name without its owner.
    #[serde(default)]
    pub name: String,
    /// `owner/name` as reported by GitHub.
    #[serde(default)]
    pub full_name: String,
    /// Repository description.
    #[serde(default)]
    pub description: Option<String>,
    /// Whether the repository is private.
    #[serde(default)]
    pub private: bool,
    /// Browser URL of the repository.
    #[serde(default)]
    pub html_url: String,
    /// HTTPS clone URL of the repository.
    #[serde(default)]
    pub clone_url: String,
    /// Default branch name.
    #[serde(default)]
    pub default_branch: Option<String>,
}

/// Subset of the GitHub issue payload Warsha relies on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Issue {
    /// Numeric issue id.
    #[serde(default)]
    pub id: u64,
    /// Per-repository issue number.
    #[serde(default)]
    pub number: u64,
    /// Issue title.
    #[serde(default)]
    pub title: String,
    /// Issue body, when one was given.
    #[serde(default)]
    pub body: Option<String>,
    /// Open/closed state.
    #[serde(default)]
    pub state: String,
    /// Browser URL of the issue.
    #[serde(default)]
    pub html_url: String,
}

/// Subset of the GitHub pull request payload Warsha relies on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PullRequest {
    /// Numeric pull request id.
    #[serde(default)]
    pub id: u64,
    /// Per-repository pull request number.
    #[serde(default)]
    pub number: u64,
    /// Pull request title.
    #[serde(default)]
    pub title: String,
    /// Pull request body, when one was given.
    #[serde(default)]
    pub body: Option<String>,
    /// Open/closed/merged state.
    #[serde(default)]
    pub state: String,
    /// Browser URL of the pull request.
    #[serde(default)]
    pub html_url: String,
    /// Whether the pull request is a draft; defaults to `false` so payloads that
    /// predate the field (older GitHub Enterprise, hand-written fixtures) still decode.
    #[serde(default)]
    pub draft: bool,
    /// Remote head identity used to avoid repairing stale CI results.
    #[serde(default)]
    pub head: serde_json::Value,
}

/// One check run attached to a commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckRun {
    /// Numeric check run id.
    #[serde(default)]
    pub id: u64,
    /// Name of the check.
    #[serde(default)]
    pub name: String,
    /// Current status, for example `completed`.
    #[serde(default)]
    pub status: String,
    /// Conclusion once the check completed.
    #[serde(default)]
    pub conclusion: Option<String>,
    /// Browser URL of the check run.
    #[serde(default)]
    pub html_url: Option<String>,
}

/// Pull request payload as needed to locate its check runs.
#[derive(Debug, Deserialize)]
struct PrDetail {
    head: Option<PrHeadRef>,
}

/// Head ref of a pull request.
#[derive(Debug, Deserialize)]
struct PrHeadRef {
    #[serde(default)]
    sha: String,
}

/// Wrapper returned by the check-runs endpoint.
#[derive(Debug, Deserialize)]
struct CheckRunsPage {
    #[serde(default)]
    check_runs: Vec<CheckRun>,
}

/// Wrapper returned by the pull request merge endpoint.
#[derive(Debug, Deserialize)]
struct MergeOutcome {
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    message: String,
}

/// Body of a `POST /user/repos` request.
///
/// `private` is always serialized: the caller must make an explicit
/// visibility choice — GitHub defaults an absent field to `false`
/// (public), which must never happen by accident.
#[derive(Debug, Serialize)]
struct CreateRepoBody<'a> {
    name: &'a str,
    description: &'a str,
    private: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    template_owner: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    template_repo: Option<&'a str>,
}

/// Body of a `POST /repos/{owner}/{repo}/issues` request.
#[derive(Debug, Serialize)]
struct CreateIssueBody<'a> {
    title: &'a str,
    body: &'a str,
}

/// Body of a `POST /repos/{owner}/{repo}/pulls` request.
#[derive(Debug, Serialize)]
struct CreatePrBody<'a> {
    title: &'a str,
    body: &'a str,
    head: &'a str,
    base: &'a str,
    /// Always serialized, so a ready pull request sends `"draft": false` — GitHub
    /// treats that exactly like an absent field, and the caller's intent stays visible.
    draft: bool,
}

/// Body of a `PUT /repos/{owner}/{repo}/pulls/{number}/merge` request.
#[derive(Debug, Serialize)]
struct MergeBody {
    merge_method: &'static str,
}

/// Minimal GitHub REST client covering the operations Warsha needs.
#[derive(Clone)]
pub struct GitHubClient {
    client: reqwest::Client,
    token: String,
    api_base: String,
}

impl GitHubClient {
    /// Build a client for the given personal access token.
    pub fn new(token: &str) -> Result<Self> {
        if token.trim().is_empty() {
            return Err(GitError::AuthRequired);
        }
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .build()
            .map_err(|e| GitError::GitHub(format!("could not build HTTP client: {e}")))?;
        Ok(Self {
            client,
            token: token.to_string(),
            api_base: GITHUB_API_BASE.to_string(),
        })
    }

    /// Point the client at another REST base, for example GitHub Enterprise.
    pub fn with_api_base(mut self, api_base: &str) -> Self {
        self.api_base = api_base.trim_end_matches('/').to_string();
        self
    }

    /// Return the bearer token held by this client (for transient git HTTPS auth).
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Create a repository owned by the authenticated account.
    ///
    /// `template` is an `owner/repo` reference; when it is given the repository
    /// is generated from that template. `private` chooses visibility explicitly:
    /// callers must pass `true` unless the owner asked for a public repository.
    pub async fn create_repo(
        &self,
        name: &str,
        description: &str,
        template: Option<&str>,
        private: bool,
    ) -> Result<Repository> {
        let (template_owner, template_repo) = split_template(template);
        let payload = CreateRepoBody {
            name,
            description,
            private,
            template_owner,
            template_repo,
        };
        let url = self.endpoint("user/repos");
        let request = self.authorized(self.client.post(url).json(&payload));
        self.execute(request).await
    }

    /// Open an issue.
    pub async fn create_issue(
        &self,
        owner: &str,
        repo: &str,
        title: &str,
        body: &str,
    ) -> Result<Issue> {
        let url = self.repo_endpoint(owner, repo, "issues");
        let payload = CreateIssueBody { title, body };
        let request = self.authorized(self.client.post(url).json(&payload));
        self.execute(request).await
    }

    /// Open a pull request from `head` into `base`.
    ///
    /// `draft` chooses whether GitHub opens it review-ready or as a draft.
    ///
    /// Seven arguments is one more than clippy allows. They stay positional
    /// because they are the pull request's own identity — owner, repo, title,
    /// body, head, base, draft — in the order the REST endpoint documents them,
    /// and an options struct would be this crate's third body shape for one
    /// endpoint; see `PrDraft` for why the mode is typed rather than a `bool`.
    #[allow(clippy::too_many_arguments)]
    pub async fn create_pr(
        &self,
        owner: &str,
        repo: &str,
        title: &str,
        body: &str,
        head: &str,
        base: &str,
        draft: PrDraft,
    ) -> Result<PullRequest> {
        let url = self.repo_endpoint(owner, repo, "pulls");
        let payload = CreatePrBody {
            title,
            body,
            head,
            base,
            draft: draft.is_draft(),
        };
        let request = self.authorized(self.client.post(url).json(&payload));
        self.execute(request).await
    }

    /// Fetch a single pull request.
    pub async fn get_pr(&self, owner: &str, repo: &str, pr_number: u64) -> Result<PullRequest> {
        let reference = format!("pulls/{pr_number}");
        let url = self.repo_endpoint(owner, repo, &reference);
        let request = self.authorized(self.client.get(url));
        self.execute(request).await
    }

    /// Check runs reported for the head commit of a pull request.
    pub async fn get_pr_checks(
        &self,
        owner: &str,
        repo: &str,
        pr_number: u64,
    ) -> Result<Vec<CheckRun>> {
        let reference = format!("pulls/{pr_number}");
        let pr_url = self.repo_endpoint(owner, repo, &reference);
        let request = self.authorized(self.client.get(pr_url));
        let detail: PrDetail = self.execute(request).await?;

        let head = match detail.head {
            Some(head) if !head.sha.is_empty() => head,
            _ => return Err(GitError::PRNotFound(pr_number)),
        };

        let sha = head.sha.as_str();
        let reference = format!("commits/{sha}/check-runs");
        let checks_url = self.repo_endpoint(owner, repo, &reference);
        let request = self.authorized(self.client.get(checks_url));
        let page: CheckRunsPage = self.execute(request).await?;
        Ok(page.check_runs)
    }

    /// Merge a pull request and return its refreshed state.
    pub async fn merge_pr(
        &self,
        owner: &str,
        repo: &str,
        pr_number: u64,
        method: MergeMethod,
    ) -> Result<PullRequest> {
        let reference = format!("pulls/{pr_number}/merge");
        let url = self.repo_endpoint(owner, repo, &reference);
        let payload = MergeBody {
            merge_method: method.as_str(),
        };
        let request = self.authorized(self.client.put(url).json(&payload));
        let outcome: MergeOutcome = self.execute(request).await?;

        if !outcome.merged {
            let message = if outcome.message.is_empty() {
                "GitHub did not accept the merge".to_string()
            } else {
                outcome.message
            };
            return Err(GitError::GitHub(message));
        }

        self.get_pr(owner, repo, pr_number).await
    }

    /// Build a URL below the API base.
    fn endpoint(&self, suffix: &str) -> String {
        let base = self.api_base.trim_end_matches('/');
        format!("{base}/{suffix}")
    }

    /// Build a URL for a repository-scoped endpoint.
    fn repo_endpoint(&self, owner: &str, repo: &str, suffix: &str) -> String {
        let base = self.api_base.trim_end_matches('/');
        if suffix.is_empty() {
            format!("{base}/repos/{owner}/{repo}")
        } else {
            format!("{base}/repos/{owner}/{repo}/{suffix}")
        }
    }

    /// Attach the headers GitHub requires to an outgoing request.
    fn authorized(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        request
            .bearer_auth(self.token.as_str())
            .header("Accept", GITHUB_ACCEPT)
            .header("User-Agent", USER_AGENT)
    }

    /// Send a request and decode its JSON body.
    async fn execute<T>(&self, request: reqwest::RequestBuilder) -> Result<T>
    where
        T: DeserializeOwned,
    {
        let response = request
            .send()
            .await
            .map_err(|e| GitError::GitHub(format!("GitHub request failed: {e}")))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|e| GitError::GitHub(format!("could not read GitHub response: {e}")))?;

        if !status.is_success() {
            let code = status.as_u16();
            let detail = truncate(&body, 300);
            return Err(GitError::GitHub(format!(
                "GitHub returned HTTP {code}: {detail}"
            )));
        }

        serde_json::from_str(&body)
            .map_err(|e| GitError::GitHub(format!("could not decode GitHub response: {e}")))
    }
}

/// Split an `owner/repo` template reference into its API fields.
fn split_template(template: Option<&str>) -> (Option<&str>, Option<&str>) {
    match template {
        Some(template) => match template.split_once('/') {
            Some((owner, repo)) => (Some(owner), Some(repo)),
            None => (None, Some(template)),
        },
        None => (None, None),
    }
}

/// Shorten `text` so error messages stay readable.
fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    let kept: String = text.chars().take(max_chars).collect();
    format!("{kept}...")
}

/// Template for project creation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectTemplate {
    /// Template name, for example `web`.
    pub name: String,
    /// Human-readable description.
    pub description: String,
    /// GitHub template repository (`owner/repo`) when one exists.
    pub github_template: Option<String>,
    /// Files that make up the scaffold.
    pub files: Vec<TemplateFile>,
}

/// A single file belonging to a [`ProjectTemplate`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateFile {
    /// Path relative to the project root.
    pub path: String,
    /// Full file contents.
    pub content: String,
    /// Whether the file should be created executable.
    pub is_executable: bool,
}

/// Whether `path` is a plain relative file path that cannot escape the
/// directory it is joined to on any platform.
fn is_relative_file_path(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
}

/// Build a template entry from embedded contents.
fn template_file(path: &str, content: &str) -> TemplateFile {
    TemplateFile {
        path: path.to_string(),
        content: content.to_string(),
        is_executable: false,
    }
}

/// Marker file written into every generated project.
const FACTORY_README: &str = r"# Factory Artifacts

This directory contains all generated artifacts.
";

const WEB_PACKAGE_JSON: &str = r#"{
  "name": "warsha-app",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.1",
    "typescript": "^5.5.4",
    "vite": "^5.4.0"
  }
}
"#;

const WEB_TSCONFIG_JSON: &str = r#"{
  "compilerOptions": {
    "target": "ES2020",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true
  },
  "include": ["src"]
}
"#;

const WEB_VITE_CONFIG: &str = r#"import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
"#;

const WEB_MAIN_TSX: &str = r#"import React from "react";
import ReactDOM from "react-dom/client";

import { App } from "./App";

const container = document.getElementById("root");
if (container) {
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
"#;

const WEB_APP_TSX: &str = r"export function App() {
  return (
    <main>
      <h1>Warsha</h1>
      <p>Generated by the Warsha factory.</p>
    </main>
  );
}
";

const WEB_INDEX_HTML: &str = r#"<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Warsha App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
"#;

const WEB_CI: &str = r"name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - run: pnpm install
      - run: pnpm build
";

const CLI_CARGO_TOML: &str = r#"[package]
name = "warsha-cli-app"
version = "0.1.0"
edition = "2021"

[dependencies]
clap = { version = "4.5", features = ["derive"] }
"#;

const CLI_MAIN_RS: &str = r#"use clap::Parser;

/// Command-line application generated by Warsha.
#[derive(Parser, Debug)]
struct Args {
    /// Name to greet.
    #[arg(long, default_value = "world")]
    name: String,
}

fn main() {
    let args = Args::parse();
    println!("Hello, {}!", args.name);
}
"#;

const CLI_CI: &str = r"name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: cargo fmt --all --check
      - run: cargo clippy --all-targets -- -D warnings
      - run: cargo test
";

const DESKTOP_CARGO_TOML: &str = r#"[package]
name = "warsha-desktop-app"
version = "0.1.0"
edition = "2021"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
"#;

const DESKTOP_TAURI_CONF: &str = r#"{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Warsha Desktop",
  "version": "0.1.0",
  "identifier": "com.warsha.desktop",
  "build": {
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "title": "Warsha",
        "width": 1100,
        "height": 720
      }
    ]
  }
}
"#;

const DESKTOP_PACKAGE_JSON: &str = r#"{
  "name": "warsha-desktop",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.0.0",
    "@vitejs/plugin-react": "^4.3.1",
    "typescript": "^5.5.4",
    "vite": "^5.4.0"
  }
}
"#;

const DESKTOP_MAIN_RS: &str = r#"#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(error) = tauri::Builder::default().run(tauri::generate_context!()) {
        eprintln!("Warsha desktop failed to start: {error}");
    }
}
"#;

const DESKTOP_APP_TSX: &str = r"export function App() {
  return (
    <main>
      <h1>Warsha Desktop</h1>
    </main>
  );
}
";

const DESKTOP_CI: &str = r"name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm install
      - run: cargo test
";

const ANDROID_BUILD_GRADLE: &str = r#"plugins {
    id("com.android.application") version "8.5.0" apply false
    id("org.jetbrains.kotlin.android") version "2.0.0" apply false
}
"#;

const ANDROID_APP_BUILD_GRADLE: &str = r#"plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.warsha.app"
    compileSdk = 34
}
"#;

const ANDROID_MAIN_ACTIVITY: &str = r#"package com.warsha.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.Text

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { Text("Warsha") }
    }
}
"#;

const ANDROID_CI: &str = r"name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'
      - run: ./gradlew build
";

impl ProjectTemplate {
    /// Web application template (React + TypeScript + Vite).
    pub fn web() -> Self {
        Self {
            name: "web".to_string(),
            description: "Web application (React + TypeScript + Vite)".to_string(),
            github_template: Some("warsha/template-web".to_string()),
            files: vec![
                template_file("package.json", WEB_PACKAGE_JSON),
                template_file("tsconfig.json", WEB_TSCONFIG_JSON),
                template_file("vite.config.ts", WEB_VITE_CONFIG),
                template_file("src/main.tsx", WEB_MAIN_TSX),
                template_file("src/App.tsx", WEB_APP_TSX),
                template_file("index.html", WEB_INDEX_HTML),
                template_file(".github/workflows/ci.yml", WEB_CI),
                template_file("factory/README.md", FACTORY_README),
            ],
        }
    }

    /// Command-line application template (Rust).
    pub fn cli() -> Self {
        Self {
            name: "cli".to_string(),
            description: "Command-line application (Rust)".to_string(),
            github_template: Some("warsha/template-cli".to_string()),
            files: vec![
                template_file("Cargo.toml", CLI_CARGO_TOML),
                template_file("src/main.rs", CLI_MAIN_RS),
                template_file(".github/workflows/ci.yml", CLI_CI),
                template_file("factory/README.md", FACTORY_README),
            ],
        }
    }

    /// Desktop application template (Tauri + React).
    pub fn desktop() -> Self {
        Self {
            name: "desktop".to_string(),
            description: "Desktop application (Tauri + React)".to_string(),
            github_template: Some("warsha/template-desktop".to_string()),
            files: vec![
                template_file("Cargo.toml", DESKTOP_CARGO_TOML),
                template_file("tauri.conf.json", DESKTOP_TAURI_CONF),
                template_file("package.json", DESKTOP_PACKAGE_JSON),
                template_file("src/main.rs", DESKTOP_MAIN_RS),
                template_file("src/App.tsx", DESKTOP_APP_TSX),
                template_file(".github/workflows/ci.yml", DESKTOP_CI),
                template_file("factory/README.md", FACTORY_README),
            ],
        }
    }

    /// Android application template (Kotlin + Jetpack Compose).
    pub fn android() -> Self {
        Self {
            name: "android".to_string(),
            description: "Android application (Kotlin + Jetpack Compose)".to_string(),
            github_template: Some("warsha/template-android".to_string()),
            files: vec![
                template_file("build.gradle.kts", ANDROID_BUILD_GRADLE),
                template_file("app/build.gradle.kts", ANDROID_APP_BUILD_GRADLE),
                template_file(
                    "app/src/main/java/com/warsha/app/MainActivity.kt",
                    ANDROID_MAIN_ACTIVITY,
                ),
                template_file(".github/workflows/ci.yml", ANDROID_CI),
                template_file("factory/README.md", FACTORY_README),
            ],
        }
    }

    /// Every shipped template.
    pub fn all() -> Vec<Self> {
        vec![Self::web(), Self::cli(), Self::desktop(), Self::android()]
    }

    /// Look a template up by name.
    pub fn by_name(name: &str) -> Option<Self> {
        Self::all().into_iter().find(|t| t.name == name)
    }

    /// Write every template file below `root`, creating directories as needed.
    pub fn scaffold(&self, root: &Path) -> Result<()> {
        std::fs::create_dir_all(root)?;
        for file in &self.files {
            let path = file.path.as_str();
            let relative = Path::new(path);
            if !is_relative_file_path(relative) {
                return Err(GitError::Other(format!("invalid template path: {path}")));
            }
            let target = root.join(relative);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&target, file.content.as_bytes())?;
        }
        Ok(())
    }
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        let triple = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    /// A fresh temp directory for one test's workspace.
    ///
    /// Prefers cargo's `CARGO_TARGET_TMPDIR`, then a `tmp` sibling of the test
    /// binary's `deps` directory (the target dir is writable wherever the build
    /// ran), and only then the system temp dir — which on some Windows machines is
    /// protected and rejects even creating a tempdir (`Access is denied`).
    fn fresh_tempdir() -> TempDir {
        if let Some(base) = std::env::var_os("CARGO_TARGET_TMPDIR") {
            let base = PathBuf::from(base);
            if base.is_dir() {
                if let Ok(dir) = TempDir::new_in(&base) {
                    return dir;
                }
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(deps) = exe.parent() {
                let base = deps.join("tmp");
                if std::fs::create_dir_all(&base).is_ok() {
                    if let Ok(dir) = TempDir::new_in(&base) {
                        return dir;
                    }
                }
            }
        }
        TempDir::new().expect("tempdir for the test workspace")
    }

    #[test]
    fn init_creates_repository_in_temp_dir() {
        let dir = fresh_tempdir();
        let repo = GitRepo::init(dir.path()).expect("init repository");

        assert_eq!(repo.path().as_path(), dir.path());
        assert!(repo.path().join(".git").exists());
        assert!(repo.status().expect("status").is_empty());

        let reopened = GitRepo::open(dir.path()).expect("open repository");
        assert_eq!(reopened.path().as_path(), dir.path());
    }

    #[test]
    fn open_rejects_a_missing_directory() {
        let dir = fresh_tempdir();
        let missing = dir.path().join("no-such-repo");
        assert!(matches!(GitRepo::open(&missing), Err(GitError::Git(_))));
    }

    #[test]
    fn project_templates_are_complete() {
        let templates = ProjectTemplate::all();
        assert_eq!(templates.len(), 4);

        for template in &templates {
            assert!(!template.files.is_empty());
            for file in &template.files {
                assert!(!file.path.is_empty());
                assert!(!file.content.is_empty());
            }
        }

        let web = ProjectTemplate::by_name("web").expect("web template");
        assert_eq!(web.name, "web");
        assert!(web.github_template.is_some());
        assert!(ProjectTemplate::by_name("nope").is_none());
    }

    #[test]
    fn scaffold_writes_template_files() {
        let dir = fresh_tempdir();
        ProjectTemplate::cli()
            .scaffold(dir.path())
            .expect("scaffold template");

        let manifest = dir.path().join("Cargo.toml");
        let written = std::fs::read_to_string(&manifest).expect("read manifest");
        assert!(written.contains("warsha-cli-app"));
        assert!(dir.path().join("factory/README.md").exists());
        assert!(dir.path().join("src/main.rs").exists());
    }

    #[test]
    fn scaffold_rejects_paths_that_escape_the_root() {
        let dir = fresh_tempdir();
        for bad in ["../escape.txt", "/etc/passwd", ""] {
            let template = ProjectTemplate {
                name: "bad".to_string(),
                description: "bad template".to_string(),
                github_template: None,
                files: vec![template_file(bad, "nope")],
            };

            assert!(matches!(
                template.scaffold(dir.path()),
                Err(GitError::Other(_))
            ));
        }
        assert!(!dir.path().join("escape.txt").exists());
    }

    #[test]
    fn slugify_branch_name_normalizes_titles() {
        assert_eq!(slugify_branch_name("Add Login Page!"), "add-login-page");
        assert_eq!(
            slugify_branch_name("  spaces   and---dashes  "),
            "spaces-and-dashes"
        );
        assert_eq!(slugify_branch_name("!!!"), FALLBACK_SLUG);
        assert_eq!(slugify_branch_name(""), FALLBACK_SLUG);
        assert!(slugify_branch_name(&"a".repeat(200)).len() <= MAX_SLUG_LEN);
    }

    #[test]
    fn run_branch_names_use_the_run_id() {
        let branch = branch_name_for_run(RunId::new());
        assert!(branch.starts_with("warsha/"));
        assert_eq!(branch.len(), "warsha/".len() + 26);
    }

    #[test]
    fn create_branch_rejects_invalid_names() {
        let dir = fresh_tempdir();
        let repo = GitRepo::init(dir.path()).expect("init repository");

        assert!(matches!(
            repo.create_branch("-oops", "main"),
            Err(GitError::Other(_))
        ));
        assert!(matches!(repo.checkout("bad name"), Err(GitError::Other(_))));
        assert!(matches!(repo.push("origin", "-f"), Err(GitError::Other(_))));
        assert!(matches!(
            repo.create_branch("feature", "-bad"),
            Err(GitError::Other(_))
        ));
    }

    #[test]
    fn commit_rejects_an_empty_message() {
        let dir = fresh_tempdir();
        let repo = GitRepo::init(dir.path()).expect("init repository");
        assert!(matches!(repo.commit("   "), Err(GitError::Other(_))));
    }

    #[test]
    fn github_client_requires_a_token() {
        assert!(matches!(
            GitHubClient::new("   "),
            Err(GitError::AuthRequired)
        ));
    }

    #[test]
    fn github_requests_carry_required_headers() {
        let client = GitHubClient::new("test-token").expect("client");
        assert_eq!(client.api_base, GITHUB_API_BASE);

        let request = client
            .authorized(client.client.get("https://api.github.com/rate_limit"))
            .build()
            .expect("request");

        let header = |name: &str| {
            request
                .headers()
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string()
        };

        assert_eq!(header("authorization"), "Bearer test-token");
        assert_eq!(header("user-agent"), USER_AGENT);
        assert_eq!(header("accept"), GITHUB_ACCEPT);
    }

    #[test]
    fn split_template_understands_owner_repo_references() {
        assert_eq!(split_template(None), (None, None));
        assert_eq!(
            split_template(Some("warsha/template-web")),
            (Some("warsha"), Some("template-web"))
        );
        assert_eq!(
            split_template(Some("template-web")),
            (None, Some("template-web"))
        );
    }

    #[test]
    fn merge_methods_map_to_api_values() {
        assert_eq!(MergeMethod::Merge.as_str(), "merge");
        assert_eq!(MergeMethod::Squash.as_str(), "squash");
        assert_eq!(MergeMethod::Rebase.as_str(), "rebase");
        assert_eq!(MergeMethod::default(), MergeMethod::Merge);
        assert_eq!(MergeMethod::Squash.to_string(), "squash");
    }

    #[test]
    fn repository_deserializes_clone_url_and_defaults_when_absent() {
        let with_clone: Repository = serde_json::from_str(
            r#"{"id":1,"name":"demo","full_name":"u/demo","html_url":"https://github.com/u/demo","clone_url":"https://github.com/u/demo.git"}"#,
        )
        .expect("deserialize with clone_url");
        assert_eq!(with_clone.clone_url, "https://github.com/u/demo.git");

        let without_clone: Repository = serde_json::from_str(r#"{"id":2,"name":"demo2"}"#)
            .expect("deserialize without clone_url");
        assert_eq!(without_clone.clone_url, "");
    }

    #[test]
    fn parse_github_owner_repo_supports_https_and_ssh() {
        assert_eq!(
            parse_github_owner_repo("https://github.com/acme/warsha-app.git"),
            Some(("acme".to_string(), "warsha-app".to_string()))
        );
        assert_eq!(
            parse_github_owner_repo("https://github.com/acme/warsha-app/"),
            Some(("acme".to_string(), "warsha-app".to_string()))
        );
        assert_eq!(
            parse_github_owner_repo("git@github.com:acme/warsha-app.git"),
            Some(("acme".to_string(), "warsha-app".to_string()))
        );
        assert_eq!(
            parse_github_owner_repo("ssh://git@github.com/acme/warsha-app.git"),
            Some(("acme".to_string(), "warsha-app".to_string()))
        );
        assert_eq!(
            parse_github_owner_repo("https://gitlab.com/acme/app.git"),
            None
        );
        assert_eq!(parse_github_owner_repo("/tmp/local-repo"), None);
    }

    #[test]
    fn m2_is_github_https_url_allows_only_exact_github_https() {
        assert!(is_github_https_url("https://github.com/acme/app.git"));
        assert!(is_github_https_url("HTTPS://GITHUB.COM:443/acme/app.git"));
        for bad in [
            "http://github.com/acme/app.git",
            "https://evil.example/acme/app.git",
            "https://github.com.evil.example/acme/app.git",
            "https://user@github.com/acme/app.git",
            "https://github.com:8443/acme/app.git",
            "http://127.0.0.1:8080/repo.git",
            "ssh://git@github.com/acme/app.git",
        ] {
            assert!(!is_github_https_url(bad), "unexpectedly accepted {bad}");
        }
    }

    #[test]
    fn m2_push_with_token_never_sends_authorization_to_non_github_http_remote() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        listener.set_nonblocking(true).expect("nonblocking");
        let addr = listener.local_addr().expect("local addr");
        let handle = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
            let mut stream = loop {
                match listener.accept() {
                    Ok((s, _)) => break s,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            std::time::Instant::now() < deadline,
                            "timed out waiting for git push HTTP request"
                        );
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    Err(e) => panic!("accept failed: {e}"),
                }
            };
            let _ = stream.set_nonblocking(false);
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let _ = stream.write_all(
                b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            );
            let _ = stream.flush();
            drop(stream);
            req
        });

        let dir = fresh_tempdir();
        let repo = GitRepo::init(dir.path()).expect("init");
        std::fs::write(dir.path().join("README.md"), "hi\n").expect("write");
        for args in [
            vec![
                "-C",
                dir.path().to_str().unwrap(),
                "config",
                "user.name",
                "Test",
            ],
            vec![
                "-C",
                dir.path().to_str().unwrap(),
                "config",
                "user.email",
                "test@warsha.local",
            ],
            vec!["-C", dir.path().to_str().unwrap(), "add", "README.md"],
        ] {
            assert!(Command::new("git").args(args).status().unwrap().success());
        }
        repo.commit("init").expect("commit");
        assert!(Command::new("git")
            .args(["-C", dir.path().to_str().unwrap(), "branch", "-M", "main"])
            .status()
            .unwrap()
            .success());
        let url = format!("http://{addr}/evil.git");
        let status = Command::new("git")
            .args([
                "-C",
                dir.path().to_str().unwrap(),
                "remote",
                "add",
                "origin",
                &url,
            ])
            .status()
            .expect("git remote add");
        assert!(status.success());

        let _ = repo.push_with_token("origin", "main", Some("ghp_super_secret_m2"));
        let received = handle.join().expect("server thread");
        assert!(
            !received.is_empty(),
            "mock HTTP server must have received request"
        );
        let lower = received.to_ascii_lowercase();
        assert!(
            !lower.contains("authorization:") && !received.contains("ghp_super_secret_m2"),
            "non-GitHub remote received credentials: {received}"
        );
    }
}
