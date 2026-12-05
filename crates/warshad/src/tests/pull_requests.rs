use super::*;
use axum::extract::{Path as AxumPath, State as AxumState};
use axum::http::HeaderMap;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use warsha_core::{
    IntegrationConfig, MergeGateStatus, PullRequestMergeMethod, PullRequestState, Stage,
};
use warsha_pipeline::{ReleaseContext, ReleaseHook};

fn run_git(args: &[&str]) {
    let out = Command::new("git").args(args).output().expect("spawn git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

#[derive(Default)]
struct MockGithubState {
    created_pulls: Mutex<Vec<(String, serde_json::Value)>>,
    merged_calls: Mutex<Vec<(String, u64, serde_json::Value)>>,
    merged: Mutex<bool>,
}

fn spawn_mock_github() -> (String, Arc<MockGithubState>, tokio::task::JoinHandle<()>) {
    let state = Arc::new(MockGithubState::default());
    let app = Router::new()
        .route(
            "/repos/:owner/:repo/pulls",
            post(
                |AxumPath((owner, repo)): AxumPath<(String, String)>,
                 AxumState(st): AxumState<Arc<MockGithubState>>,
                 headers: HeaderMap,
                 Json(body): Json<serde_json::Value>| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    st.created_pulls
                        .lock()
                        .expect("lock")
                        .push((auth, body.clone()));
                    let title = body
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("PR")
                        .to_string();
                    let pr_body = body
                        .get("body")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let head = body
                        .get("head")
                        .and_then(|v| v.as_str())
                        .unwrap_or("warsha/run-test")
                        .to_string();
                    let base = body
                        .get("base")
                        .and_then(|v| v.as_str())
                        .unwrap_or("main")
                        .to_string();
                    let draft = body.get("draft").and_then(|v| v.as_bool()).unwrap_or(false);
                    Json(serde_json::json!({
                        "number": 42,
                        "title": title,
                        "body": pr_body,
                        "state": "open",
                        "draft": draft,
                        "merged": false,
                        "mergeable": true,
                        "html_url": format!("https://github.com/{owner}/{repo}/pull/42"),
                        "head": { "ref": head, "sha": "abc123def456" },
                        "base": { "ref": base }
                    }))
                },
            ),
        )
        .route(
            "/repos/:owner/:repo/pulls/:number",
            get(
                |AxumPath((owner, repo, number)): AxumPath<(String, String, u64)>,
                 AxumState(st): AxumState<Arc<MockGithubState>>| async move {
                    let is_merged = *st.merged.lock().expect("lock");
                    Json(serde_json::json!({
                        "number": number,
                        "title": "Warsha release PR",
                        "body": "Body",
                        "state": if is_merged { "closed" } else { "open" },
                        "draft": false,
                        "merged": is_merged,
                        "mergeable": true,
                        "html_url": format!("https://github.com/{owner}/{repo}/pull/{number}"),
                        "head": { "ref": "warsha/run-test", "sha": "abc123def456" },
                        "base": { "ref": "main" }
                    }))
                },
            ),
        )
        .route(
            "/repos/:owner/:repo/commits/:sha/check-runs",
            get(|| async {
                Json(serde_json::json!({
                    "total_count": 1,
                    "check_runs": [
                        {
                            "name": "ci/test",
                            "status": "completed",
                            "conclusion": "success",
                            "html_url": "https://github.com/acme/demo/actions/runs/1"
                        }
                    ]
                }))
            }),
        )
        .route(
            "/repos/:owner/:repo/commits/:sha/status",
            get(|| async {
                Json(serde_json::json!({
                    "state": "success",
                    "statuses": []
                }))
            }),
        )
        .route(
            "/repos/:owner/:repo/pulls/:number/merge",
            put(
                |AxumPath((_owner, _repo, number)): AxumPath<(String, String, u64)>,
                 AxumState(st): AxumState<Arc<MockGithubState>>,
                 headers: HeaderMap,
                 Json(body): Json<serde_json::Value>| async move {
                    let auth = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    st.merged_calls
                        .lock()
                        .expect("lock")
                        .push((auth, number, body));
                    *st.merged.lock().expect("lock") = true;
                    Json(serde_json::json!({
                        "sha": "merged999",
                        "merged": true,
                        "message": "Pull Request successfully merged"
                    }))
                },
            ),
        )
        .with_state(state.clone());

    let std_listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind mock github");
    std_listener.set_nonblocking(true).expect("set nonblocking");
    let addr = std_listener.local_addr().expect("local addr");
    let listener = tokio::net::TcpListener::from_std(std_listener).expect("tokio listener");
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}"), state, handle)
}

fn init_bare_and_local_repo(root: &Path) -> (PathBuf, PathBuf) {
    let bare = root.join("origin.git");
    run_git(&[
        "init",
        "--bare",
        "-b",
        "main",
        "-q",
        &bare.to_string_lossy(),
    ]);

    let local = root.join("local-repo");
    run_git(&[
        "clone",
        "-q",
        &bare.to_string_lossy(),
        &local.to_string_lossy(),
    ]);
    run_git(&["-C", &local.to_string_lossy(), "checkout", "-qb", "main"]);
    run_git(&[
        "-C",
        &local.to_string_lossy(),
        "config",
        "user.name",
        "Warsha Test",
    ]);
    run_git(&[
        "-C",
        &local.to_string_lossy(),
        "config",
        "user.email",
        "test@warsha.local",
    ]);
    std::fs::write(local.join("README.md"), "# Demo\n").expect("write readme");
    run_git(&["-C", &local.to_string_lossy(), "add", "README.md"]);
    run_git(&["-C", &local.to_string_lossy(), "commit", "-qm", "init"]);
    run_git(&[
        "-C",
        &local.to_string_lossy(),
        "push",
        "-q",
        "-u",
        "origin",
        "main",
    ]);
    (bare, local)
}

#[tokio::test]
async fn release_hook_and_pr_merge_gate_lifecycle() {
    let temp = crate::test_util::fresh_tempdir();
    let (base_url, mock_state, server) = spawn_mock_github();
    let (bare, local_repo) = init_bare_and_local_repo(temp.path());

    let (state, store) = test_state_with(temp.path(), |cfg| {
        cfg.github_api_base = Some(base_url.clone());
    })
    .await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();
    seed_pairing(&state, "phone-1").await;
    let paired = paired_ext("phone-1");

    // Store GitHub token via Settings -> Integrations RPC.
    rpc.connect_integration(
        &owner,
        "github".to_string(),
        IntegrationConfig {
            token: Some("ghp_pr_test_token".to_string()),
            ..Default::default()
        },
    )
    .await
    .expect("connect github");

    let project = rpc
        .create_project(
            &owner,
            "Demo Repo".to_string(),
            "Pomodoro timer".to_string(),
            "en".to_string(),
            None,
            None,
            Some(local_repo.to_string_lossy().to_string()),
            Some("https://github.com/acme/demo-app.git".to_string()),
        )
        .await
        .expect("create project");

    let run_id = RunId::new();
    let wt_dir = temp.path().join("run-wt");
    let branch = format!("warsha/run-{run_id}");
    run_git(&[
        "-C",
        &local_repo.to_string_lossy(),
        "worktree",
        "add",
        "-q",
        "-b",
        &branch,
        &wt_dir.to_string_lossy(),
        "main",
    ]);
    std::fs::write(wt_dir.join("index.html"), "<h1>Pomodoro</h1>\n").expect("write index");
    run_git(&[
        "-C",
        &wt_dir.to_string_lossy(),
        "config",
        "user.name",
        "Warsha Test",
    ]);
    run_git(&[
        "-C",
        &wt_dir.to_string_lossy(),
        "config",
        "user.email",
        "test@warsha.local",
    ]);
    run_git(&["-C", &wt_dir.to_string_lossy(), "add", "index.html"]);
    run_git(&[
        "-C",
        &wt_dir.to_string_lossy(),
        "commit",
        "-qm",
        "feat: build pomodoro",
    ]);

    let now = Utc::now();
    let mut artifacts = std::collections::HashMap::new();
    artifacts.insert(
        "idea".to_string(),
        Artifact {
            name: "idea".to_string(),
            content: "Build a clean pomodoro timer page".to_string(),
            stage: Stage::Idea,
            role: Some(Role::PM),
            created_at: now,
            updated_at: now,
            version: 1,
        },
    );
    let run = Run {
        id: run_id,
        project_id: project.id,
        current_stage: Stage::Release,
        gate_states: std::collections::HashMap::new(),
        artifacts,
        created_at: now,
        updated_at: now,
        status: RunStatus::Running,
        budget_cents: None,
        spent_cents: 0,
        worktree_path: Some(wt_dir.to_string_lossy().to_string()),
        worktree_branch: Some(branch.clone()),
        confinement: None,
        run_mode: warsha_core::RunMode::default(),
    };
    store.create_run(&run).await.expect("save run");

    // 1. ReleaseHook pushes branch to `origin` and opens PR on GitHub automatically.
    let hook = crate::rpc_prs::DaemonReleaseHook {
        store: store.clone(),
        secrets: state.secrets.clone(),
        github: state.github.clone(),
        github_api_base: state.config.github_api_base.clone(),
    };
    hook.after_release(ReleaseContext {
        project: project.clone(),
        run_id,
        goal: "Build a clean pomodoro timer page".to_string(),
        worktree_path: Some(wt_dir.clone()),
    })
    .await
    .expect("release hook succeeds");

    // Verify bare origin actually received the pushed branch.
    let ls_remote = Command::new("git")
        .args([
            "--git-dir",
            &bare.to_string_lossy(),
            "rev-parse",
            "--verify",
            &branch,
        ])
        .output()
        .expect("git rev-parse");
    assert!(ls_remote.status.success(), "bare remote must have {branch}");

    let prs = rpc
        .list_pull_requests(&paired, Some(project.id))
        .await
        .expect("paired session can list PRs");
    assert_eq!(prs.len(), 1);
    let pr = &prs[0];
    assert_eq!(pr.pr_number, 42);
    assert_eq!(pr.owner, "acme");
    assert_eq!(pr.repo, "demo-app");
    assert_eq!(pr.head_branch, branch);
    assert_eq!(pr.base_branch, "main");
    assert_eq!(pr.state, PullRequestState::Open);
    assert_eq!(pr.merge_gate_status, MergeGateStatus::Pending);

    // 2. Paired device cannot create, approve, reject, or merge PRs.
    let err = rpc
        .approve_pull_request_merge(&paired, pr.id.clone(), None)
        .await
        .expect_err("paired caller must be forbidden from approving merge");
    assert_eq!(err.code(), auth::rpc_codes::FORBIDDEN);
    let err = rpc
        .merge_pull_request(&paired, pr.id.clone(), None)
        .await
        .expect_err("paired caller must be forbidden from merging");
    assert_eq!(err.code(), auth::rpc_codes::FORBIDDEN);

    // 3. Owner cannot merge before merge gate is approved.
    let err = rpc
        .merge_pull_request(&owner, pr.id.clone(), None)
        .await
        .expect_err("merge must be refused while merge gate is pending");
    assert_eq!(err.code(), auth::rpc_codes::POLICY_REFUSED);
    assert!(mock_state.merged_calls.lock().expect("lock").is_empty());

    // 4. Owner can reject, and merge remains refused.
    let rejected = rpc
        .reject_pull_request_merge(&owner, pr.id.clone(), Some("Needs polish".to_string()))
        .await
        .expect("reject gate");
    assert_eq!(rejected.merge_gate_status, MergeGateStatus::Rejected);
    assert_eq!(rejected.rejected_reason.as_deref(), Some("Needs polish"));
    let err = rpc
        .merge_pull_request(&owner, pr.id.clone(), None)
        .await
        .expect_err("merge must stay refused when rejected");
    assert_eq!(err.code(), auth::rpc_codes::POLICY_REFUSED);

    // 5. Checks RPC fetches GitHub status & check runs.
    let checks = rpc
        .pull_request_checks(&paired, pr.id.clone())
        .await
        .expect("fetch checks");
    assert_eq!(checks.pr_number, 42);
    assert_eq!(checks.checks.len(), 1);
    assert_eq!(checks.checks[0].name, "ci/test");
    assert_eq!(checks.checks[0].conclusion.as_deref(), Some("success"));

    // 6. Owner approves merge gate, then merges PR via mock GitHub.
    let approved = rpc
        .approve_pull_request_merge(&owner, pr.id.clone(), Some(PullRequestMergeMethod::Squash))
        .await
        .expect("approve merge");
    assert_eq!(approved.merge_gate_status, MergeGateStatus::Approved);
    assert!(approved.approved_by.is_some());

    let merged = rpc
        .merge_pull_request(&owner, pr.id.clone(), Some(PullRequestMergeMethod::Squash))
        .await
        .expect("merge succeeds after owner approval");
    assert_eq!(merged.state, PullRequestState::Merged);
    assert!(merged.merged_at.is_some());

    let merge_calls = mock_state.merged_calls.lock().expect("lock");
    assert_eq!(merge_calls.len(), 1);
    assert_eq!(merge_calls[0].0, "Bearer ghp_pr_test_token");
    assert_eq!(merge_calls[0].1, 42);
    assert_eq!(
        merge_calls[0]
            .2
            .get("merge_method")
            .and_then(|v| v.as_str()),
        Some("squash")
    );

    server.abort();
}

#[tokio::test]
async fn release_hook_skips_non_github_projects() {
    let temp = crate::test_util::fresh_tempdir();
    let (_bare, local_repo) = init_bare_and_local_repo(temp.path());
    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Local Only".to_string(),
            "No GitHub URL".to_string(),
            "en".to_string(),
            None,
            None,
            Some(local_repo.to_string_lossy().to_string()),
            None,
        )
        .await
        .expect("create project");

    let hook = crate::rpc_prs::DaemonReleaseHook {
        store: store.clone(),
        secrets: state.secrets.clone(),
        github: None,
        github_api_base: None,
    };
    hook.after_release(ReleaseContext {
        project: project.clone(),
        run_id: RunId::new(),
        goal: "Local".to_string(),
        worktree_path: None,
    })
    .await
    .expect("non-github release hook should be a clean no-op");

    let prs = rpc
        .list_pull_requests(&owner, Some(project.id))
        .await
        .expect("list");
    assert!(prs.is_empty());
}
