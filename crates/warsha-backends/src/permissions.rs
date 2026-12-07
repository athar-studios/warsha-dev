//! B2: the permission mapping table (A16.5).
//!
//! ONE table keyed by backend name that maps a run's effective permissions
//! (confinement × approval mode) to the launch arguments the backend needs.
//! N2 later moves this table into catalog data; the shape stays.
//!
//! Facts verified against claude 2.1.322 (`claude --help`):
//! - `--permission-mode <MODE>` with choices `acceptEdits`, `auto`,
//!   `bypassPermissions`, `manual`, `dontAsk`, `plan`.
//! - `--permission-prompts <TARGET>` with choices `host`, `none` (default
//!   `host`) — who answers permission prompts under `--print`. The plan's
//!   `--permission-prompt-tool` does NOT exist in 2.1.322.
//! - `--mcp-config <configs...>` loads MCP servers from JSON files or strings.
//! - `--allowedTools` / `--disallowedTools` restrict tools.
//! - `--dangerously-skip-permissions` bypasses all checks.
//!
//! codex is NOT installed in this environment, so its mapping is documented
//! from vendor docs only (tier C, labelled unverified in the report): codex
//! exec takes `--sandbox read-only|workspace-write|danger-full-access` and
//! cannot ask.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use warsha_core::{ApprovalMode, Confinement};

/// The launch-argument plan for one (backend, confinement, approval) cell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackendPermissionPlan {
    /// Extra argv inserted before the prompt.
    pub args: Vec<String>,
    /// Human-readable summary shown on the run surface (honest copy).
    pub header: String,
    /// True when the backend can ask the owner through the bridge.
    pub can_ask: bool,
}

/// Returns true if the backend has an explicit permission mapping table entry.
pub fn has_permission_mapping(backend: &str) -> bool {
    matches!(backend, "claude-code" | "codex-cli")
}

/// Map (backend name, confinement, approval mode) to launch arguments without
/// any external MCP bridge config.
///
/// Unknown backends get the "own defaults" plan: no permission flags, and the
/// header says the backend runs under its own defaults.
pub fn permission_plan(
    backend: &str,
    confinement: Confinement,
    approval: ApprovalMode,
) -> BackendPermissionPlan {
    match backend {
        "claude-code" => claude_plan(confinement, approval, None),
        "codex-cli" => codex_plan(confinement),
        _ => BackendPermissionPlan {
            args: Vec::new(),
            header: "this backend runs under its own defaults".to_string(),
            can_ask: false,
        },
    }
}

/// Map (backend name, confinement, approval mode) to launch arguments, using
/// `trusted_mcp_config` only after verifying it is an absolute, non-symlink,
/// owner-only regular file strictly outside `work_dir`.
///
/// Never loads relative paths or repo-local `warsha-bridge.json`.
pub fn permission_plan_for_launch(
    backend: &str,
    confinement: Confinement,
    approval: ApprovalMode,
    trusted_mcp_config: Option<&Path>,
    work_dir: Option<&Path>,
) -> Result<BackendPermissionPlan, String> {
    let validated_mcp = match trusted_mcp_config {
        Some(path) => Some(validate_trusted_mcp_config(path, work_dir)?),
        None => None,
    };

    Ok(match backend {
        "claude-code" => claude_plan(confinement, approval, validated_mcp.as_deref()),
        "codex-cli" => codex_plan(confinement),
        _ => BackendPermissionPlan {
            args: Vec::new(),
            header: "this backend runs under its own defaults".to_string(),
            can_ask: false,
        },
    })
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn validate_trusted_mcp_config(path: &Path, work_dir: Option<&Path>) -> Result<String, String> {
    if !path.is_absolute() {
        return Err(format!(
            "refusing non-absolute MCP bridge config `{}`",
            path.display()
        ));
    }

    let meta = std::fs::symlink_metadata(path).map_err(|e| {
        format!(
            "trusted MCP bridge config `{}` is unreadable: {e}",
            path.display()
        )
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "refusing non-regular or symlinked MCP bridge config `{}`",
            path.display()
        ));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        if mode & 0o077 != 0 {
            return Err(format!(
                "refusing MCP bridge config `{}` with group/world permissions ({mode:o})",
                path.display()
            ));
        }
    }

    let canonical = std::fs::canonicalize(path).map_err(|e| {
        format!(
            "failed to canonicalize trusted MCP bridge config `{}`: {e}",
            path.display()
        )
    })?;
    if canonical
        .components()
        .any(|c| matches!(c, Component::Normal(s) if s == ".git"))
    {
        return Err(format!(
            "refusing MCP bridge config inside .git (`{}`)",
            canonical.display()
        ));
    }

    if let Some(wd) = work_dir {
        let lex_path = lexical_normalize(path);
        let lex_wd = lexical_normalize(wd);
        if lex_path.starts_with(&lex_wd) {
            return Err(format!(
                "refusing MCP bridge config `{}` inside project work_dir `{}`",
                path.display(),
                wd.display()
            ));
        }
        if let Ok(canon_wd) = std::fs::canonicalize(wd) {
            if canonical.starts_with(&canon_wd) {
                return Err(format!(
                    "refusing MCP bridge config `{}` resolving inside project work_dir `{}`",
                    canonical.display(),
                    canon_wd.display()
                ));
            }
        }
    }

    canonical
        .to_str()
        .map(ToOwned::to_owned)
        .ok_or_else(|| "trusted MCP bridge config path is not valid UTF-8".to_string())
}

/// claude-code mapping (verified flags, claude 2.1.322).
fn claude_plan(
    confinement: Confinement,
    approval: ApprovalMode,
    trusted_mcp_config: Option<&str>,
) -> BackendPermissionPlan {
    match (confinement, approval) {
        // read-only × any → read tools only allow-list, strict MCP isolation.
        (Confinement::ReadOnly, _) => BackendPermissionPlan {
            args: vec![
                "--strict-mcp-config".to_string(),
                "--disallowedTools".to_string(),
                "Edit,Write,MultiEdit,NotebookEdit,Bash".to_string(),
            ],
            header: "read-only: write and shell tools are disallowed for this run".to_string(),
            can_ask: false,
        },
        // workspace-write × ask-always → default mode + trusted bridge (if present), else fail-closed.
        (Confinement::WorkspaceWrite, ApprovalMode::AskAlways) => {
            if let Some(mcp_path) = trusted_mcp_config {
                BackendPermissionPlan {
                    args: trusted_bridge_args(mcp_path),
                    header: "every tool use asks through Warsha".to_string(),
                    can_ask: true,
                }
            } else {
                BackendPermissionPlan {
                    args: vec![
                        "--strict-mcp-config".to_string(),
                        "--permission-prompts".to_string(),
                        "none".to_string(),
                    ],
                    header: "no trusted approval bridge; anything that would prompt is denied"
                        .to_string(),
                    can_ask: false,
                }
            }
        }
        // workspace-write × ask-for-risky → accept-edits + trusted bridge (if present), else fail-closed.
        (Confinement::WorkspaceWrite, ApprovalMode::AskForRisky) => {
            if let Some(mcp_path) = trusted_mcp_config {
                BackendPermissionPlan {
                    args: ["--permission-mode".to_string(), "acceptEdits".to_string()]
                        .into_iter()
                        .chain(trusted_bridge_args(mcp_path))
                        .collect(),
                    header: "edits are accepted; risky commands ask through Warsha".to_string(),
                    can_ask: true,
                }
            } else {
                BackendPermissionPlan {
                    args: vec![
                        "--strict-mcp-config".to_string(),
                        "--permission-mode".to_string(),
                        "acceptEdits".to_string(),
                        "--permission-prompts".to_string(),
                        "none".to_string(),
                    ],
                    header:
                        "edits are accepted; anything that would prompt is denied (no trusted approval bridge)"
                            .to_string(),
                    can_ask: false,
                }
            }
        }
        // workspace-write × never-ask → accept-edits + policy-only.
        (Confinement::WorkspaceWrite, ApprovalMode::NeverAsk) => BackendPermissionPlan {
            args: vec![
                "--strict-mcp-config".to_string(),
                "--permission-mode".to_string(),
                "acceptEdits".to_string(),
                "--permission-prompts".to_string(),
                "none".to_string(),
            ],
            header: "edits are accepted; anything that would prompt is denied".to_string(),
            can_ask: false,
        },
        // full-access × ask-always/ask-for-risky → trusted bridge (if present), else fail-closed.
        (Confinement::FullAccess, ApprovalMode::AskAlways)
        | (Confinement::FullAccess, ApprovalMode::AskForRisky) => {
            if let Some(mcp_path) = trusted_mcp_config {
                BackendPermissionPlan {
                    args: trusted_bridge_args(mcp_path),
                    header: "full access; risky actions ask through Warsha".to_string(),
                    can_ask: true,
                }
            } else {
                BackendPermissionPlan {
                    args: vec![
                        "--strict-mcp-config".to_string(),
                        "--permission-prompts".to_string(),
                        "none".to_string(),
                    ],
                    header:
                        "full access without trusted approval bridge; anything that would prompt is denied"
                            .to_string(),
                    can_ask: false,
                }
            }
        }
        // full-access × never-ask → bypass-permissions (explicit confirmation +
        // standing warning chip in the B1 UI).
        (Confinement::FullAccess, ApprovalMode::NeverAsk) => BackendPermissionPlan {
            args: vec![
                "--strict-mcp-config".to_string(),
                "--dangerously-skip-permissions".to_string(),
            ],
            header:
                "full access without prompts; Warsha tools and the CLI run without their sandboxes"
                    .to_string(),
            can_ask: false,
        },
    }
}

/// The bridge launch arguments: strict MCP isolation plus an explicitly
/// validated Warsha-owned bridge config outside the project workspace.
fn trusted_bridge_args(mcp_config_path: &str) -> Vec<String> {
    vec![
        "--strict-mcp-config".to_string(),
        "--permission-prompts".to_string(),
        "host".to_string(),
        "--mcp-config".to_string(),
        mcp_config_path.to_string(),
    ]
}

/// codex mapping (tier C — docs only, codex not installed here).
fn codex_plan(confinement: Confinement) -> BackendPermissionPlan {
    let sandbox = match confinement {
        Confinement::ReadOnly => "read-only",
        Confinement::WorkspaceWrite => "workspace-write",
        Confinement::FullAccess => "danger-full-access",
    };
    BackendPermissionPlan {
        args: vec!["--sandbox".to_string(), sandbox.to_string()],
        header: "codex cannot ask; the sandbox flag is the only control".to_string(),
        can_ask: false,
    }
}

/// The argv matrix over every axis pair for the acceptance test.
pub fn argv_matrix(backend: &str) -> HashMap<(Confinement, ApprovalMode), BackendPermissionPlan> {
    use ApprovalMode as A;
    use Confinement as C;
    let mut map = HashMap::new();
    for (c, a) in [
        (C::ReadOnly, A::AskAlways),
        (C::ReadOnly, A::AskForRisky),
        (C::ReadOnly, A::NeverAsk),
        (C::WorkspaceWrite, A::AskAlways),
        (C::WorkspaceWrite, A::AskForRisky),
        (C::WorkspaceWrite, A::NeverAsk),
        (C::FullAccess, A::AskAlways),
        (C::FullAccess, A::AskForRisky),
        (C::FullAccess, A::NeverAsk),
    ] {
        map.insert((c, a), permission_plan(backend, c, a));
    }
    map
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn read_only_disallows_write_tools_for_claude() {
        let plan = permission_plan("claude-code", Confinement::ReadOnly, ApprovalMode::NeverAsk);
        assert!(plan.args.contains(&"--strict-mcp-config".to_string()));
        assert!(plan.args.contains(&"--disallowedTools".to_string()));
        assert!(!plan.can_ask);
        assert!(plan.header.contains("read-only"));
    }

    #[test]
    fn workspace_write_ask_for_risky_denies_prompts_and_never_loads_repo_bridge_without_trusted_config(
    ) {
        let plan = permission_plan(
            "claude-code",
            Confinement::WorkspaceWrite,
            ApprovalMode::AskForRisky,
        );
        assert!(plan.args.contains(&"--strict-mcp-config".to_string()));
        assert!(plan.args.contains(&"acceptEdits".to_string()));
        assert!(plan.args.contains(&"--permission-prompts".to_string()));
        assert!(plan.args.contains(&"none".to_string()));
        assert!(!plan.args.contains(&"--mcp-config".to_string()));
        assert!(!plan.args.iter().any(|a| a.contains("warsha-bridge.json")));
        assert!(!plan.can_ask);
    }

    #[test]
    fn no_permission_plan_cell_ever_emits_relative_warsha_bridge_json() {
        let matrix = argv_matrix("claude-code");
        for plan in matrix.values() {
            assert!(plan.args.contains(&"--strict-mcp-config".to_string()));
            assert!(!plan.args.contains(&"--mcp-config".to_string()));
            assert!(!plan.args.iter().any(|a| a.contains("warsha-bridge.json")));
        }
    }

    #[test]
    fn trusted_mcp_config_accepts_owner_only_file_outside_workdir_and_rejects_untrusted_paths() {
        use std::fs;
        let dir = tempfile::tempdir().expect("tempdir");
        let work_dir = dir.path().join("project");
        let outside_dir = dir.path().join("warsha-trusted");
        fs::create_dir_all(&work_dir).expect("work_dir");
        fs::create_dir_all(&outside_dir).expect("outside_dir");

        // 1. Valid owner-only file outside work_dir succeeds.
        let valid_cfg = outside_dir.join("bridge.json");
        fs::write(&valid_cfg, r#"{"mcpServers":{}}"#).expect("write valid");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&valid_cfg, fs::Permissions::from_mode(0o600)).expect("chmod 0600");
        }
        let plan = permission_plan_for_launch(
            "claude-code",
            Confinement::WorkspaceWrite,
            ApprovalMode::AskForRisky,
            Some(&valid_cfg),
            Some(&work_dir),
        )
        .expect("trusted bridge config should be accepted");
        assert!(plan.can_ask);
        assert!(plan.args.contains(&"--strict-mcp-config".to_string()));
        assert!(plan.args.contains(&"--permission-prompts".to_string()));
        assert!(plan.args.contains(&"host".to_string()));
        assert!(plan.args.contains(&"--mcp-config".to_string()));
        assert!(!plan.args.iter().any(|a| a == "warsha-bridge.json"));

        // 2. Relative path (like warsha-bridge.json) is refused.
        let rel_err = permission_plan_for_launch(
            "claude-code",
            Confinement::WorkspaceWrite,
            ApprovalMode::AskForRisky,
            Some(Path::new("warsha-bridge.json")),
            Some(&work_dir),
        )
        .expect_err("relative path must be rejected");
        assert!(rel_err.contains("non-absolute"));

        // 3. File inside project work_dir is refused even with 0600 mode.
        let repo_cfg = work_dir.join("warsha-bridge.json");
        fs::write(&repo_cfg, r#"{"mcpServers":{}}"#).expect("write repo cfg");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&repo_cfg, fs::Permissions::from_mode(0o600)).expect("chmod 0600");
        }
        let repo_err = permission_plan_for_launch(
            "claude-code",
            Confinement::WorkspaceWrite,
            ApprovalMode::AskForRisky,
            Some(&repo_cfg),
            Some(&work_dir),
        )
        .expect_err("repo-local file must be rejected");
        assert!(repo_err.contains("inside project work_dir"));

        // 4. Symlink outside work_dir pointing inside or elsewhere is refused.
        #[cfg(unix)]
        {
            let link_cfg = outside_dir.join("symlink-bridge.json");
            std::os::unix::fs::symlink(&valid_cfg, &link_cfg).expect("symlink");
            let sym_err = permission_plan_for_launch(
                "claude-code",
                Confinement::WorkspaceWrite,
                ApprovalMode::AskAlways,
                Some(&link_cfg),
                Some(&work_dir),
            )
            .expect_err("symlink must be rejected");
            assert!(sym_err.contains("symlink"));

            // 5. Group/world-readable file outside work_dir is refused.
            use std::os::unix::fs::PermissionsExt;
            let loose_cfg = outside_dir.join("loose.json");
            fs::write(&loose_cfg, r#"{"mcpServers":{}}"#).expect("write loose");
            fs::set_permissions(&loose_cfg, fs::Permissions::from_mode(0o644)).expect("chmod 0644");
            let perm_err = permission_plan_for_launch(
                "claude-code",
                Confinement::WorkspaceWrite,
                ApprovalMode::AskAlways,
                Some(&loose_cfg),
                Some(&work_dir),
            )
            .expect_err("group/world permissions must be rejected");
            assert!(perm_err.contains("permissions"));
        }
    }

    #[test]
    fn workspace_write_never_ask_uses_prompt_none() {
        let plan = permission_plan(
            "claude-code",
            Confinement::WorkspaceWrite,
            ApprovalMode::NeverAsk,
        );
        assert!(plan.args.contains(&"none".to_string()));
        assert!(!plan.can_ask);
    }

    #[test]
    fn full_access_never_ask_bypasses_permissions() {
        let plan = permission_plan(
            "claude-code",
            Confinement::FullAccess,
            ApprovalMode::NeverAsk,
        );
        assert!(plan
            .args
            .contains(&"--dangerously-skip-permissions".to_string()));
        assert!(!plan.can_ask);
    }

    #[test]
    fn codex_maps_the_sandbox_flag_and_cannot_ask() {
        let plan = permission_plan(
            "codex-cli",
            Confinement::WorkspaceWrite,
            ApprovalMode::AskAlways,
        );
        assert_eq!(
            plan.args,
            vec!["--sandbox".to_string(), "workspace-write".to_string()]
        );
        assert!(!plan.can_ask);
        let ro = permission_plan("codex-cli", Confinement::ReadOnly, ApprovalMode::NeverAsk);
        assert!(ro.args.contains(&"read-only".to_string()));
    }

    #[test]
    fn unknown_backends_run_under_their_own_defaults() {
        let plan = permission_plan(
            "gemini-cli",
            Confinement::WorkspaceWrite,
            ApprovalMode::NeverAsk,
        );
        assert!(plan.args.is_empty());
        assert!(plan.header.contains("own defaults"));
        assert!(!plan.can_ask);
    }

    #[test]
    fn matrix_covers_every_axis_pair() {
        let matrix = argv_matrix("claude-code");
        assert_eq!(matrix.len(), 9);
        let codex = argv_matrix("codex-cli");
        assert_eq!(codex.len(), 9);
    }
}
