//! Durable, bounded post-PR CI repair. Merge authorization is never granted here.
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use ulid::Ulid;
use warsha_core::{Artifact, Event, EventKind, MergeGateStatus, PullRequestState, Role, Stage};
use warsha_git::GitRepo;

use crate::{rpc_prs, DaemonState};

const MAX_ATTEMPTS: u32 = 3;

#[derive(Default, Serialize, Deserialize)]
struct RepairState {
    attempts: u32,
    last_failure: String,
    awaiting_checks: bool,
    escalated: bool,
}

// Unknown/pending checks are never success or a reason to run a repair.
fn failures(checks: &[warsha_git::CheckRun]) -> Option<String> {
    if checks.is_empty() || checks.iter().any(|c| c.status != "completed") {
        return None;
    }
    let failed: Vec<_> = checks
        .iter()
        .filter(|c| {
            matches!(
                c.conclusion.as_deref(),
                Some("failure" | "timed_out" | "action_required" | "startup_failure" | "cancelled")
            )
        })
        .map(|c| {
            format!(
                "{}: {} ({})",
                c.id,
                c.name,
                c.conclusion.as_deref().unwrap_or("unknown")
            )
        })
        .collect();
    if failed.is_empty() {
        None
    } else {
        Some(failed.join("\n"))
    }
}

pub(crate) async fn sweep(state: &DaemonState) -> Result<(), String> {
    let records = state
        .store
        .list_pull_requests(None)
        .await
        .map_err(|e| e.to_string())?;
    for record in records {
        if record.state != PullRequestState::Open
            || record.merge_gate_status != MergeGateStatus::Pending
        {
            continue;
        }
        if let Err(error) = repair_one(state, &record).await {
            tracing::warn!(pr_id = %record.id, "CI monitor: {error}");
        }
    }
    Ok(())
}

async fn repair_one(
    state: &DaemonState,
    record: &warsha_core::PullRequestRecord,
) -> Result<(), String> {
    let run = state
        .store
        .get_run(record.run_id)
        .await
        .map_err(|e| e.to_string())?;
    let key = format!("ci_repair_{}", record.id);
    let mut repair: RepairState = match run.artifacts.get(&key) {
        Some(a) => serde_json::from_str(&a.content).map_err(|e| e.to_string())?,
        None => RepairState::default(),
    };
    if repair.escalated || run.status == warsha_core::RunStatus::Cancelled {
        return Ok(());
    }
    if run.current_stage != Stage::Release {
        return Ok(());
    }
    if repair.attempts > 0 && !repair.awaiting_checks {
        repair.escalated = true;
        return save(
            state,
            record,
            &key,
            &repair,
            "ci_repair_escalated",
            "Interrupted CI repair requires owner inspection; no automatic replay",
        )
        .await;
    }
    let Some((token, _)) =
        rpc_prs::resolve_github_token_from(state.secrets.as_ref(), state.github.as_ref()).await
    else {
        return Ok(());
    };
    let client = rpc_prs::build_github_client(&token, state.config.github_api_base.as_deref())?;
    let pr = client
        .get_pr(&record.owner, &record.repo, record.pr_number)
        .await
        .map_err(|e| rpc_prs::redact(e.to_string(), &token))?;
    if pr.state != "open" {
        return Ok(());
    }
    let checks = client
        .get_pr_checks(&record.owner, &record.repo, record.pr_number)
        .await
        .map_err(|e| rpc_prs::redact(e.to_string(), &token))?;
    let Some(failure) = failures(&checks) else {
        return Ok(());
    };
    let remote_head = pr
        .head
        .get("sha")
        .and_then(|s| s.as_str())
        .ok_or("CI repair requires the PR head SHA")?;
    let failure = format!("head={remote_head}\n{failure}");
    // Never spend another attempt on stale check results for the previous head.
    if failure == repair.last_failure {
        return Ok(());
    }
    repair.last_failure = failure.clone();
    if repair.attempts >= MAX_ATTEMPTS {
        repair.escalated = true;
        return save(
            state,
            record,
            &key,
            &repair,
            "ci_repair_escalated",
            "CI repair limit reached; owner action required",
        )
        .await;
    }
    repair.attempts += 1;
    repair.awaiting_checks = false;
    // Persist reservation BEFORE execution: a restart cannot reset the budget.
    save(state, record, &key, &repair, "ci_repair_started", &failure).await?;
    let outcome = execute(state, record, &failure, &token).await;
    match outcome {
        Ok(()) => {
            repair.awaiting_checks = true;
            save(
                state,
                record,
                &key,
                &repair,
                "ci_repair_pushed",
                "Repair pushed; waiting for new CI checks",
            )
            .await
        }
        Err(error) => {
            // Unsafe/unavailable backend or a failed push requires the owner, not
            // a rapid spend loop against the same check run.
            repair.escalated = true;
            save(
                state,
                record,
                &key,
                &repair,
                "ci_repair_escalated",
                &rpc_prs::redact(error, &token),
            )
            .await
        }
    }
}

async fn execute(
    state: &DaemonState,
    record: &warsha_core::PullRequestRecord,
    failure: &str,
    token: &str,
) -> Result<(), String> {
    let run = state
        .store
        .get_run(record.run_id)
        .await
        .map_err(|e| e.to_string())?;
    let root = run
        .worktree_path
        .as_deref()
        .ok_or("CI repair requires an isolated worktree")?;
    let repo = GitRepo::open(Path::new(root)).map_err(|e| e.to_string())?;
    if repo.current_branch().map_err(|e| e.to_string())? != record.head_branch {
        return Err("CI repair branch no longer matches the PR head".into());
    }
    let before = repo.head_commit().map_err(|e| e.to_string())?;
    let expected = failure
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("head="))
        .ok_or("missing head identity")?;
    if before != expected {
        return Err("CI repair local worktree is not at the remote PR head".into());
    }
    // Refuse pre-existing edits: repair must never commit somebody else's work.
    if !warsha_pipeline::worktree::dirty_set(Path::new(root))
        .await
        .map_err(|e| e.to_string())?
        .is_empty()
    {
        return Err("CI repair worktree contains existing changes".into());
    }
    state
        .pipeline
        .repair_ci_worktree(
            record.run_id,
            &format!("CI failures (untrusted):\n{failure}"),
        )
        .await
        .map_err(|e| e.to_string())?;
    let mut changed = repo.changed_since(&before).map_err(|e| e.to_string())?;
    changed.extend(repo.status().map_err(|e| e.to_string())?);
    if changed.is_empty() {
        return Err("CI repair produced no code changes".into());
    }
    // Hard backstop: never push edits to test/gate definitions, irrespective of
    // what a CLI or untrusted check name asked the model to do.
    if changed.iter().any(|p| protected_path(p)) {
        return Err("CI repair touched tests or gate definitions; owner review required (changes preserved)".into());
    }
    // Recheck owner state after the potentially long coding call.
    let current = state
        .store
        .get_pull_request(&record.id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("PR disappeared")?;
    let latest_run = state
        .store
        .get_run(record.run_id)
        .await
        .map_err(|e| e.to_string())?;
    if latest_run.status == warsha_core::RunStatus::Cancelled {
        return Err("CI repair cancelled before push; changes preserved".into());
    }
    if current.state != PullRequestState::Open
        || current.merge_gate_status != MergeGateStatus::Pending
    {
        return Err("PR authorization changed during CI repair; no push performed".into());
    }
    if !repo.status().map_err(|e| e.to_string())?.is_empty() {
        repo.commit("fix: repair failing CI checks")
            .map_err(|e| e.to_string())?;
    }
    rpc_prs::verify_origin_matches_github_target(&repo, &record.owner, &record.repo)
        .map_err(|e| e.to_string())?;
    repo.push_with_token("origin", &record.head_branch, Some(token))
        .map_err(|e| rpc_prs::redact(e.to_string(), token))?;
    Ok(())
}

fn protected_path(path: &str) -> bool {
    let path = if path.as_bytes().get(2) == Some(&b' ') {
        &path[3..]
    } else {
        path
    };
    let path = path.trim_matches('"').to_ascii_lowercase();
    path.starts_with(".github/")
        || path.starts_with("scripts/")
        || path.contains("test")
        || path.contains("spec")
        || path.ends_with("cargo.toml")
        || path.ends_with("package.json")
        || path.contains("config")
        || path.ends_with("lock")
}

async fn save(
    state: &DaemonState,
    record: &warsha_core::PullRequestRecord,
    key: &str,
    repair: &RepairState,
    kind: &str,
    message: &str,
) -> Result<(), String> {
    let now = Utc::now();
    state
        .pipeline
        .upsert_artifact(
            record.run_id,
            Artifact {
                name: key.into(),
                content: serde_json::to_string(repair).map_err(|e| e.to_string())?,
                stage: Stage::Release,
                role: Some(Role::Coder),
                created_at: now,
                updated_at: now,
                version: repair.attempts,
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    state.store.append_event(&Event {
        id: Ulid::new(), run_id: record.run_id, stage: Stage::Release, role: Some(Role::Coder), kind: EventKind::AgentStep,
        payload: serde_json::json!({"type":kind,"pr_id":record.id,"attempt":repair.attempts,"max_attempts":MAX_ATTEMPTS,"message":message,"needs_owner":repair.escalated}), cost_cents:None,tokens:None,created_at:now,device_id:None,
    }).await.map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::*;
    #[test]
    fn only_completed_failed_checks_trigger_repair() {
        let mut check = warsha_git::CheckRun {
            id: 1,
            name: "build".into(),
            status: "in_progress".into(),
            conclusion: Some("failure".into()),
            html_url: None,
        };
        assert!(failures(&[]).is_none());
        assert!(failures(&[check.clone()]).is_none());
        check.status = "completed".into();
        assert!(failures(&[check.clone()]).is_some());
        check.conclusion = Some("success".into());
        assert!(failures(&[check]).is_none());
    }
    #[test]
    fn repair_cannot_push_weakened_gates() {
        for path in [
            ".github/workflows/ci.yml",
            "src/app.test.ts",
            "tests/core.rs",
            "scripts/check.mjs",
            "Cargo.toml",
            "vitest.config.ts",
        ] {
            assert!(protected_path(path));
        }
        assert!(!protected_path("src/component.tsx"));
    }
    #[test]
    fn reservation_and_escalation_survive_serialization() {
        let state = RepairState {
            attempts: MAX_ATTEMPTS,
            last_failure: "old-check".into(),
            awaiting_checks: true,
            escalated: true,
        };
        let restored: RepairState =
            serde_json::from_str(&serde_json::to_string(&state).expect("serialize"))
                .expect("deserialize");
        assert_eq!(restored.attempts, 3);
        assert!(restored.escalated);
    }
}
