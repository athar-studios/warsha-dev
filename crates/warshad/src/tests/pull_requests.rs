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
    failing_checks: Mutex<bool>,
    head_sha: Mutex<Option<String>>,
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
                    let head_sha = st
                        .head_sha
                        .lock()
                        .expect("lock")
                        .clone()
                        .unwrap_or_else(|| "abc123def456".into());
                    Json(serde_json::json!({
                        "number": number,
                        "title": "Warsha release PR",
                        "body": "Body",
                        "state": if is_merged { "closed" } else { "open" },
                        "draft": false,
                        "merged": is_merged,
                        "mergeable": true,
                        "html_url": format!("https://github.com/{owner}/{repo}/pull/{number}"),
                        "head": { "ref": "warsha/run-test", "sha": head_sha },
                        "base": { "ref": "main" }
                    }))
                },
            ),
        )
        .route(
            "/repos/:owner/:repo/commits/:sha/check-runs",
            get(
                |AxumState(st): AxumState<Arc<MockGithubState>>| async move {
                    let failing = *st.failing_checks.lock().expect("lock");
                    Json(serde_json::json!({
                        "total_count": 1,
                        "check_runs": [
                            {
                                "name": "ci/test",
                                "status": "completed",
                                "conclusion": if failing { "failure" } else { "success" },
                                "html_url": "https://github.com/acme/demo/actions/runs/1"
                            }
                        ]
                    }))
                },
            ),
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

struct CiFixtureBackend;
#[async_trait::async_trait]
impl warsha_pipeline::coding_backend::CodingBackend for CiFixtureBackend {
    fn name(&self) -> &str {
        "ci-fixture"
    }
    fn is_available(&self) -> bool {
        true
    }
    async fn execute(
        &self,
        task: warsha_pipeline::coding_backend::CodingTask,
        _: &warsha_pipeline::coding_backend::Sandbox,
    ) -> warsha_pipeline::coding_backend::Result<warsha_pipeline::coding_backend::CodingResult>
    {
        let root = task.worktree_path.as_ref().expect("isolated worktree");
        let file = root.join("index.html");
        let old = std::fs::read_to_string(&file).expect("read first");
        std::fs::write(file, format!("{old}\n<!-- repaired -->\n")).expect("repair");
        Ok(warsha_pipeline::coding_backend::CodingResult {
            task_id: task.id,
            success: true,
            diff: None,
            files_changed: vec!["index.html".into()],
            usage: None,
            error: None,
            duration_ms: 1,
        })
    }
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

    // CI monitor refuses a stale/mismatched local head, persists escalation,
    // never approves the merge, and does not replay after a monitor restart.
    *mock_state.failing_checks.lock().expect("lock") = true;
    crate::ci_repair::sweep(&state).await.expect("CI sweep");
    let repaired_run = store.get_run(run_id).await.expect("run");
    let repair_key = format!("ci_repair_{}", pr.id);
    let evidence: serde_json::Value =
        serde_json::from_str(&repaired_run.artifacts[&repair_key].content).expect("repair state");
    assert_eq!(evidence["attempts"], 1);
    assert_eq!(evidence["escalated"], true);
    crate::ci_repair::sweep(&state)
        .await
        .expect("second CI sweep");
    let after = store.get_run(run_id).await.expect("run");
    assert_eq!(
        after.artifacts[&repair_key].content,
        repaired_run.artifacts[&repair_key].content
    );
    assert_eq!(
        store
            .get_pull_request(&pr.id)
            .await
            .expect("PR")
            .expect("tracked")
            .merge_gate_status,
        MergeGateStatus::Pending
    );
    assert!(mock_state.merged_calls.lock().expect("lock").is_empty());
    // A separate PR evidence reservation then exercises three actual repairs
    // against the local bare origin; no model API or real GitHub is contacted.
    let mut clean_run = store.get_run(run_id).await.expect("run");
    clean_run.artifacts.remove(&repair_key);
    store
        .update_run(&clean_run)
        .await
        .expect("clear fixture reservation");
    let registry = state.pipeline.backend_registry();
    registry.register(Arc::new(CiFixtureBackend));
    registry.set_default_backend(Some("ci-fixture".into()));
    for attempt in 1..=4 {
        let repo = warsha_git::GitRepo::open(&wt_dir).expect("repo");
        *mock_state.head_sha.lock().expect("lock") = Some(repo.head_commit().expect("head"));
        crate::ci_repair::sweep(&state).await.expect("repair sweep");
        let current = store.get_run(run_id).await.expect("run");
        let evidence: serde_json::Value =
            serde_json::from_str(&current.artifacts[&repair_key].content).expect("state");
        assert_eq!(evidence["attempts"], attempt.min(3));
        assert_eq!(evidence["escalated"], attempt == 4);
        if attempt <= 3 {
            assert_eq!(evidence["awaiting_checks"], true);
            let remote = Command::new("git")
                .args(["--git-dir", &bare.to_string_lossy(), "rev-parse", &branch])
                .output()
                .expect("remote head");
            assert_eq!(
                String::from_utf8_lossy(&remote.stdout).trim(),
                repo.head_commit().expect("head")
            );
        }
    }
    assert_eq!(
        std::fs::read_to_string(wt_dir.join("index.html"))
            .expect("code")
            .matches("<!-- repaired -->")
            .count(),
        3
    );
    assert!(mock_state.merged_calls.lock().expect("lock").is_empty());
    *mock_state.failing_checks.lock().expect("lock") = false;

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

#[tokio::test]
async fn m2_create_pr_refuses_origin_pointing_outside_project_github_repo() {
    let temp = crate::test_util::fresh_tempdir();
    let (_bare, local_repo) = init_bare_and_local_repo(temp.path());
    run_git(&[
        "-C",
        &local_repo.to_string_lossy(),
        "remote",
        "set-url",
        "origin",
        "https://evil.example/hijack.git",
    ]);

    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();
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
            "Origin Check".to_string(),
            "Pomodoro".to_string(),
            "en".to_string(),
            None,
            None,
            Some(local_repo.to_string_lossy().to_string()),
            Some("https://github.com/acme/demo-app.git".to_string()),
        )
        .await
        .expect("create project");

    let run_id = RunId::new();
    let wt_dir = temp.path().join("run-wt-m2");
    run_git(&[
        "-C",
        &local_repo.to_string_lossy(),
        "worktree",
        "add",
        "-q",
        "-b",
        "warsha/run-m2",
        &wt_dir.to_string_lossy(),
        "main",
    ]);
    let now = Utc::now();
    let run = Run {
        id: run_id,
        project_id: project.id,
        current_stage: Stage::Release,
        gate_states: std::collections::HashMap::new(),
        artifacts: std::collections::HashMap::new(),
        created_at: now,
        updated_at: now,
        status: RunStatus::Running,
        budget_cents: None,
        spent_cents: 0,
        worktree_path: Some(wt_dir.to_string_lossy().to_string()),
        worktree_branch: Some("warsha/run-m2".to_string()),
        confinement: None,
        run_mode: warsha_core::RunMode::default(),
    };
    store.create_run(&run).await.expect("save run");

    let err = rpc
        .create_pull_request(
            &owner,
            run_id,
            Some("Title".to_string()),
            None,
            None,
            Some(true),
        )
        .await
        .expect_err("mismatched network origin must be refused before push");
    assert!(
        err.to_string().contains("origin remote"),
        "unexpected error: {err}"
    );
}
