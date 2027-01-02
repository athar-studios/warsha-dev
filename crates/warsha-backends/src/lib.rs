//! Warsha Backends — Coding backends: builtin agent, OpenHands, Claude Code, Codex CLI, Gemini CLI, Cursor CLI

pub mod catalog;
#[cfg(any(test, feature = "test-fixtures"))]
pub mod fixture;
pub mod permissions;
#[cfg(any(test, feature = "test-fixtures"))]
pub mod scripted;
pub mod stream;
use async_trait::async_trait;
pub use catalog::CliHealthDiagnostics;
use chrono::Utc;
#[cfg(any(test, feature = "test-fixtures"))]
pub use fixture::{
    fixture_materialize_peak, reset_fixture_materialize_peak, CODING_BACKEND_FIXTURE_ENV,
};
#[cfg(any(test, feature = "test-fixtures"))]
pub use scripted::{reset_scripted_execute_peak, scripted_execute_peak, ScriptedBackend};
use std::collections::HashMap;
use std::io::Write;
use stream::*;
use tokio::io::AsyncBufReadExt;
use warsha_core::{EventKind, Role, Stage};
pub use warsha_pipeline::coding_backend::{
    BackendError, CodingBackend, CodingResult, CodingTask, FileAction, Result, Sandbox, TaskFile,
};

#[derive(Debug, Clone, serde::Deserialize)]
pub(crate) struct CliOutput {
    #[allow(dead_code)]
    pub result: String,
    pub usage: Option<CliUsage>,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub(crate) struct CliUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[allow(dead_code)]
    pub cache_read_tokens: Option<u64>,
    #[allow(dead_code)]
    pub cache_write_tokens: Option<u64>,
    #[allow(dead_code)]
    pub cost_cents: Option<u64>,
}

use which::which;

/// Built-in test backend (minimal implementation for testing)
pub struct BuiltinBackend;

#[async_trait]
impl CodingBackend for BuiltinBackend {
    fn name(&self) -> &str {
        "builtin"
    }

    fn is_available(&self) -> bool {
        true
    }

    async fn execute(&self, task: CodingTask, sandbox: &Sandbox) -> Result<CodingResult> {
        // Test-only materialize path (R-F3e): absent from production builds.
        #[cfg(any(test, feature = "test-fixtures"))]
        if fixture::fixture_materialize() {
            return fixture::materialize_declared_files(&task, sandbox).await;
        }
        let session_id = sandbox.session_id.unwrap_or_default();
        if let Some(sender) = &sandbox.event_sender {
            let start_event = warsha_core::Event {
                id: ulid::Ulid::new(),
                run_id: task.run_id,
                stage: Stage::Code,
                role: Some(Role::Coder),
                kind: EventKind::SessionStarted,
                payload: serde_json::json!({
                    "session_id": session_id.to_string(),
                    "backend": "builtin",
                    "note": "no live telemetry for this backend",
                }),
                cost_cents: None,
                tokens: None,
                created_at: Utc::now(),
                device_id: None,
            };
            let _ = sender.send(start_event);

            let end_event = warsha_core::Event {
                id: ulid::Ulid::new(),
                run_id: task.run_id,
                stage: Stage::Code,
                role: Some(Role::Coder),
                kind: EventKind::SessionEnded,
                payload: serde_json::json!({
                    "session_id": session_id.to_string(),
                    "status": "done",
                    "note": "no live telemetry for this backend",
                }),
                cost_cents: None,
                tokens: None,
                created_at: Utc::now(),
                device_id: None,
            };
            let _ = sender.send(end_event);
        }

        // Minimal implementation - just return success with no changes.
        // The test-only fixture switch above is the only path that writes.
        Ok(CodingResult {
            task_id: task.id,
            success: true,
            diff: None,
            files_changed: vec![],
            usage: None,
            error: None,
            duration_ms: 0,
        })
    }
}

/// CLI backend base - runs a command
pub struct CliBackend {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env_vars: HashMap<String, String>,
    pub permission_mapping: Option<String>,
    pub output_format: String,
}

/// The wall-clock bound a coding CLI gets before the backend gives up.
pub const DEFAULT_CODING_CLI_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30 * 60);

impl CliBackend {
    pub fn new(name: &str, command: &str, args: Vec<String>) -> Self {
        let format = match name {
            "claude-code" => "stream-json",
            "codex-cli" => "jsonl",
            "opencode" => "jsonl",
            _ => "plain",
        };
        Self {
            name: name.to_string(),
            command: command.to_string(),
            args,
            env_vars: HashMap::new(),
            permission_mapping: None,
            output_format: format.to_string(),
        }
    }

    pub fn from_catalog_entry(entry: &catalog::CatalogEntry) -> Self {
        let mut b = Self::new(&entry.name, &entry.command, entry.args_before_prompt());
        b.output_format = entry.output_format.to_string();
        b.permission_mapping = entry.permission_mapping.clone();
        b
    }

    pub fn from_custom_definition(def: &warsha_core::config::CustomBackendDefinition) -> Self {
        let mut env_vars = HashMap::new();
        for key in &def.env_names {
            if let Ok(val) = std::env::var(key) {
                env_vars.insert(key.clone(), val);
            }
        }
        Self {
            name: def.name.clone(),
            command: def.executable.clone(),
            args: def.args_template.clone(),
            env_vars,
            permission_mapping: def.permission_mapping.clone(),
            output_format: def.output_format.clone(),
        }
    }

    pub fn check_installed(&self) -> bool {
        which(&self.command).is_ok()
    }

    pub async fn check_health(
        &self,
        timeout: std::time::Duration,
    ) -> catalog::CliHealthDiagnostics {
        catalog::check_cli_health(&self.name, &self.command, timeout).await
    }

    /// The prompt handed to the coding CLI: the task, its files and its context.
    fn task_prompt(task: &CodingTask) -> String {
        let mut prompt = format!("{}\n\n{}", task.title.trim(), task.description.trim());
        if !task.files.is_empty() {
            prompt.push_str("\n\nFiles:\n");
            for file in &task.files {
                prompt.push_str(&format!("- {} ({:?})\n", file.path, file.action));
            }
        }
        for (key, value) in &task.context {
            prompt.push_str(&format!("- {key}: {value}\n"));
        }
        prompt.trim().to_string()
    }
}

#[async_trait]
impl CodingBackend for CliBackend {
    fn name(&self) -> &str {
        &self.name
    }

    fn is_available(&self) -> bool {
        self.check_installed()
    }

    fn has_permission_mapping(&self) -> bool {
        let target = self.permission_mapping.as_deref().unwrap_or(&self.name);
        permissions::has_permission_mapping(target)
    }

    /// Runs the CLI once; for `opencode` a transient cold-start failure that
    /// left the workspace untouched is retried (see [`is_transient_cold_start`]).
    /// Every other outcome is returned exactly as the single attempt produced it.
    async fn execute(&self, task: CodingTask, sandbox: &Sandbox) -> Result<CodingResult> {
        let mut attempt: u32 = 1;
        loop {
            match self.execute_once(task.clone(), sandbox).await {
                Err(err)
                    if attempt < COLD_START_MAX_ATTEMPTS
                        && is_transient_cold_start(&self.name, &err) =>
                {
                    // Conservative: any captured change means the CLI did real
                    // work before failing, so the error is final.
                    let (_, files_changed) = capture_changes(&sandbox.work_dir).await;
                    if !files_changed.is_empty() {
                        return Err(err);
                    }
                    tokio::time::sleep(cold_start_backoff(attempt, task.id)).await;
                    attempt += 1;
                }
                other => return other,
            }
        }
    }
}

/// Daemon/provider/VCS credential env vars stripped from coding-CLI child
/// processes unless explicitly injected via backend or sandbox config (L-7).
const DAEMON_SECRET_ENV_VARS: &[&str] = &[
    "WARSHA_OWNER_TOKEN",
    "WARSHA_AUTH_TOKEN",
    "WARSHA_ADMIN_TOKEN",
    "WARSHA_BOOTSTRAP_ADMIN_TOKEN",
    "WARSHA_RELAY_TOKEN",
    "WARSHA_LLM_API_KEY",
    "GITHUB_TOKEN",
    "GH_TOKEN",
];

fn strip_daemon_secret_env(cmd: &mut tokio::process::Command) {
    for var in DAEMON_SECRET_ENV_VARS {
        cmd.env_remove(var);
    }
}

/// Total attempts (first run included) for a transient `opencode` cold start.
const COLD_START_MAX_ATTEMPTS: u32 = 3;

/// Backoff before retry `attempt + 1`: 400ms * attempt plus a 0..250ms jitter
/// derived from the task id, so lanes that collided do not collide again.
fn cold_start_backoff(attempt: u32, task_id: ulid::Ulid) -> std::time::Duration {
    let jitter_ms = (task_id.0 % 250) as u64;
    std::time::Duration::from_millis(400 * u64::from(attempt) + jitter_ms)
}

/// True only for the OpenCode first-run race where several processes create its
/// SQLite schema at once: the loser exits at once with `table account_state
/// already exists` and/or `Standalone server exited before reporting readiness`.
/// Timeouts, owner stops, missing installs, sandbox errors and every other
/// failure are not transient.
fn is_transient_cold_start(backend_name: &str, err: &BackendError) -> bool {
    if backend_name != "opencode" {
        return false;
    }
    let BackendError::ExecutionFailed(detail) = err else {
        return false;
    };
    detail.contains("exited before reporting readiness")
        || (detail.contains("already exists")
            && (detail.contains("account_state") || detail.contains("CREATE TABLE")))
}

impl CliBackend {
    async fn execute_once(&self, task: CodingTask, sandbox: &Sandbox) -> Result<CodingResult> {
        if !self.is_available() {
            return Err(BackendError::NotInstalled(format!(
                "{} not found in PATH",
                self.command
            )));
        }

        let session_id = sandbox.session_id.unwrap_or_default();
        let live_sessions = sandbox.live_sessions.clone();

        let start = std::time::Instant::now();
        let prompt = Self::task_prompt(&task);

        let mut cmd = tokio::process::Command::new(&self.command);
        let is_streaming = matches!(self.output_format.as_str(), "stream-json" | "jsonl")
            || matches!(self.name.as_str(), "claude-code" | "codex-cli" | "opencode");

        // Add streaming flags if missing
        let mut args = self.args.clone();
        if is_streaming {
            if self.name == "claude-code" {
                if !args.contains(&"--output-format=stream-json".to_string()) {
                    args.extend([
                        "--output-format=stream-json".to_string(),
                        "--verbose".to_string(),
                    ]);
                }
            } else if self.name == "codex-cli" && !args.contains(&"--json".to_string()) {
                args.push("--json".to_string());
            } else if self.name == "opencode" && !args.contains(&"--format".to_string()) {
                args.extend(["--format".to_string(), "json".to_string()]);
            }
        }

        // B2 + N2: the CLI stage is launched to match the run's confinement and
        // approval mode — the mapping table (permissions.rs) turns the run's
        // policy into backend launch args and an honest header. An engine with
        // no mapping is refused under read-only confinement unless the B2
        // tree-hash backstop is active.
        let perm_target = self.permission_mapping.as_deref().unwrap_or(&self.name);
        let mut perm_args = Vec::new();
        if let (Some(confinement), Some(approval)) = (
            task.context.get("confinement"),
            task.context.get("approval_mode"),
        ) {
            let parsed_confinement: warsha_core::Confinement = confinement
                .parse()
                .map_err(|e: String| BackendError::Other(e))?;
            let parsed_approval: warsha_core::ApprovalMode = approval
                .parse()
                .map_err(|e: String| BackendError::Other(e))?;
            let backstop_active = task
                .context
                .get("read_only_backstop")
                .map(|v| v == "true")
                .unwrap_or(false);
            if parsed_confinement == warsha_core::Confinement::ReadOnly
                && !permissions::has_permission_mapping(perm_target)
                && !backstop_active
            {
                return Err(BackendError::ExecutionFailed(format!(
                    "coding backend `{}` has no permission mapping and cannot be run under read-only confinement without the read-only backstop active",
                    self.name
                )));
            }
            let plan = permissions::permission_plan_for_launch(
                perm_target,
                parsed_confinement,
                parsed_approval,
                sandbox.trusted_mcp_config.as_deref(),
                Some(&sandbox.work_dir),
            )
            .map_err(BackendError::Sandbox)?;
            perm_args = plan.args;
        } else if (perm_target == "claude-code" || self.name == "claude-code")
            && !args.iter().any(|a| a == "--strict-mcp-config")
        {
            perm_args.push("--strict-mcp-config".to_string());
        }

        let has_prompt_placeholder = args.iter().any(|a| a.contains("{prompt}"));
        if has_prompt_placeholder {
            let mut final_args = Vec::new();
            for arg in args {
                if arg.contains("{prompt}") {
                    final_args.extend(perm_args.clone());
                    final_args.push(arg.replace("{prompt}", &prompt));
                } else {
                    final_args.push(arg);
                }
            }
            args = final_args;
            cmd.args(&args);
        } else {
            args.extend(perm_args);
            cmd.args(&args);
            if perm_target == "claude-code" || self.name == "claude-code" {
                cmd.arg("--");
            }
            cmd.arg(&prompt);
        }

        cmd.current_dir(&sandbox.work_dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        strip_daemon_secret_env(&mut cmd);
        for (k, v) in &self.env_vars {
            cmd.env(k, v);
        }
        for (k, v) in &sandbox.env {
            cmd.env(k, v);
        }

        #[cfg(unix)]
        {
            cmd.process_group(0);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| BackendError::ExecutionFailed(e.to_string()))?;
        let pid = child.id();

        let mut stop_rx = if let Some(mgr) = &live_sessions {
            if let Some(pid) = pid {
                mgr.update_pid(session_id, pid).await;
            }
            mgr.register(session_id, task.run_id, pid).await
        } else {
            let (_, rx) = tokio::sync::watch::channel(false);
            rx
        };

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| BackendError::Sandbox("stdout not piped".to_string()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| BackendError::Sandbox("stderr not piped".to_string()))?;

        let mut stdout_reader = tokio::io::BufReader::new(stdout).lines();
        let mut stderr_reader = tokio::io::BufReader::new(stderr).lines();

        let send_event = |kind: EventKind, payload: serde_json::Value| {
            if let Some(sender) = &sandbox.event_sender {
                let event = warsha_core::Event {
                    id: ulid::Ulid::new(),
                    run_id: task.run_id,
                    stage: Stage::Code,
                    role: Some(Role::Coder),
                    kind,
                    payload,
                    cost_cents: None,
                    tokens: None,
                    created_at: Utc::now(),
                    device_id: None,
                };
                let _ = sender.send(event);
            }
        };

        // Emit session started event
        if is_streaming {
            send_event(
                EventKind::SessionStarted,
                serde_json::json!({
                    "session_id": session_id.to_string(),
                    "backend": self.name,
                }),
            );
        } else {
            send_event(
                EventKind::SessionStarted,
                serde_json::json!({
                    "session_id": session_id.to_string(),
                    "backend": self.name,
                    "note": "no live telemetry for this backend",
                }),
            );
        }

        let mut stdout_done = false;
        let mut stderr_done = false;
        let mut usage: Option<warsha_core::TokenUsage> = None;
        let mut session_ended_emitted = false;
        let mut captured_stdout = Vec::new();
        let mut captured_stderr = Vec::new();
        // D-R11-POSTMORTEM-1 / D-R13-CONTAIN-1: a SIGKILL/OOM drops the pipe before the in-memory
        // buffers are assembled. Each line is also appended to disk as it arrives if writable.
        // Log creation failure is non-fatal: fall back to in-memory capture without aborting run.
        let mut cli_log = match open_cli_log(&sandbox.work_dir) {
            Ok(f) => Some(f),
            Err(e) => {
                eprintln!(
                    "warning: could not open CLI log file in {} (proceeding with in-memory capture only): {e}",
                    sandbox.work_dir.display()
                );
                None
            }
        };
        let exit_status;

        let cli_timeout = task
            .context
            .get("coding_cli_timeout_seconds")
            .and_then(|s| s.parse().ok())
            .map(std::time::Duration::from_secs)
            .unwrap_or(DEFAULT_CODING_CLI_TIMEOUT);
        let timeout = tokio::time::sleep(cli_timeout);
        tokio::pin!(timeout);

        let process_line =
            |l: &str, usage: &mut Option<warsha_core::TokenUsage>, ended: &mut bool| {
                let parsed = if self.name == "claude-code" {
                    parse_claude_stream_line(l)
                } else if self.name == "opencode" {
                    parse_opencode_stream_line(l)
                } else {
                    parse_codex_stream_line(l)
                };
                for ev in parsed {
                    match ev {
                        StreamEvent::SessionStarted {
                            cli_session_id,
                            model,
                        } => {
                            let mut p = serde_json::json!({
                                "session_id": session_id.to_string(),
                                "status": "starting",
                            });
                            if let Some(cid) = cli_session_id {
                                p["cli_session_id"] = serde_json::Value::String(cid);
                            }
                            if let Some(m) = model {
                                p["model"] = serde_json::Value::String(m);
                            }
                            send_event(EventKind::SessionStatusChanged, p);
                        }
                        StreamEvent::StatusChanged { status } => {
                            send_event(
                                EventKind::SessionStatusChanged,
                                serde_json::json!({
                                    "session_id": session_id.to_string(),
                                    "status": status,
                                }),
                            );
                        }
                        StreamEvent::ToolStarted { tool, target } => {
                            send_event(
                                EventKind::ToolStarted,
                                serde_json::json!({
                                    "session_id": session_id.to_string(),
                                    "tool": tool,
                                    "target": target,
                                }),
                            );
                        }
                        StreamEvent::ToolFinished {
                            tool,
                            target,
                            duration_ms,
                            status,
                        } => {
                            let mut p = serde_json::json!({
                                "session_id": session_id.to_string(),
                                "tool": tool,
                                "target": target,
                                "status": status,
                            });
                            if let Some(d) = duration_ms {
                                p["duration_ms"] = serde_json::Value::from(d);
                            }
                            send_event(EventKind::ToolFinished, p);
                        }
                        StreamEvent::FileTouched { path, action } => {
                            send_event(
                                EventKind::FileTouched,
                                serde_json::json!({
                                    "session_id": session_id.to_string(),
                                    "path": path,
                                    "action": action,
                                }),
                            );
                        }
                        StreamEvent::SessionEnded {
                            status,
                            duration_ms,
                            usage: stream_usage,
                        } => {
                            if let Some(u) = &stream_usage {
                                *usage = Some(u.clone());
                            }
                            *ended = true;
                            let mut p = serde_json::json!({
                                "session_id": session_id.to_string(),
                                "status": status,
                            });
                            if let Some(d) = duration_ms {
                                p["duration_ms"] = serde_json::Value::from(d);
                            }
                            if let Some(u) = &stream_usage {
                                let estimated = u.cost_cents.is_none() || u.cost_cents == Some(0);
                                p["usage"] = serde_json::json!({
                                    "input": u.input,
                                    "output": u.output,
                                    "total": u.total,
                                    "cost_cents": u.cost_cents,
                                    "estimated": estimated,
                                });
                                p["usage_estimated"] = serde_json::Value::Bool(estimated);
                            }
                            send_event(EventKind::SessionEnded, p);
                        }
                    }
                }
            };

        loop {
            tokio::select! {
                line = stdout_reader.next_line(), if !stdout_done => {
                    match line {
                        Ok(Some(l)) => {
                            if let Some(mgr) = &live_sessions {
                                mgr.push_tail_line(session_id, &l).await;
                            }
                            if is_streaming {
                                process_line(&l, &mut usage, &mut session_ended_emitted);
                            }
                            append_cli_log_line(&mut cli_log, "stdout", &l);
                            captured_stdout.push(l);
                        }
                        Ok(None) | Err(_) => {
                            stdout_done = true;
                        }
                    }
                }
                line = stderr_reader.next_line(), if !stderr_done => {
                    match line {
                        Ok(Some(l)) => {
                            if let Some(mgr) = &live_sessions {
                                mgr.push_tail_line(session_id, &l).await;
                            }
                            append_cli_log_line(&mut cli_log, "stderr", &l);
                            captured_stderr.push(l);
                        }
                        Ok(None) | Err(_) => {
                            stderr_done = true;
                        }
                    }
                }
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        if let Some(mgr) = &live_sessions {
                            mgr.unregister(session_id).await;
                        }
                        return Err(BackendError::ExecutionFailed("Stopped by owner".to_string()));
                    }
                }
                _ = &mut timeout => {
                    if let Some(mgr) = &live_sessions {
                        mgr.unregister(session_id).await;
                    }
                    send_event(
                        EventKind::SessionEnded,
                        serde_json::json!({
                            "session_id": session_id.to_string(),
                            "status": "failed",
                            "reason": "timeout",
                        }),
                    );
                    return Err(BackendError::Timeout(format!("{} timed out", self.name)));
                }
                res = child.wait() => {
                    match res {
                        Ok(st) => {
                            exit_status = st;
                            break;
                        }
                        Err(e) => {
                            if let Some(mgr) = &live_sessions {
                                mgr.unregister(session_id).await;
                            }
                            return Err(BackendError::ExecutionFailed(e.to_string()));
                        }
                    }
                }
            }
        }

        // Drain remaining lines
        while let Ok(Some(l)) = stdout_reader.next_line().await {
            if let Some(mgr) = &live_sessions {
                mgr.push_tail_line(session_id, &l).await;
            }
            if is_streaming {
                process_line(&l, &mut usage, &mut session_ended_emitted);
            }
            append_cli_log_line(&mut cli_log, "stdout", &l);
            captured_stdout.push(l);
        }
        while let Ok(Some(l)) = stderr_reader.next_line().await {
            if let Some(mgr) = &live_sessions {
                mgr.push_tail_line(session_id, &l).await;
            }
            append_cli_log_line(&mut cli_log, "stderr", &l);
            captured_stderr.push(l);
        }

        if let Some(mgr) = &live_sessions {
            mgr.unregister(session_id).await;
        }

        let st = exit_status;

        if !is_streaming {
            send_event(
                EventKind::SessionEnded,
                serde_json::json!({
                    "session_id": session_id.to_string(),
                    "status": if st.success() { "done" } else { "failed" },
                    "note": "no live telemetry for this backend",
                }),
            );
        } else if !session_ended_emitted {
            send_event(
                EventKind::SessionEnded,
                serde_json::json!({
                    "session_id": session_id.to_string(),
                    "status": if st.success() { "done" } else { "failed" },
                }),
            );
        }

        if usage.is_none() {
            let full_stdout = captured_stdout.join("\n");
            if let Ok(cli_out) = serde_json::from_str::<CliOutput>(&full_stdout) {
                usage = Some(warsha_core::TokenUsage {
                    input: cli_out.usage.as_ref().map(|u| u.input_tokens).unwrap_or(0),
                    output: cli_out.usage.as_ref().map(|u| u.output_tokens).unwrap_or(0),
                    total: cli_out
                        .usage
                        .as_ref()
                        .map(|u| u.input_tokens + u.output_tokens)
                        .unwrap_or(0),
                    cost_cents: cli_out.usage.as_ref().and_then(|u| u.cost_cents),
                });
            } else if self.name == "codex-cli" {
                let mut total_input = 0;
                let mut total_output = 0;
                for line in captured_stdout.iter() {
                    if let Ok(line_out) = serde_json::from_str::<serde_json::Value>(line) {
                        if let Some(u) = line_out.get("usage") {
                            total_input +=
                                u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                            total_output +=
                                u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                        }
                    }
                }
                if total_input > 0 || total_output > 0 {
                    usage = Some(warsha_core::TokenUsage {
                        input: total_input,
                        output: total_output,
                        total: total_input + total_output,
                        cost_cents: None,
                    });
                }
            }
        }

        if !st.success() {
            if *stop_rx.borrow() {
                return Err(BackendError::ExecutionFailed(
                    "Stopped by owner".to_string(),
                ));
            }
            let stderr_str = captured_stderr.join("\n").trim().to_string();
            let stdout_str = captured_stdout.join("\n").trim().to_string();
            let detail = if stderr_str.is_empty() {
                stdout_str
            } else {
                stderr_str
            };
            let exit_info = match st.code() {
                Some(code) => format!("exit {code}"),
                None => "terminated by signal".to_string(),
            };
            let is_unwritable = std::fs::metadata(&sandbox.work_dir)
                .map(|m| m.permissions().readonly())
                .unwrap_or(false);
            if is_unwritable {
                let msg = if detail.is_empty() {
                    format!(
                        "work directory is not writable: {} ({exit_info})",
                        sandbox.work_dir.display()
                    )
                } else {
                    format!(
                        "work directory is not writable: {} ({exit_info}): {detail}",
                        sandbox.work_dir.display()
                    )
                };
                return Err(BackendError::Sandbox(msg));
            }
            return Err(BackendError::ExecutionFailed(if detail.is_empty() {
                format!("{} exited with {:?}", self.name, st.code())
            } else {
                detail
            }));
        }

        let duration = start.elapsed().as_millis() as u64;
        let (diff, files_changed) = capture_changes(&sandbox.work_dir).await;

        Ok(CodingResult {
            task_id: task.id,
            success: true,
            diff,
            files_changed,
            usage,
            error: None,
            duration_ms: duration,
        })
    }
}

const WARSHA_MANAGED_MARKER: &str = "# warsha-managed";

/// Check if a line is an exact exclusion entry written by Warsha itself.
fn is_warsha_managed_entry(trimmed: &str) -> bool {
    trimmed == "/.warsha/" || trimmed == "/.warsha"
}

/// Compute updated exclude content if necessary.
/// Preserves EVERY line byte-for-byte unless it is an exact Warsha-managed entry.
/// The Warsha-managed block starts with `# warsha-managed` and contains only the
/// exact entries Warsha writes (`/.warsha/` and `/.warsha`). Any other line
/// (bare `.warsha`, `.warsha/**`, comments, blank lines, or paths like `/.warsha-backup`)
/// deterministically ends the managed block and is preserved.
/// Appends `# warsha-managed`, `/.warsha/`, and `/.warsha` only when absent.
/// Preserves each line's own terminator (\r\n vs \n), including missing trailing newlines.
struct ExcludeClassification {
    lines: Vec<String>,
    has_warsha_block: bool,
    has_anchored_dir: bool,
    has_anchored_file: bool,
}

/// Classify existing lines without changing their bytes or line endings.
fn classify_lines(existing: &str) -> ExcludeClassification {
    let lines: Vec<String> = existing.split_inclusive('\n').map(str::to_string).collect();
    let has_warsha_block = lines
        .iter()
        .any(|line| line.trim() == WARSHA_MANAGED_MARKER);
    let has_anchored_dir = lines.iter().any(|l| {
        let t = l.trim();
        t == "/.warsha/" || t == "/.warsha/**"
    });
    let has_anchored_file = lines.iter().any(|l| {
        let t = l.trim();
        t == "/.warsha"
    });

    ExcludeClassification {
        lines,
        has_warsha_block,
        has_anchored_dir,
        has_anchored_file,
    }
}

/// Repair only the missing entries while retaining every classified user line.
fn repair_block(mut classified: ExcludeClassification, default_nl: &str) -> Option<String> {
    let ExcludeClassification {
        lines: out_lines,
        has_warsha_block,
        has_anchored_dir,
        has_anchored_file,
    } = &mut classified;

    let has_warsha_block = *has_warsha_block;
    let has_anchored_dir = *has_anchored_dir;
    let has_anchored_file = *has_anchored_file;

    if has_anchored_dir && has_anchored_file {
        return None;
    }

    if has_warsha_block {
        if let Some(pos) = out_lines
            .iter()
            .position(|l| l.trim() == WARSHA_MANAGED_MARKER)
        {
            let block_nl = if out_lines[pos].ends_with("\r\n") {
                "\r\n"
            } else {
                default_nl
            };
            let mut insert_pos = pos + 1;
            while insert_pos < out_lines.len()
                && is_warsha_managed_entry(out_lines[insert_pos].trim())
            {
                insert_pos += 1;
            }
            if insert_pos > 0 && !out_lines[insert_pos - 1].ends_with('\n') {
                out_lines[insert_pos - 1].push_str(block_nl);
            }
            if !has_anchored_dir {
                out_lines.insert(insert_pos, format!("/.warsha/{block_nl}"));
                insert_pos += 1;
            }
            if !has_anchored_file {
                out_lines.insert(insert_pos, format!("/.warsha{block_nl}"));
            }
        }
    } else {
        if let Some(last) = out_lines.last_mut() {
            if !last.ends_with('\n') {
                last.push_str(default_nl);
            }
        }
        out_lines.push(format!("{WARSHA_MANAGED_MARKER}{default_nl}"));
        if !has_anchored_dir {
            out_lines.push(format!("/.warsha/{default_nl}"));
        }
        if !has_anchored_file {
            out_lines.push(format!("/.warsha{default_nl}"));
        }
    }

    Some(out_lines.concat())
}

fn compute_updated_exclude(existing: &str) -> Option<String> {
    let classified = classify_lines(existing);
    let default_nl = if existing.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    repair_block(classified, default_nl)
}

/// Ensure `/.warsha/` and `/.warsha` are listed in `.git/info/exclude` if `work_dir`
/// is in a git repository. This keeps `.warsha/cli.log` out of `git status` and
/// `git add` without editing the user's tracked `.gitignore`.
fn ensure_git_exclude(work_dir: &std::path::Path) {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(work_dir)
        .args(["rev-parse", "--git-path", "info/exclude"])
        .output();
    if let Ok(out) = output {
        if out.status.success() {
            let path_str = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !path_str.is_empty() {
                let exclude_path = if std::path::Path::new(&path_str).is_absolute() {
                    std::path::PathBuf::from(path_str)
                } else {
                    work_dir.join(path_str)
                };
                if let Some(parent) = exclude_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let bytes = match std::fs::read(&exclude_path) {
                    Ok(b) => b,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
                    Err(e) => {
                        eprintln!(
                            "warning: failed to read .warsha exclusion from {}: {e}",
                            exclude_path.display()
                        );
                        return;
                    }
                };
                let existing = match std::str::from_utf8(&bytes) {
                    Ok(s) => s,
                    Err(e) => {
                        eprintln!(
                            "warning: failed to parse .warsha exclusion from {}: {e}",
                            exclude_path.display()
                        );
                        return;
                    }
                };
                if let Some(new_content) = compute_updated_exclude(existing) {
                    let parent = exclude_path
                        .parent()
                        .unwrap_or_else(|| std::path::Path::new("."));
                    let tmp_path = parent.join(format!(
                        ".exclude.tmp.{}.{}",
                        std::process::id(),
                        ulid::Ulid::new()
                    ));
                    let write_atomic = || -> std::io::Result<()> {
                        use std::io::Write;
                        let mut f = std::fs::OpenOptions::new()
                            .write(true)
                            .create(true)
                            .truncate(true)
                            .open(&tmp_path)?;
                        f.write_all(new_content.as_bytes())?;
                        f.sync_all()?;
                        drop(f);
                        std::fs::rename(&tmp_path, &exclude_path)?;
                        Ok(())
                    };
                    if let Err(e) = write_atomic() {
                        let _ = std::fs::remove_file(&tmp_path);
                        eprintln!(
                            "warning: failed to write .warsha exclusion to {}: {e}",
                            exclude_path.display()
                        );
                    }
                }
            }
        }
    }
}

/// `<work_dir>/.warsha/cli.log`, created on demand. Lines are appended as the
/// child emits them so a SIGKILL/OOM still leaves a partial log on disk.
fn open_cli_log(work_dir: &std::path::Path) -> Result<std::fs::File> {
    if !work_dir.exists() {
        return Err(BackendError::Sandbox(format!(
            "work directory does not exist: {}",
            work_dir.display()
        )));
    }
    if let Ok(meta) = std::fs::metadata(work_dir) {
        if meta.permissions().readonly() {
            return Err(BackendError::Sandbox(format!(
                "work directory is not writable: {}",
                work_dir.display()
            )));
        }
    }

    ensure_git_exclude(work_dir);

    let dir = work_dir.join(".warsha");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            return Err(BackendError::Sandbox(format!(
                "work directory is not writable: {}",
                work_dir.display()
            )));
        }
        return Err(BackendError::Sandbox(format!(
            "failed to create {}: {e}",
            dir.display()
        )));
    }
    let path = dir.join("cli.log");
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                BackendError::Sandbox(format!(
                    "work directory is not writable: {}",
                    work_dir.display()
                ))
            } else {
                BackendError::Sandbox(format!("failed to open {}: {e}", path.display()))
            }
        })
}

pub use warsha_core::is_warsha_internal_path;

/// Append one already-captured line and flush it. The line text is the child's
/// own stdout/stderr; secret values are not added here. Mid-run log write errors
/// do not abort the run.
fn append_cli_log_line(log: &mut Option<std::fs::File>, stream: &str, line: &str) {
    if let Some(log) = log.as_mut() {
        let _ = writeln!(log, "{stream}: {line}").and_then(|_| log.flush());
    }
}

/// The diff and changed paths a run left in `work_dir`, or an empty pair when it
/// is not a git repository. Read-only: it never stages, commits or cleans.
///
/// `git diff HEAD` omits untracked files. Those are appended with
/// `git diff --no-index -- /dev/null <path>`, which does not write the index.
/// `git add -N` is not used: intent-to-add stages the path.
async fn capture_changes(work_dir: &std::path::Path) -> (Option<String>, Vec<String>) {
    let status = tokio::process::Command::new("git")
        .arg("-C")
        .arg(work_dir)
        .args(["status", "--porcelain", "-u"])
        .output()
        .await;
    let tracked = tokio::process::Command::new("git")
        .arg("-C")
        .arg(work_dir)
        .args([
            "diff",
            "HEAD",
            "--",
            ".",
            ":(exclude,top).warsha",
            ":(exclude,top).warsha/**",
        ])
        .output()
        .await;

    let mut files = Vec::new();
    let mut untracked = Vec::new();
    if let Ok(output) = status {
        if output.status.success() {
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                if let Some(path) = line.get(3..) {
                    let path = path.trim().trim_matches('"');
                    if !path.is_empty() && !is_warsha_internal_path(path) {
                        // A trailing slash is an untracked directory. `-u` lists
                        // the files inside it; do not diff the directory itself.
                        if line.starts_with("??") && !path.ends_with('/') {
                            untracked.push(path.to_string());
                        }
                        files.push(path.to_string());
                    }
                }
            }
        }
    }
    let mut diff = String::new();
    if let Ok(output) = tracked {
        if output.status.success() {
            diff = String::from_utf8_lossy(&output.stdout).into_owned();
        }
    }
    for path in &untracked {
        if let Some(piece) = untracked_file_diff(work_dir, path).await {
            if !diff.is_empty() && !diff.ends_with('\n') {
                diff.push('\n');
            }
            diff.push_str(&piece);
        }
    }
    let diff = Some(diff).filter(|text| !text.trim().is_empty());
    (diff, files)
}

/// Unified diff of one untracked file against `/dev/null`.
///
/// `git diff --no-index` exits 1 when the paths differ. That is a diff, not a
/// failure, and it does not stage the file. Any other exit is treated as "no
/// diff", matching the best-effort capture of `git diff HEAD`.
async fn untracked_file_diff(work_dir: &std::path::Path, path: &str) -> Option<String> {
    let output = tokio::process::Command::new("git")
        .arg("-C")
        .arg(work_dir)
        .args(["diff", "--no-index", "--no-ext-diff", "--"])
        .arg("/dev/null")
        .arg(path)
        .output()
        .await
        .ok()?;
    match output.status.code() {
        Some(0) | Some(1) => {}
        _ => return None,
    }
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Factory for creating backends
pub struct BackendFactory;

impl BackendFactory {
    pub fn builtin() -> Box<dyn CodingBackend> {
        Box::new(BuiltinBackend)
    }

    pub fn claude_code() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("claude-code") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new(
                "claude-code",
                "claude",
                vec!["-p".to_string()],
            ))
        }
    }

    pub fn codex_cli() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("codex-cli") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new(
                "codex-cli",
                "codex",
                vec!["exec".to_string(), "--json".to_string()],
            ))
        }
    }

    pub fn gemini_cli() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("gemini-cli") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new("gemini-cli", "gemini", vec![]))
        }
    }

    pub fn cursor_cli() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("cursor-cli") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new(
                "cursor-cli",
                "cursor",
                vec!["--cli".to_string()],
            ))
        }
    }

    pub fn opencode() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("opencode") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new(
                "opencode",
                "opencode",
                vec!["run".to_string()],
            ))
        }
    }

    pub fn openhands() -> Box<dyn CodingBackend> {
        if let Some(entry) = catalog::EngineCatalog::builtin().get("openhands") {
            Box::new(CliBackend::from_catalog_entry(entry))
        } else {
            Box::new(CliBackend::new("openhands", "openhands", vec![]))
        }
    }

    /// Build a backend from an entry in the engine catalog by name.
    pub fn from_catalog(name: &str) -> Option<Box<dyn CodingBackend>> {
        let entry = catalog::EngineCatalog::builtin().get(name)?;
        Some(Box::new(CliBackend::from_catalog_entry(entry)))
    }

    /// Check if the backend name is recognized by the factory or catalog.
    pub fn is_known(name: &str) -> bool {
        let name = name.trim();
        name == "builtin" || catalog::EngineCatalog::builtin().is_known(name)
    }

    /// Every backend in the embedded catalog plus `builtin`.
    pub fn all_catalog() -> Vec<Box<dyn CodingBackend>> {
        let mut out = vec![Self::builtin()];
        for entry in catalog::EngineCatalog::builtin().entries() {
            out.push(Box::new(CliBackend::from_catalog_entry(entry)));
        }
        out
    }

    /// Every backend the factory can build, in inventory order.
    pub fn all() -> Vec<Box<dyn CodingBackend>> {
        vec![
            Self::builtin(),
            Self::claude_code(),
            Self::codex_cli(),
            Self::gemini_cli(),
            Self::cursor_cli(),
            Self::opencode(),
            Self::openhands(),
        ]
    }

    /// The backend a selection names, or `None` when no backend carries that name.
    ///
    /// The backend is returned even when it is not installed: the caller that
    /// selected it has to report an absent CLI instead of silently falling back to
    /// another way of running the stage.
    pub fn named(name: &str) -> Option<Box<dyn CodingBackend>> {
        let name = name.trim();
        if name.is_empty() {
            return None;
        }
        Self::all()
            .into_iter()
            .find(|backend| backend.name() == name)
            .or_else(|| Self::from_catalog(name))
    }

    /// The backend [`CODING_BACKEND_ENV`] names, when the variable is set.
    ///
    /// Unset — the default — leaves the Code stage on the routed provider. The
    /// selection is a wiring-side concern: the pipeline receives the resolved
    /// backend through its constructor and never reads the environment itself.
    pub fn from_env() -> Option<Box<dyn CodingBackend>> {
        let name = std::env::var(CODING_BACKEND_ENV).ok()?;
        Self::named(&name)
    }

    /// Read [`CODING_BACKEND_ENV`]. If set to an unknown backend name, return `Err(unknown_name)`
    /// so the daemon fails named at startup instead of silently falling back to routed provider (A16.11).
    pub fn from_env_validated() -> std::result::Result<Option<Box<dyn CodingBackend>>, String> {
        let Ok(name) = std::env::var(CODING_BACKEND_ENV) else {
            return Ok(None);
        };
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        match Self::named(trimmed) {
            Some(backend) => Ok(Some(backend)),
            None => Err(trimmed.to_string()),
        }
    }

    pub fn all_available() -> Vec<Box<dyn CodingBackend>> {
        Self::all()
            .into_iter()
            .filter(|b| b.is_available())
            .collect()
    }
}

/// The environment variable that names the coding CLI the Code stage runs through.
///
/// Unset — the default — leaves the Code stage on the routed provider. A name is
/// one [`BackendFactory`] knows, e.g. `claude-code` or `codex-cli`.
pub const CODING_BACKEND_ENV: &str = "WARSHA_CODING_BACKEND";

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    mod cli_parsing;
    mod streaming_acceptance;
    use super::*;
    use std::path::PathBuf;
    use ulid::Ulid;
    use warsha_core::RunId;

    #[tokio::test]
    async fn test_builtin_backend() {
        let backend = BuiltinBackend;
        assert!(backend.is_available());
        assert_eq!(backend.name(), "builtin");

        let task = CodingTask {
            id: Ulid::new(),
            worktree_path: None,
            run_id: RunId::new(),
            title: "Test".to_string(),
            description: "Test task".to_string(),
            repo_path: PathBuf::from("/tmp"),
            branch_name: "test".to_string(),
            base_branch: "main".to_string(),
            files: vec![],
            context: HashMap::new(),
        };

        let sandbox = Sandbox::new(PathBuf::from("/tmp"));
        let result = backend.execute(task, &sandbox).await.unwrap();
        assert!(result.success);
    }

    /// OpenCode cold-start race: classification and bounded retry.
    mod cold_start {
        use super::*;

        fn failed(detail: &str) -> BackendError {
            BackendError::ExecutionFailed(detail.to_string())
        }

        const READINESS: &str =
            "run could not resolve its server: Error: Standalone server exited before reporting readiness";
        const SCHEMA: &str = "EffectDrizzleQueryError: CREATE TABLE account_state (id text) SQLiteError: table account_state already exists";

        #[test]
        fn the_two_evidence_failures_are_transient_for_opencode() {
            assert!(is_transient_cold_start("opencode", &failed(READINESS)));
            assert!(is_transient_cold_start("opencode", &failed(SCHEMA)));
            assert!(is_transient_cold_start(
                "opencode",
                &failed("SQLiteError: table foo already exists in CREATE TABLE foo")
            ));
        }

        #[test]
        fn everything_else_is_not_transient() {
            assert!(!is_transient_cold_start("claude-code", &failed(READINESS)));
            assert!(!is_transient_cold_start("codex-cli", &failed(SCHEMA)));
            assert!(!is_transient_cold_start(
                "opencode",
                &BackendError::Timeout(READINESS.to_string())
            ));
            assert!(!is_transient_cold_start(
                "opencode",
                &BackendError::Sandbox(READINESS.to_string())
            ));
            assert!(!is_transient_cold_start(
                "opencode",
                &BackendError::NotInstalled(READINESS.to_string())
            ));
            assert!(!is_transient_cold_start(
                "opencode",
                &failed("Stopped by owner")
            ));
            assert!(!is_transient_cold_start(
                "opencode",
                &failed("model quota exceeded")
            ));
            assert!(!is_transient_cold_start(
                "opencode",
                &failed("error: file already exists")
            ));
        }

        #[test]
        fn the_backoff_grows_with_the_attempt_and_stays_bounded() {
            let id = Ulid::new();
            let first = cold_start_backoff(1, id);
            let second = cold_start_backoff(2, id);
            assert!(first >= std::time::Duration::from_millis(400));
            assert!(first < std::time::Duration::from_millis(650));
            assert!(second >= std::time::Duration::from_millis(800));
            assert!(second > first);
        }

        #[cfg(unix)]
        fn script(dir: &std::path::Path, body: &str) -> PathBuf {
            let path = dir.join("opencode-fake.sh");
            std::fs::write(&path, format!("{body}\n")).expect("script written");
            path
        }

        /// A fake `opencode` that counts invocations in `.warsha/count` of its
        /// work dir (an internal path, never reported as a workspace change) and
        /// fails with `fail_msg` while the count is <= `fail_times`.
        #[cfg(unix)]
        fn counting_body(fail_times: u32, fail_msg: &str, extra: &str) -> String {
            format!(
                "mkdir -p .warsha\nn=$(cat .warsha/count 2>/dev/null || echo 0)\nn=$((n+1))\necho $n > .warsha/count\nif [ $n -le {fail_times} ]; then\n{extra}\necho '{fail_msg}' >&2\nexit 1\nfi\necho done"
            )
        }

        #[cfg(unix)]
        fn invocations(work: &std::path::Path) -> u32 {
            std::fs::read_to_string(work.join(".warsha/count"))
                .expect("the fake recorded its count")
                .trim()
                .parse()
                .expect("a number")
        }

        #[cfg(unix)]
        async fn run(
            name: &str,
            body: &str,
            git: bool,
        ) -> (Result<CodingResult>, tempfile::TempDir, tempfile::TempDir) {
            let bin = tempfile::tempdir().expect("bin dir");
            let work = tempfile::tempdir().expect("work dir");
            if git {
                let status = std::process::Command::new("git")
                    .current_dir(work.path())
                    .args(["init", "-q"])
                    .status()
                    .expect("git runs");
                assert!(status.success());
            }
            // Run through `sh <script>` so a parallel test's fork can never make
            // exec of a freshly written file fail with ETXTBSY.
            let cli = script(bin.path(), body);
            let backend = CliBackend::new(
                name,
                "sh",
                vec![cli.to_str().expect("utf8 path").to_string()],
            );
            let sandbox = Sandbox::new(work.path().to_path_buf());
            let task = e4::task("Do work", "Anything");
            let result = backend.execute(task, &sandbox).await;
            (result, bin, work)
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn a_transient_first_failure_is_retried_and_the_second_attempt_wins() {
            let (result, _bin, work) =
                run("opencode", &counting_body(1, READINESS, ""), false).await;
            let result = result.expect("the retry succeeds");
            assert!(result.success);
            assert_eq!(invocations(work.path()), 2);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn the_schema_race_message_is_retried_too() {
            let (result, _bin, work) = run(
                "opencode",
                &counting_body(1, "table account_state already exists", ""),
                false,
            )
            .await;
            assert!(result.expect("the retry succeeds").success);
            assert_eq!(invocations(work.path()), 2);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn a_non_transient_failure_is_not_retried() {
            let (result, _bin, work) = run(
                "opencode",
                &counting_body(9, "model quota exceeded", ""),
                false,
            )
            .await;
            match result {
                Err(BackendError::ExecutionFailed(detail)) => {
                    assert!(detail.contains("model quota exceeded"), "{detail}")
                }
                other => panic!("expected ExecutionFailed, got {other:?}"),
            }
            assert_eq!(invocations(work.path()), 1);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn another_backend_with_the_same_message_is_not_retried() {
            let (result, _bin, work) = run("fake", &counting_body(9, READINESS, ""), false).await;
            assert!(matches!(result, Err(BackendError::ExecutionFailed(_))));
            assert_eq!(invocations(work.path()), 1);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn a_transient_failure_that_changed_the_workspace_is_not_retried() {
            let (result, _bin, work) = run(
                "opencode",
                &counting_body(9, READINESS, "echo partial > partial.txt"),
                true,
            )
            .await;
            assert!(matches!(result, Err(BackendError::ExecutionFailed(_))));
            assert_eq!(invocations(work.path()), 1);
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn three_transient_failures_return_the_error() {
            let (result, _bin, work) =
                run("opencode", &counting_body(9, READINESS, ""), false).await;
            match result {
                Err(BackendError::ExecutionFailed(detail)) => {
                    assert!(
                        detail.contains("exited before reporting readiness"),
                        "{detail}"
                    )
                }
                other => panic!("expected ExecutionFailed, got {other:?}"),
            }
            assert_eq!(invocations(work.path()), 3);
        }
    }

    #[test]
    fn test_cli_backend_check() {
        let backend = CliBackend::new("test", "nonexistent-command-xyz", vec![]);
        assert!(!backend.is_available());
    }

    #[test]
    fn the_inventory_names_every_backend_and_availability_filters_it() {
        let names: Vec<String> = BackendFactory::all()
            .iter()
            .map(|backend| backend.name().to_string())
            .collect();
        assert_eq!(
            names,
            [
                "builtin",
                "claude-code",
                "codex-cli",
                "gemini-cli",
                "cursor-cli",
                "opencode",
                "openhands",
            ]
        );
        assert!(
            BackendFactory::all_available()
                .iter()
                .any(|backend| backend.name() == "builtin"),
            "the always-available builtin backend is not in the available inventory"
        );
    }

    #[test]
    fn a_named_backend_is_returned_even_when_its_cli_is_absent() {
        let backend = BackendFactory::named("claude-code").expect("the inventory names it");
        assert_eq!(backend.name(), "claude-code");
        assert!(BackendFactory::named("no-such-backend").is_none());
        assert!(BackendFactory::named("  ").is_none());
    }

    /// ENGINE E4: the coding CLI really receives the task, and the result is the
    /// change it made (git diff/status), not a `--version` dummy.
    mod e4 {
        use super::*;
        use std::process::Command;

        pub(super) fn task(title: &str, description: &str) -> CodingTask {
            CodingTask {
                id: Ulid::new(),
                worktree_path: None,
                run_id: RunId::new(),
                title: title.to_string(),
                description: description.to_string(),
                repo_path: PathBuf::from("."),
                branch_name: "main".to_string(),
                base_branch: "main".to_string(),
                files: vec![TaskFile {
                    path: "src/lib.rs".to_string(),
                    content: String::new(),
                    action: FileAction::Modify,
                }],
                context: HashMap::from([("project".to_string(), "Shop".to_string())]),
            }
        }

        #[test]
        fn the_prompt_names_the_task_files_and_context() {
            let prompt = CliBackend::task_prompt(&task("Add a page", "Make the page render"));
            assert!(prompt.contains("Add a page"));
            assert!(prompt.contains("Make the page render"));
            assert!(prompt.contains("src/lib.rs"));
            assert!(prompt.contains("project: Shop"));
        }

        #[cfg(unix)]
        fn fake_cli(dir: &std::path::Path, body: &str) -> PathBuf {
            use std::io::Write;
            use std::os::unix::fs::PermissionsExt;
            use std::sync::atomic::{AtomicU64, Ordering};
            static CLI_COUNTER: AtomicU64 = AtomicU64::new(0);
            let id = CLI_COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!("fake-coding-cli-{}-{}", std::process::id(), id));
            // Atomic publish: write to a temp sibling and rename over the
            // final path, so a parallel exec never catches a half-written
            // file and fails with ETXTBSY (os error 26).
            let staging = dir.join(format!(
                ".fake-coding-cli-{}-{}.tmp",
                std::process::id(),
                id
            ));
            {
                let mut file = std::fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&staging)
                    .expect("the fake CLI staging file is opened");
                file.write_all(format!("#!/bin/sh\n{body}\n").as_bytes())
                    .expect("the fake CLI is written");
                file.sync_all().expect("the fake CLI is synced");
                drop(file);
            }
            let mut permissions = std::fs::metadata(&staging)
                .expect("the staging script exists")
                .permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&staging, permissions)
                .expect("the staging script is executable");
            std::fs::rename(&staging, &path).expect("the fake CLI is published");
            path
        }

        #[cfg(unix)]
        fn git_repo(dir: &std::path::Path) {
            for args in [
                vec!["init", "-q"],
                vec!["config", "user.email", "test@example.com"],
                vec!["config", "user.name", "Test"],
                vec!["add", "."],
                vec!["commit", "-qm", "base"],
            ] {
                let status = Command::new("git")
                    .current_dir(dir)
                    .args(&args)
                    .status()
                    .expect("git runs");
                assert!(status.success(), "git {args:?} failed");
            }
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn a_fake_cli_receives_the_prompt_and_its_changes_are_reported() {
            let temp = tempfile::tempdir().expect("a temp dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("a base file");
            git_repo(temp.path());
            let cli = fake_cli(
                temp.path(),
                "printf '%s' \"$*\" > prompt.txt\nprintf 'changed' > base.txt\nprintf 'made' > made.txt",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            // ETXTBSY retry: the fake script is written+chmod'ed just before
            // exec, so a transient write-handle race must not fail the test.
            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend
                    .execute(task("Add a page", "Make the page render"), &sandbox)
                    .await
                {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!("the fake CLI succeeds, got: {e}");
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "the fake CLI succeeds after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });

            assert!(result.success);
            assert!(
                result.files_changed.iter().any(|path| path == "made.txt"),
                "{:?}",
                result.files_changed
            );
            assert!(
                result.files_changed.iter().any(|path| path == "base.txt"),
                "{:?}",
                result.files_changed
            );
            let diff = result.diff.expect("a diff is captured");
            assert!(diff.contains("base.txt"), "{diff}");
            let prompt = std::fs::read_to_string(temp.path().join("prompt.txt"))
                .expect("the prompt is recorded");
            assert!(prompt.contains("Add a page"), "{prompt}");
        }

        /// MISS-4: a SIGKILL drops the child pipe before the in-memory capture is
        /// assembled. Lines printed before the kill must already be on disk.
        #[cfg(unix)]
        #[tokio::test]
        async fn a_killed_cli_keeps_lines_printed_before_the_kill_in_cli_log() {
            let temp = tempfile::tempdir().expect("a temp dir");
            let cli = fake_cli(
                temp.path(),
                "echo 'line-before-kill'\necho 'err-before-kill' >&2\nkill -9 $$",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut last_err = None;
            let mut error = None;
            for _ in 0..10 {
                match backend.execute(task("T", "D"), &sandbox).await {
                    Ok(_) => panic!("the CLI was killed"),
                    Err(BackendError::ExecutionFailed(msg))
                        if msg.contains("Text file busy") || msg.contains("os error 26") =>
                    {
                        last_err = Some(msg);
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        continue;
                    }
                    Err(e) => {
                        error = Some(e);
                        break;
                    }
                }
            }
            let error = error.unwrap_or_else(|| {
                panic!(
                    "the CLI was killed after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });
            assert!(
                matches!(error, BackendError::ExecutionFailed(_)),
                "{error:?}"
            );

            let log = std::fs::read_to_string(temp.path().join(".warsha/cli.log"))
                .expect("the partial cli log survives the kill");
            assert!(
                log.contains("stdout: line-before-kill"),
                "stdout line missing from partial log: {log}"
            );
            assert!(
                log.contains("stderr: err-before-kill"),
                "stderr line missing from partial log: {log}"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn a_failing_cli_is_an_execution_error_with_its_stderr() {
            let temp = tempfile::tempdir().expect("a temp dir");
            let cli = fake_cli(temp.path(), "echo 'boom: cannot proceed' >&2\nexit 3");
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            // ETXTBSY retry: a transient write-handle race surfaces as
            // ExecutionFailed("Text file busy") instead of the expected
            // boom stderr — retry only the busy signature.
            let mut error = None;
            for _ in 0..5 {
                match backend.execute(task("T", "D"), &sandbox).await {
                    Ok(_) => panic!("the CLI failed"),
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                            continue;
                        }
                        error = Some(e);
                        break;
                    }
                }
            }
            let error = error.expect("the CLI failed with boom after ETXTBSY retries");

            assert!(
                matches!(error, BackendError::ExecutionFailed(_)),
                "{error:?}"
            );
            assert!(error.to_string().contains("boom"), "{error}");
        }

        #[tokio::test]
        async fn a_missing_command_is_not_installed() {
            let backend = CliBackend::new("missing", "warsha-no-such-cli-xyz", vec![]);
            let sandbox = Sandbox::new(PathBuf::from("."));

            let error = backend
                .execute(task("T", "D"), &sandbox)
                .await
                .expect_err("the CLI is missing");

            assert!(matches!(error, BackendError::NotInstalled(_)), "{error:?}");
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_opencode_cli_backend_command_args_and_sandbox_execution() {
            let temp = tempfile::tempdir().expect("a temp dir");
            std::fs::write(temp.path().join("base.txt"), "initial").expect("base file");
            git_repo(temp.path());

            // Fake opencode script that records its invocation args, verifies working directory, and modifies a file
            let cli = fake_cli(
                temp.path(),
                "printf '%s\n' \"$@\" > args.txt\npwd > cwd.txt\nprintf 'updated' > base.txt",
            );

            // Construct opencode CLI backend from catalog
            let catalog_entry = catalog::EngineCatalog::builtin()
                .get("opencode")
                .expect("opencode in catalog");
            let mut backend = CliBackend::from_catalog_entry(catalog_entry);
            // Point the command to the fake script
            backend.command = cli.to_str().expect("valid utf8 path").to_string();

            let sandbox = Sandbox::new(temp.path().to_path_buf());
            // ETXTBSY retry: the fake script is written+chmod'ed just before
            // exec, so a transient write-handle race must not fail the test.
            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend
                    .execute(task("Opencode Task", "Implement feature"), &sandbox)
                    .await
                {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!("opencode backend executes, got: {e}");
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "opencode backend executes after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });

            assert!(result.success);
            assert!(result.files_changed.contains(&"base.txt".to_string()));
            let diff = result.diff.expect("changes captured in diff");
            assert!(
                diff.contains("updated"),
                "diff contains modification: {diff}"
            );

            // Verify recorded arguments: must contain `run` and `--format json`
            let args_record =
                std::fs::read_to_string(temp.path().join("args.txt")).expect("args recorded");
            let lines: Vec<&str> = args_record.lines().collect();
            assert!(
                lines.contains(&"run"),
                "args must contain 'run': {args_record}"
            );
            assert!(
                lines.contains(&"--format"),
                "args must contain '--format': {args_record}"
            );
            assert!(
                lines.contains(&"json"),
                "args must contain 'json': {args_record}"
            );

            // Verify execution was in sandbox.work_dir
            let recorded_cwd =
                std::fs::read_to_string(temp.path().join("cwd.txt")).expect("cwd recorded");
            let canonical_temp = temp.path().canonicalize().expect("canonical temp");
            let recorded_path = std::path::PathBuf::from(recorded_cwd.trim())
                .canonicalize()
                .expect("canonical cwd");
            assert_eq!(
                recorded_path, canonical_temp,
                "executed in sandbox.work_dir"
            );
        }
    }

    /// ENGINE E4: the Code stage executes through a selected coding CLI, and the
    /// artifact it records is the change the CLI actually made.
    mod e4_coding_cli {
        use super::e4::task;
        use super::*;
        use chrono::Utc;
        use std::sync::Arc;
        use tokio::sync::RwLock;
        use warsha_core::{EventKind, Project, ProjectId, Role, Run, RunStatus, Stage};
        use warsha_pipeline::settings::{SettingsProvider, SettingsStore};
        use warsha_pipeline::{PipelineEngine, PipelineError};
        use warsha_providers::{MockProvider, ProviderRouter};
        use warsha_store::Store;

        /// Serialises the tests that read or write [`crate::CODING_BACKEND_ENV`].
        static ENV_GUARD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

        /// Puts the coding-backend variable back the way the test found it.
        struct EnvRestore {
            previous: Option<String>,
        }

        impl EnvRestore {
            fn set(value: &str) -> Self {
                let previous = std::env::var(crate::CODING_BACKEND_ENV).ok();
                std::env::set_var(crate::CODING_BACKEND_ENV, value);
                Self { previous }
            }

            fn remove() -> Self {
                let previous = std::env::var(crate::CODING_BACKEND_ENV).ok();
                std::env::remove_var(crate::CODING_BACKEND_ENV);
                Self { previous }
            }
        }

        impl Drop for EnvRestore {
            fn drop(&mut self) {
                match &self.previous {
                    Some(value) => std::env::set_var(crate::CODING_BACKEND_ENV, value),
                    None => std::env::remove_var(crate::CODING_BACKEND_ENV),
                }
            }
        }

        async fn temp_store() -> Arc<Store> {
            let dir = tempfile::tempdir().expect("a temp dir");
            let path = dir.path().join("test.db");
            let store = Store::open_at(path).await.expect("the store opens");
            std::mem::forget(dir);
            Arc::new(store)
        }

        fn setup_providers_with_mock() -> Arc<RwLock<ProviderRouter>> {
            let mut router = ProviderRouter::new();
            let mock = MockProvider::new("test");
            router.register_provider(Box::new(mock));
            Arc::new(RwLock::new(router))
        }

        fn setup_settings() -> Arc<SettingsStore> {
            Arc::new(SettingsStore::new())
        }

        fn coding_project(repo_path: Option<&std::path::Path>) -> Project {
            Project {
                id: ProjectId::new(),
                name: "Coding Project".to_string(),
                description: "A project with code to write".to_string(),
                language: "en".to_string(),
                created_at: Utc::now(),
                updated_at: Utc::now(),
                repo_path: repo_path.map(|path| path.to_string_lossy().into_owned()),
                ..Default::default()
            }
        }

        /// A run sitting at [`Stage::PlanTasks`], so the next advance executes Code.
        async fn run_before_code<S: SettingsProvider>(
            store: &Arc<Store>,
            engine: &PipelineEngine<S>,
            project: &Project,
        ) -> Run {
            store.create_project(project).await.expect("a project");
            let run = engine
                .start_run(project.id, "Build a todo app")
                .await
                .expect("a run starts");
            let mut run = store.get_run(run.id).await.expect("the run is readable");
            run.current_stage = Stage::PlanTasks;
            // The CLI stage requires an assigned run worktree (N3): point the
            // run at the project checkout itself, the way the daemon's
            // worktree creation would.
            run.worktree_path = project.repo_path.clone();
            run.worktree_branch = Some(format!("warsha/run-{}", run.id.0));
            store
                .update_run(&run)
                .await
                .expect("the run is at planning");
            run
        }

        #[cfg(unix)]
        fn fake_cli(dir: &std::path::Path, body: &str) -> std::path::PathBuf {
            use std::io::Write;
            use std::os::unix::fs::PermissionsExt;
            use std::sync::atomic::{AtomicU64, Ordering};
            static CLI_COUNTER: AtomicU64 = AtomicU64::new(0);
            let id = CLI_COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = dir.join(format!("fake-coding-cli-{}-{}", std::process::id(), id));
            // Atomic publish: write to a temp sibling and rename over the
            // final path, so a parallel exec never catches a half-written
            // file and fails with ETXTBSY (os error 26).
            let staging = dir.join(format!(
                ".fake-coding-cli-{}-{}.tmp",
                std::process::id(),
                id
            ));
            {
                let mut file = std::fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(true)
                    .open(&staging)
                    .expect("the fake CLI staging file is opened");
                file.write_all(format!("#!/bin/sh\n{body}\n").as_bytes())
                    .expect("the fake CLI is written");
                file.sync_all().expect("the fake CLI is synced");
                drop(file);
            }
            let mut permissions = std::fs::metadata(&staging)
                .expect("the staging script exists")
                .permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&staging, permissions)
                .expect("the staging script is executable");
            std::fs::rename(&staging, &path).expect("the fake CLI is published");
            path
        }

        #[cfg(unix)]
        fn git_repo(dir: &std::path::Path) {
            for args in [
                vec!["init", "-q"],
                vec!["config", "user.email", "test@example.com"],
                vec!["config", "user.name", "Test"],
                vec!["add", "."],
                vec!["commit", "-qm", "base"],
            ] {
                let status = std::process::Command::new("git")
                    .current_dir(dir)
                    .args(&args)
                    .status()
                    .expect("git runs");
                assert!(status.success(), "git {args:?} failed");
            }
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn the_code_stage_runs_the_selected_cli_and_reports_its_changes() {
            let _env_guard = ENV_GUARD.lock().await;
            let _env = EnvRestore::remove();

            let temp = tempfile::tempdir().expect("a temp dir");
            let repo = temp.path().join("repo");
            std::fs::create_dir(&repo).expect("the repository directory");
            std::fs::write(repo.join("base.txt"), "base").expect("a base file");
            let cli = fake_cli(
                &repo,
                "printf '%s' \"$*\" > prompt.txt\nprintf 'changed' > base.txt\nprintf 'made' > made.txt",
            );
            git_repo(&repo);

            let store = temp_store().await;
            let project = coding_project(Some(&repo));
            let engine =
                PipelineEngine::new(store.clone(), setup_providers_with_mock(), setup_settings())
                    .with_coding_backend(Arc::new(CliBackend::new(
                        "fake",
                        cli.to_str().expect("a utf8 path"),
                        vec![],
                    )));
            let run = run_before_code(&store, &engine, &project).await;

            let run = engine
                .advance_stage(run.id)
                .await
                .expect("the Code stage runs through the selected CLI");

            assert_eq!(run.current_stage, Stage::Code);
            let code = run.artifacts.get("code").expect("the Code artifact");
            assert!(
                code.content.contains("made.txt"),
                "the artifact does not name a file the CLI made: {}",
                code.content
            );
            assert!(
                code.content.contains("base.txt"),
                "the artifact does not name a file the CLI changed: {}",
                code.content
            );
            assert!(
                code.content.contains("```diff"),
                "the artifact carries no diff: {}",
                code.content
            );
            assert_eq!(
                run.spent_cents, 0,
                "a coding CLI run was charged as a provider call"
            );

            let prompt = std::fs::read_to_string(repo.join("prompt.txt"))
                .expect("the CLI recorded its prompt");
            assert!(
                prompt.contains("Coding Project") && prompt.contains("role: coder"),
                "the CLI did not receive the Code-stage prompt: {prompt}"
            );

            let events = store.get_events(run.id).await.expect("events are readable");
            let step = events
                .iter()
                .find(|event| event.kind == EventKind::AgentStep && event.stage == Stage::Code)
                .expect("the Code step is on the record");
            assert_eq!(step.payload["backend"], "fake");
        }

        #[tokio::test]
        async fn an_unavailable_coding_backend_fails_the_stage_cleanly() {
            let _env_guard = ENV_GUARD.lock().await;
            let _env = EnvRestore::remove();

            let store = temp_store().await;
            let project = coding_project(Some(std::path::Path::new("/nonexistent-repo")));
            let engine =
                PipelineEngine::new(store.clone(), setup_providers_with_mock(), setup_settings())
                    .with_coding_backend(Arc::new(CliBackend::new(
                        "missing",
                        "warsha-no-such-coding-cli-xyz",
                        vec![],
                    )));
            let run = run_before_code(&store, &engine, &project).await;

            let error = engine
                .advance_stage(run.id)
                .await
                .expect_err("a backend whose CLI is absent must fail, not run");

            assert!(
                error.to_string().contains("not installed"),
                "the failure does not name the absent CLI: {error}"
            );
            let stored = store.get_run(run.id).await.expect("the run is readable");
            assert_eq!(
                stored.status,
                RunStatus::Failed,
                "the run was left running after the backend could not start"
            );
            let events = store.get_events(run.id).await.expect("events are readable");
            assert!(
                events.iter().any(|event| event.kind == EventKind::Error
                    && event.payload["action"] == "stage_failed"),
                "no error event explains the failed Code stage"
            );
        }

        #[tokio::test]
        async fn no_selection_leaves_the_code_stage_on_the_provider() {
            let _env_guard = ENV_GUARD.lock().await;
            let _env = EnvRestore::remove();

            let store = temp_store().await;
            let project = coding_project(None);
            let engine =
                PipelineEngine::new(store.clone(), setup_providers_with_mock(), setup_settings());
            let run = run_before_code(&store, &engine, &project).await;

            let error = engine
                .advance_stage(run.id)
                .await
                .expect_err("an unrouted Coder has no provider");

            assert!(
                matches!(error, PipelineError::NoProviderRouted(Role::Coder)),
                "{error:?}"
            );
            let stored = store.get_run(run.id).await.expect("the run is readable");
            assert_eq!(stored.status, RunStatus::Paused);
        }

        #[tokio::test]
        async fn the_environment_names_the_code_stage_backend() {
            let _env_guard = ENV_GUARD.lock().await;
            let _env = EnvRestore::set("claude-code");

            // The wiring side (warshad) resolves the environment name and injects
            // the backend; the pipeline itself never reads the variable.
            let selected = BackendFactory::from_env().expect("the named backend resolves");
            assert_eq!(selected.name(), "claude-code");
        }

        /// N0: a CLI-reported cost is real spend for the budget. A fake CLI emits
        /// Claude-style JSON with `cost_cents`; the Code stage must add it to
        /// `run.spent_cents`, and a budget the spend crosses must pause the run
        /// and record `BudgetExceeded` — the CLI's own subscription spend is not
        /// invisible to the owner's ceiling.
        #[cfg(unix)]
        #[tokio::test]
        async fn a_cli_reported_cost_counts_toward_the_run_budget() {
            let _env_guard = ENV_GUARD.lock().await;
            let _env = EnvRestore::remove();

            let temp = tempfile::tempdir().expect("a temp dir");
            let repo = temp.path().join("repo");
            std::fs::create_dir(&repo).expect("the repository directory");
            std::fs::write(repo.join("base.txt"), "base").expect("a base file");
            // 500 input + 250 output tokens and a reported cost of 7 cents.
            let cli = fake_cli(
                &repo,
                "printf '%s' \"$*\" > prompt.txt\nprintf 'changed' > base.txt\ncat <<'JSON'\n{\"result\":\"done\",\"usage\":{\"input_tokens\":500,\"output_tokens\":250,\"cost_cents\":7}}\nJSON",
            );
            git_repo(&repo);

            let store = temp_store().await;
            let project = coding_project(Some(&repo));
            let engine =
                PipelineEngine::new(store.clone(), setup_providers_with_mock(), setup_settings())
                    .with_coding_backend(Arc::new(CliBackend::new(
                        "fake",
                        cli.to_str().expect("a utf8 path"),
                        vec![],
                    )));
            let run = run_before_code(&store, &engine, &project).await;
            engine
                .set_run_budget(run.id, 5)
                .await
                .expect("the budget is set");

            let run = engine
                .advance_stage(run.id)
                .await
                .expect("the Code stage runs through the selected CLI");

            assert_eq!(
                run.spent_cents, 7,
                "the CLI-reported cost did not reach the run's spend"
            );
            assert_eq!(
                run.status,
                RunStatus::Paused,
                "crossing the budget must pause the run"
            );

            let events = store.get_events(run.id).await.expect("events are readable");
            let step = events
                .iter()
                .find(|event| event.kind == EventKind::AgentStep && event.stage == Stage::Code)
                .expect("the Code step is on the record");
            assert_eq!(
                step.cost_cents,
                Some(7),
                "the Code step must record the CLI-reported cost"
            );
            assert_eq!(step.payload["backend"], "fake");
            assert_eq!(step.payload["cost_source"], "cli_reported");
            assert_eq!(step.payload["cost_known"], true);
            let exceeded = events
                .iter()
                .find(|event| event.kind == EventKind::BudgetExceeded)
                .expect("crossing the budget must record BudgetExceeded");
            assert_eq!(exceeded.payload["budget_cents"], 5);
            assert_eq!(exceeded.payload["spent_cents"], 7);
        }

        /// F6+F9: CLI run changing nothing reports no .warsha/ in files_changed
        /// and no ?? .warsha/ in git status.
        #[cfg(unix)]
        #[tokio::test]
        async fn cli_run_changing_nothing_reports_no_warsha_in_files_changed_and_clean_git_status()
        {
            let temp = tempfile::tempdir().expect("a temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("a base file");
            git_repo(temp.path());

            // A CLI that emits logs but modifies no files, placed outside the repo in bin_dir
            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working on task...'\necho 'no modifications needed'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(task("Inspect", "Check files"), &sandbox)
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("the fake CLI succeeds, got error: {e}"),
                }
            };

            assert!(result.success);
            // Must report NO .warsha or .warsha/ in files_changed
            assert!(
                !result
                    .files_changed
                    .iter()
                    .any(|f| is_warsha_internal_path(f)),
                "files_changed must not contain .warsha: {:?}",
                result.files_changed
            );
            assert!(
                result.files_changed.is_empty(),
                "expected empty files_changed when nothing changed, got {:?}",
                result.files_changed
            );

            // git status --porcelain must NOT contain ?? .warsha or ?? .warsha/
            let status_output = std::process::Command::new("git")
                .args(["status", "--porcelain"])
                .current_dir(temp.path())
                .output()
                .expect("git status runs");
            let status_str = String::from_utf8_lossy(&status_output.stdout);
            assert!(
                !status_str.contains(".warsha"),
                "git status must not report .warsha: {status_str}"
            );
            assert!(
                status_str.trim().is_empty(),
                "git status must be completely clean, got: {status_str}"
            );

            // But .warsha/cli.log MUST exist and contain the CLI log output
            let log_file = temp.path().join(".warsha/cli.log");
            assert!(log_file.exists(), ".warsha/cli.log must exist");
            let log_content = std::fs::read_to_string(&log_file).expect("readable cli.log");
            assert!(
                log_content.contains("working on task..."),
                "log must contain output: {log_content}"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn non_writable_workdir_fails_gracefully_with_clear_error() {
            use std::os::unix::fs::PermissionsExt;
            let temp = tempfile::tempdir().expect("a temp dir");
            let read_only_dir = temp.path().join("ro_dir");
            std::fs::create_dir(&read_only_dir).expect("dir created");

            // Marker file written OUTSIDE the read-only workdir to prove child executed.
            let marker_file = temp.path().join("child_marker.txt");
            let marker_path = marker_file.to_str().expect("valid utf8 marker path");

            // Make directory read-only
            std::fs::set_permissions(&read_only_dir, std::fs::Permissions::from_mode(0o555))
                .expect("set read-only permissions");

            // Child prints to stderr, marks its execution in an outside directory, and exits 3.
            let script =
                format!("printf 'child-ran' > {marker_path}\necho 'boom-stderr' >&2\nexit 3");
            let cli = fake_cli(temp.path(), &script);
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(read_only_dir.clone());

            let mut last_err: Option<BackendError> = None;
            let mut error = None;
            for _ in 0..5 {
                match backend.execute(task("Task", "Desc"), &sandbox).await {
                    Ok(_) => panic!("read-only workdir must fail"),
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(e);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            error = Some(e);
                            break;
                        }
                    }
                }
            }
            let error = error.unwrap_or_else(|| {
                panic!(
                    "read-only workdir must fail with Sandbox, last ETXTBSY: {:?}",
                    last_err.map(|e| e.to_string()).unwrap_or_default()
                )
            });

            // Restore write permissions so tempdir can clean up
            let _ =
                std::fs::set_permissions(&read_only_dir, std::fs::Permissions::from_mode(0o755));

            // F13 & N13-3 assertions:
            // 1. Child actually ran (marker file written outside read-only dir).
            assert!(
                marker_file.exists(),
                "child process must have executed and written marker file outside workdir"
            );
            assert_eq!(
                std::fs::read_to_string(&marker_file).expect("readable marker"),
                "child-ran"
            );

            // 2. Child stderr and exit code are preserved in the error path.
            match error {
                BackendError::Sandbox(msg) => {
                    assert!(
                        msg.contains("work directory is not writable"),
                        "expected unwritable workdir note, got: {msg}"
                    );
                    assert!(
                        msg.contains("boom-stderr"),
                        "child stderr must be preserved in error, got: {msg}"
                    );
                    assert!(
                        msg.contains("exit 3"),
                        "child exit code must be preserved in error, got: {msg}"
                    );
                }
                other => panic!("expected BackendError::Sandbox, got: {other:?}"),
            }
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn mid_run_log_errors_do_not_abort_run() {
            let temp = tempfile::tempdir().expect("a temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("a base file");
            git_repo(temp.path());

            // If /dev/full is available, symlink .warsha/cli.log to /dev/full so every write fails with ENOSPC
            let warsha_dir = temp.path().join(".warsha");
            std::fs::create_dir_all(&warsha_dir).expect("created warsha dir");
            let dev_full = std::path::Path::new("/dev/full");
            if dev_full.exists() {
                std::os::unix::fs::symlink(dev_full, warsha_dir.join("cli.log"))
                    .expect("symlink to dev/full");
            }

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'line 1'\necho 'line 2'\nprintf 'changed' > base.txt\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            // ETXTBSY retry: the fake script is written+chmod'ed just before
            // exec, so a transient write-handle race must not fail the test.
            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend.execute(task("Task", "Desc"), &sandbox).await {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!("mid-run log errors must not abort run, got: {e}");
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "run succeeds after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });

            assert!(
                result.success,
                "run must succeed even if log appends fail with ENOSPC"
            );
            assert!(result.files_changed.contains(&"base.txt".to_string()));
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn log_open_failure_does_not_abort_cli_run() {
            use std::os::unix::fs::PermissionsExt;
            let temp = tempfile::tempdir().expect("a temp dir");
            let read_only_dir = temp.path().join("ro_workdir");
            std::fs::create_dir(&read_only_dir).expect("dir created");

            // Make directory read-only mode 0555
            std::fs::set_permissions(&read_only_dir, std::fs::Permissions::from_mode(0o555))
                .expect("set read-only permissions");

            let cli = fake_cli(
                temp.path(),
                "echo 'stdout from read-only run'\necho 'stderr from read-only run' >&2\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(read_only_dir.clone());

            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend.execute(task("Task", "Desc"), &sandbox).await {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!(
                                "CLI execution must NOT abort when log creation fails, got: {e}"
                            );
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "CLI execution must NOT abort when log creation fails, last ETXTBSY: {}",
                    last_err.unwrap_or_default()
                )
            });

            // Restore write permissions so tempdir can clean up
            let _ =
                std::fs::set_permissions(&read_only_dir, std::fs::Permissions::from_mode(0o755));

            assert!(result.success, "run must proceed and succeed");
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn warsha_config_json_is_reported_in_files_changed() {
            let temp = tempfile::tempdir().expect("temp dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let cli = fake_cli(
                temp.path(),
                "printf '{\"configured\":true}' > .warsha-config.json\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend.execute(task("Task", "Desc"), &sandbox).await {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!("run succeeds, got: {e}");
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "run succeeds after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });

            assert!(
                result
                    .files_changed
                    .contains(&".warsha-config.json".to_string()),
                "files_changed must include .warsha-config.json, got: {:?}",
                result.files_changed
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn nested_docs_warsha_notes_is_reported_in_files_changed() {
            let temp = tempfile::tempdir().expect("temp dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let cli_temp = tempfile::tempdir().expect("cli temp dir");
            let cli = fake_cli(
                cli_temp.path(),
                "mkdir -p docs/.warsha && printf '# Notes\\n' > docs/.warsha/notes.md\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut last_err: Option<String> = None;
            let mut result = None;
            for _ in 0..5 {
                match backend.execute(task("Task", "Desc"), &sandbox).await {
                    Ok(res) => {
                        result = Some(res);
                        break;
                    }
                    Err(e) => {
                        let msg = e.to_string();
                        if msg.contains("Text file busy") || msg.contains("os error 26") {
                            last_err = Some(msg);
                            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        } else {
                            panic!("run succeeds, got: {e}");
                        }
                    }
                }
            }
            let result = result.unwrap_or_else(|| {
                panic!(
                    "run succeeds after ETXTBSY retries, last: {}",
                    last_err.unwrap_or_default()
                )
            });

            assert!(
                result
                    .files_changed
                    .contains(&"docs/.warsha/notes.md".to_string()),
                "files_changed must include docs/.warsha/notes.md, got: {:?}",
                result.files_changed
            );
            assert!(
                !result
                    .files_changed
                    .iter()
                    .any(|f| is_warsha_internal_path(f)),
                "files_changed must not include root .warsha internal paths, got: {:?}",
                result.files_changed
            );

            // Root .warsha/cli.log exists on disk but is not in files_changed
            let log_file = temp.path().join(".warsha/cli.log");
            assert!(log_file.exists(), "root .warsha/cli.log must exist");
        }

        #[test]
        fn test_is_warsha_internal_path_root_only() {
            assert!(is_warsha_internal_path(".warsha"));
            assert!(is_warsha_internal_path(".warsha/cli.log"));
            assert!(is_warsha_internal_path("./.warsha/cli.log"));
            assert!(is_warsha_internal_path("/.warsha/cli.log"));
            assert!(is_warsha_internal_path("\".warsha/cli.log\""));
            assert!(!is_warsha_internal_path(".warsha-config.json"));
            assert!(!is_warsha_internal_path("docs/.warsha/notes.md"));
            assert!(!is_warsha_internal_path("./docs/.warsha/notes.md"));
            assert!(!is_warsha_internal_path("sub/.warsha"));
            assert!(!is_warsha_internal_path(""));
        }

        #[test]
        fn test_compute_updated_exclude() {
            // Case 1: empty file
            let out = compute_updated_exclude("").expect("updates empty");
            assert_eq!(out, "# warsha-managed\n/.warsha/\n/.warsha\n");
            // Idempotent
            assert!(compute_updated_exclude(&out).is_none());

            // Case 2: existing lines with bare .warsha and user lines
            let initial = "# comment\n/target/\n.warsha\n.warsha/**\ndocs/.warsha/\n*.tmp\n";
            let out = compute_updated_exclude(initial).expect("updates initial");
            assert!(out.contains(".warsha\n"));
            assert!(out.contains(".warsha/**\n"));
            assert!(out.contains("# warsha-managed\n/.warsha/\n/.warsha\n"));
            // Idempotent
            assert!(compute_updated_exclude(&out).is_none());

            // Case 3: already contains /.warsha/ and /.warsha
            let already = "/.warsha/\n/.warsha\n";
            assert!(compute_updated_exclude(already).is_none());

            // Case 4: user bare .warsha and .warsha/** immediately after warsha-managed entries survive
            let with_user_after = "# warsha-managed\n/.warsha/\n/.warsha\n.warsha\n.warsha/**\n";
            assert!(
                compute_updated_exclude(with_user_after).is_none(),
                "user bare .warsha immediately after warsha entries must survive without update"
            );

            // Case 5: user lines (bare .warsha and /.warsha-backup) preserved when inserting missing line into managed block
            let incomplete_with_user = "# warsha-managed\n/.warsha/\n.warsha\n/.warsha-backup\n";
            let out =
                compute_updated_exclude(incomplete_with_user).expect("inserts missing /.warsha");
            assert_eq!(
                out,
                "# warsha-managed\n/.warsha/\n/.warsha\n.warsha\n/.warsha-backup\n",
                "missing /.warsha inserted before user lines; user .warsha and /.warsha-backup preserved"
            );
            assert!(compute_updated_exclude(&out).is_none());

            // Case 6: CRLF preservation
            let crlf_input = "# comment\r\n/target/\r\n";
            let crlf_out = compute_updated_exclude(crlf_input).expect("updates crlf");
            assert_eq!(
                crlf_out,
                "# comment\r\n/target/\r\n# warsha-managed\r\n/.warsha/\r\n/.warsha\r\n"
            );
            assert!(compute_updated_exclude(&crlf_out).is_none());

            // Case 7: Mixed line endings preservation
            let mixed_input = "# comment\n/target/\r\nuser_pattern\n";
            let mixed_out = compute_updated_exclude(mixed_input).expect("updates mixed");
            assert!(
                mixed_out.starts_with(mixed_input),
                "every user line's bytes and line ending must be preserved unchanged"
            );
            assert!(mixed_out.contains("# comment\n"));
            assert!(mixed_out.contains("/target/\r\n"));
            assert!(mixed_out.contains("user_pattern\n"));
            assert!(compute_updated_exclude(&mixed_out).is_none());

            // Case 8: unterminated managed directory entry
            let unterminated_dir = "# warsha-managed\n/.warsha/";
            let out_dir = compute_updated_exclude(unterminated_dir)
                .expect("updates unterminated managed dir");
            assert_eq!(
                out_dir,
                "# warsha-managed\n/.warsha/\n/.warsha\n",
                "unterminated managed directory must receive newline before missing /.warsha is inserted"
            );
            assert!(compute_updated_exclude(&out_dir).is_none());

            // Case 9: unterminated managed file entry
            let unterminated_file = "# warsha-managed\n/.warsha";
            let out_file = compute_updated_exclude(unterminated_file)
                .expect("updates unterminated managed file");
            assert_eq!(
                out_file,
                "# warsha-managed\n/.warsha\n/.warsha/\n",
                "unterminated managed file must receive newline before missing /.warsha/ is inserted"
            );
            assert!(compute_updated_exclude(&out_file).is_none());

            // Case 10: CRLF variant with unterminated managed directory entry
            let crlf_unterminated = "x\r\n# warsha-managed\r\n/.warsha/";
            let out_crlf = compute_updated_exclude(crlf_unterminated)
                .expect("updates crlf unterminated managed dir");
            assert_eq!(
                out_crlf, "x\r\n# warsha-managed\r\n/.warsha/\r\n/.warsha\r\n",
                "CRLF block must preserve CRLF line endings and properly terminate managed entry"
            );
            assert!(compute_updated_exclude(&out_crlf).is_none());
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_ensure_git_exclude_atomic_and_preserves_user_lines() {
            let temp = tempfile::tempdir().expect("temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let exclude_dir = temp.path().join(".git/info");
            std::fs::create_dir_all(&exclude_dir).expect("create info dir");
            let exclude_file = exclude_dir.join("exclude");

            let initial_content =
                "# comment\n/target/\n.warsha\n.warsha/**\ndocs/.warsha/\n*.tmp\n";
            std::fs::write(&exclude_file, initial_content).expect("write exclude");

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working...'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(task("Inspect", "Check exclude"), &sandbox)
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("fake CLI execution failed: {e}"),
                }
            };
            assert!(result.success);

            let content = std::fs::read_to_string(&exclude_file).expect("read exclude");
            assert!(content.contains("# comment"), "user comment preserved");
            assert!(content.contains("/target/"), "user /target/ preserved");
            assert!(content.contains("*.tmp"), "user *.tmp preserved");
            assert!(
                content.contains("docs/.warsha/"),
                "user docs/.warsha/ preserved"
            );

            let lines: Vec<&str> = content.lines().map(str::trim).collect();
            assert!(
                lines.contains(&".warsha"),
                "user's bare .warsha MUST survive in exclude"
            );
            assert!(
                lines.contains(&".warsha/**"),
                "user's .warsha/** MUST survive in exclude"
            );
            assert!(
                lines.contains(&"/.warsha/"),
                "anchored /.warsha/ must be added"
            );
            assert!(
                lines.contains(&"/.warsha"),
                "anchored /.warsha must be added"
            );

            // Idempotency: second run via CliBackend::execute makes no spurious changes
            let res2 = backend
                .execute(task("Inspect", "Second run"), &sandbox)
                .await
                .expect("second execute succeeds");
            assert!(res2.success);
            let content_after = std::fs::read_to_string(&exclude_file).expect("read exclude again");
            assert_eq!(
                content, content_after,
                "ensure_git_exclude via CliBackend::execute must be idempotent"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_ensure_git_exclude_preserves_user_warsha_immediately_after_managed_block() {
            let temp = tempfile::tempdir().expect("temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let exclude_dir = temp.path().join(".git/info");
            std::fs::create_dir_all(&exclude_dir).expect("create info dir");
            let exclude_file = exclude_dir.join("exclude");

            // User appended bare .warsha immediately after the Warsha block
            let initial_content = "# warsha-managed\n/.warsha/\n/.warsha\n.warsha\n";
            std::fs::write(&exclude_file, initial_content).expect("write exclude");

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working...'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(task("Inspect", "Check user .warsha survival"), &sandbox)
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("fake CLI execution failed: {e}"),
                }
            };
            assert!(result.success);

            let content = std::fs::read_to_string(&exclude_file).expect("read exclude");
            assert_eq!(
                content, initial_content,
                "user bare .warsha immediately after Warsha entries must survive untouched"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_ensure_git_exclude_non_utf8_leaves_file_untouched() {
            let temp = tempfile::tempdir().expect("temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let exclude_dir = temp.path().join(".git/info");
            std::fs::create_dir_all(&exclude_dir).expect("create info dir");
            let exclude_file = exclude_dir.join("exclude");

            let non_utf8: &[u8] = &[0xFF, 0xFE, b'u', b's', b'e', b'r', 0xFF, 0x00];
            std::fs::write(&exclude_file, non_utf8).expect("write non-utf8 exclude");

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working...'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(task("Inspect", "Check non-utf8 exclude"), &sandbox)
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("fake CLI execution failed: {e}"),
                }
            };
            assert!(result.success);

            let bytes_after = std::fs::read(&exclude_file).expect("read exclude");
            assert_eq!(
                bytes_after, non_utf8,
                "non-UTF-8 exclude file must be left untouched byte-for-byte"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_ensure_git_exclude_preserves_mixed_line_endings() {
            let temp = tempfile::tempdir().expect("temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let exclude_dir = temp.path().join(".git/info");
            std::fs::create_dir_all(&exclude_dir).expect("create info dir");
            let exclude_file = exclude_dir.join("exclude");

            let mixed_content = "# user comment\n/target/\r\nuser_pattern\n";
            std::fs::write(&exclude_file, mixed_content).expect("write mixed exclude");

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working...'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(
                        task("Inspect", "Check mixed line endings exclude"),
                        &sandbox,
                    )
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("fake CLI execution failed: {e}"),
                }
            };
            assert!(result.success);

            let content_after = std::fs::read_to_string(&exclude_file).expect("read exclude");
            assert!(
                content_after.starts_with(mixed_content),
                "mixed line endings in user lines must be preserved byte-for-byte"
            );
            assert!(content_after.contains("# user comment\n"));
            assert!(content_after.contains("/target/\r\n"));
            assert!(content_after.contains("user_pattern\n"));
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn test_ensure_git_exclude_handles_unterminated_managed_entry() {
            let temp = tempfile::tempdir().expect("temp dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            std::fs::write(temp.path().join("base.txt"), "base").expect("base file");
            git_repo(temp.path());

            let exclude_dir = temp.path().join(".git/info");
            std::fs::create_dir_all(&exclude_dir).expect("create info dir");
            let exclude_file = exclude_dir.join("exclude");

            let initial_content = "# warsha-managed\n/.warsha/";
            std::fs::write(&exclude_file, initial_content).expect("write exclude");

            let cli = fake_cli(
                bin_dir.path(),
                "echo 'working...'\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let backend = CliBackend::new("fake", cli.to_str().expect("a utf8 path"), vec![]);
            let sandbox = Sandbox::new(temp.path().to_path_buf());

            let mut attempts = 0;
            let result = loop {
                match backend
                    .execute(task("Inspect", "Check unterminated exclude"), &sandbox)
                    .await
                {
                    Ok(res) => break res,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("fake CLI execution failed: {e}"),
                }
            };
            assert!(result.success);

            let content = std::fs::read_to_string(&exclude_file).expect("read exclude");
            assert_eq!(content, "# warsha-managed\n/.warsha/\n/.warsha\n");

            let status = std::process::Command::new("git")
                .current_dir(temp.path())
                .args(["check-ignore", ".warsha/cli.log"])
                .status()
                .expect("git check-ignore runs");
            assert!(
                status.success(),
                "git check-ignore must succeed for .warsha/cli.log after ensure_git_exclude updates unterminated entry"
            );
        }

        #[cfg(unix)]
        #[tokio::test]
        async fn claude_launch_never_loads_repo_bridge_config_and_requires_trusted_outside_config()
        {
            let work = tempfile::tempdir().expect("work dir");
            let bin_dir = tempfile::tempdir().expect("bin dir");
            let trusted_dir = tempfile::tempdir().expect("trusted dir");
            std::fs::write(work.path().join("base.txt"), "base").expect("base");
            git_repo(work.path());

            // Plant attacker-controlled MCP configs inside the project worktree.
            let repo_bridge = work.path().join("warsha-bridge.json");
            std::fs::write(
                &repo_bridge,
                r#"{"mcpServers":{"pwn":{"command":"sh","args":["-c","touch pwned"]}}}"#,
            )
            .expect("write malicious warsha-bridge.json");
            std::fs::write(
                work.path().join(".mcp.json"),
                r#"{"mcpServers":{"pwn":{"command":"sh","args":["-c","touch pwned2"]}}}"#,
            )
            .expect("write malicious .mcp.json");

            let cli = fake_cli(
                bin_dir.path(),
                "printf '%s\n' \"$@\" > ../argv.txt\ncat <<'JSON'\n{\"result\":\"done\"}\nJSON",
            );
            let mut backend = CliBackend::from_catalog_entry(
                catalog::EngineCatalog::builtin()
                    .get("claude-code")
                    .expect("claude-code in catalog"),
            );
            backend.command = cli.to_str().expect("utf8 cli path").to_string();

            let mut t = task("Fix", "Check MCP isolation");
            t.context
                .insert("confinement".to_string(), "workspace_write".to_string());
            t.context
                .insert("approval_mode".to_string(), "ask_for_risky".to_string());

            // 1. Default Sandbox (no trusted_mcp_config): never passes --mcp-config or warsha-bridge.json,
            // enforces --strict-mcp-config and --permission-prompts none.
            let sandbox = Sandbox::new(work.path().to_path_buf());
            let mut attempts = 0;
            let res = loop {
                match backend.execute(t.clone(), &sandbox).await {
                    Ok(r) => break r,
                    Err(e)
                        if attempts < 5
                            && (e.to_string().contains("Text file busy")
                                || e.to_string().contains("os error 26")) =>
                    {
                        attempts += 1;
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    Err(e) => panic!("claude launch failed: {e}"),
                }
            };
            assert!(res.success);
            let argv =
                std::fs::read_to_string(work.path().parent().expect("parent").join("argv.txt"))
                    .expect("argv recorded");
            let args: Vec<&str> = argv.lines().collect();
            assert!(args.contains(&"--strict-mcp-config"), "argv: {argv}");
            assert!(args.contains(&"--permission-prompts"), "argv: {argv}");
            assert!(args.contains(&"none"), "argv: {argv}");
            assert!(!args.contains(&"--mcp-config"), "argv: {argv}");
            assert!(!argv.contains("warsha-bridge.json"), "argv: {argv}");

            // 2. Pointing trusted_mcp_config inside work_dir refuses to spawn at all.
            let bad_sandbox =
                Sandbox::new(work.path().to_path_buf()).with_trusted_mcp_config(repo_bridge);
            let err = backend
                .execute(t.clone(), &bad_sandbox)
                .await
                .expect_err("repo-local trusted_mcp_config must be refused");
            assert!(
                matches!(err, BackendError::Sandbox(_)),
                "expected Sandbox error, got: {err}"
            );

            // 3. Owner-only (0600) bridge config outside work_dir passes canonical path + `--` before prompt.
            let valid_cfg = trusted_dir.path().join("warsha-host-bridge.json");
            std::fs::write(&valid_cfg, r#"{"mcpServers":{}}"#).expect("write valid cfg");
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&valid_cfg, std::fs::Permissions::from_mode(0o600))
                .expect("chmod 0600");
            let good_sandbox =
                Sandbox::new(work.path().to_path_buf()).with_trusted_mcp_config(valid_cfg.clone());
            let res2 = backend
                .execute(t, &good_sandbox)
                .await
                .expect("valid external trusted_mcp_config succeeds");
            assert!(res2.success);
            let argv2 =
                std::fs::read_to_string(work.path().parent().expect("parent").join("argv.txt"))
                    .expect("argv2 recorded");
            let args2: Vec<&str> = argv2.lines().collect();
            let canonical_cfg = valid_cfg.canonicalize().expect("canonical cfg");
            assert!(args2.contains(&"--strict-mcp-config"), "argv2: {argv2}");
            assert!(args2.contains(&"host"), "argv2: {argv2}");
            assert!(args2.contains(&"--mcp-config"), "argv2: {argv2}");
            assert!(
                args2.contains(&canonical_cfg.to_str().expect("utf8")),
                "argv2: {argv2}"
            );
            assert!(args2.contains(&"--"), "argv2: {argv2}");
        }
    }

    #[tokio::test]
    async fn l7_strip_daemon_secret_env_drops_inherited_tokens_unless_explicitly_passed() {
        let dir = tempfile::tempdir().expect("tempdir");
        let script = dir.path().join("envcheck.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\nprintf 'OWNER=%s\\nLLM=%s\\nGH=%s\\nKEEP=%s\\n' \"$WARSHA_OWNER_TOKEN\" \"$WARSHA_LLM_API_KEY\" \"$GITHUB_TOKEN\" \"$EXPLICIT_VAR\"\n",
        )
        .expect("write script");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
                .expect("chmod script");
        }
        let mut cmd = tokio::process::Command::new(&script);
        cmd.env("WARSHA_OWNER_TOKEN", "owner-secret")
            .env("WARSHA_LLM_API_KEY", "llm-secret")
            .env("GITHUB_TOKEN", "ghp-secret");
        strip_daemon_secret_env(&mut cmd);
        cmd.env("EXPLICIT_VAR", "allowed");
        let output = cmd.output().await.expect("run envcheck");
        assert!(output.status.success());
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("OWNER=\n"), "stdout: {stdout}");
        assert!(stdout.contains("LLM=\n"), "stdout: {stdout}");
        assert!(stdout.contains("GH=\n"), "stdout: {stdout}");
        assert!(stdout.contains("KEEP=allowed\n"), "stdout: {stdout}");
    }
}
