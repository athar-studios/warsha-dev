use super::*;

#[tokio::test]
async fn runs_resume_requires_authorization_and_allows_session() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Resume Auth Project".to_string(),
            "Test auth on runs.resume".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");
    let run = rpc
        .start_run(
            &owner,
            project.id,
            "Idea for resume auth".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("run started");

    // Anonymous caller must be refused with unauthorized.
    let unauth_err = rpc
        .resume_run(&anonymous_ext(), run.id)
        .await
        .expect_err("unauthenticated runs.resume must be refused");
    assert_eq!(
        rpc_error_code(&unauth_err),
        auth::rpc_codes::UNAUTHENTICATED
    );

    // Pause the run via interruption recovery: default paired sessions cannot steer,
    // while an explicitly authorized steering pairing can resume the paused run.
    store.recover_interrupted_runs().await.unwrap();
    let device = DeviceId::new().to_string();
    seed_pairing(&rpc.state, &device).await;
    let paired = paired_ext(&device);
    let paired_err = rpc
        .resume_run(&paired, run.id)
        .await
        .expect_err("default paired session without steering permission must be refused");
    assert_eq!(rpc_error_code(&paired_err), auth::rpc_codes::FORBIDDEN);

    let steering_device = DeviceId::new().to_string();
    seed_pairing(&rpc.state, &steering_device).await;
    rpc.state
        .pairings
        .write()
        .await
        .set_can_steer(&steering_device, true)
        .expect("grant steering");
    let mut steering_ext = RpcExtensions::new();
    steering_ext.insert(auth::Actor::paired(
        &warsha_pipeline::PhonePairing::new(&steering_device, "a-pairing-secret", 1_700_000_000)
            .with_steering(true),
    ));
    let resumed = rpc
        .resume_run(&steering_ext, run.id)
        .await
        .expect("explicit steering session can resume a paused run");
    assert_eq!(resumed.status, RunStatus::Running);
}

#[tokio::test]
async fn runs_resume_resumes_paused_run_after_change_request() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Change Request Loop Project".to_string(),
            "Test change-request resume".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");
    let run = rpc
        .start_run(
            &owner,
            project.id,
            "Clinic booking app".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("run started");

    // Advance Idea -> GateA.
    let at_gate = rpc
        .advance_run(&owner, run.id)
        .await
        .expect("advance to GateA");
    assert_eq!(at_gate.current_stage, Stage::GateA);

    // Request changes -> run pauses at GateA with ChangesRequested.
    let paused = rpc
        .request_changes(
            &owner,
            run.id,
            Stage::GateA,
            "Add bilingual receipts".to_string(),
            None,
        )
        .await
        .expect("request_changes succeeds");
    assert_eq!(paused.status, RunStatus::Paused);

    // Resume via runs.resume -> re-opens GateA to Pending and re-runs producing stage.
    let resumed = rpc
        .resume_run(&owner, run.id)
        .await
        .expect("runs.resume succeeds");
    assert_eq!(resumed.status, RunStatus::Running);
    assert_eq!(resumed.current_stage, Stage::GateA);
    assert_eq!(resumed.gate_states[&Stage::GateA], GateState::Pending);

    // Approving GateA now succeeds.
    let approved = rpc
        .approve_gate(&owner, run.id, Stage::GateA, None)
        .await
        .expect("approve after resume succeeds");
    assert!(matches!(
        approved.gate_states[&Stage::GateA],
        GateState::Approved { .. }
    ));
}

#[tokio::test]
async fn runs_resume_gate_c_changes_requested_reruns_coder_then_reviewer() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;

    for &role in Role::all() {
        state.providers.write().await.set_role_routing(RoleRouting {
            role,
            targets: vec![RoutingTarget {
                provider_id: "mock".to_string(),
                model_id: "mock-model".to_string(),
                weight: 100,
            }],
            fallback_enabled: false,
            budget_cents_per_run: None,
        });
    }

    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Gate C Resume Project".to_string(),
            "Test Gate C change-request resume".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");
    let run = rpc
        .start_run(
            &owner,
            project.id,
            "Web application".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("run started");

    // Advance to GateA -> Approve GateA
    let at_gate_a = rpc
        .advance_run(&owner, run.id)
        .await
        .expect("advance to GateA");
    assert_eq!(at_gate_a.current_stage, Stage::GateA);
    rpc.approve_gate(&owner, run.id, Stage::GateA, None)
        .await
        .expect("approve GateA");

    // Advance to GateB -> Approve GateB
    let at_gate_b = rpc
        .advance_run(&owner, run.id)
        .await
        .expect("advance to GateB");
    assert_eq!(at_gate_b.current_stage, Stage::GateB);
    rpc.approve_gate(&owner, run.id, Stage::GateB, None)
        .await
        .expect("approve GateB");

    // Advance through Design -> Plan -> Code -> Review -> GateC
    let at_gate_c = rpc
        .advance_run(&owner, run.id)
        .await
        .expect("advance to GateC");
    assert_eq!(at_gate_c.current_stage, Stage::GateC);
    assert_eq!(at_gate_c.gate_states[&Stage::GateC], GateState::Pending);

    // Count sessions for Coder and Reviewer before resume
    let sessions_before = store
        .list_sessions_by_run(run.id)
        .await
        .expect("list sessions");
    let coder_sessions_before = sessions_before
        .iter()
        .filter(|s| s.role == Role::Coder)
        .count();
    let reviewer_sessions_before = sessions_before
        .iter()
        .filter(|s| s.role == Role::Reviewer)
        .count();
    assert_eq!(coder_sessions_before, 1, "coder ran once before Gate-C");
    assert_eq!(
        reviewer_sessions_before, 1,
        "reviewer ran once before Gate-C"
    );

    // Request changes at GateC
    let paused = rpc
        .request_changes(
            &owner,
            run.id,
            Stage::GateC,
            "Missing core implementation".to_string(),
            None,
        )
        .await
        .expect("request_changes succeeds");
    assert_eq!(paused.status, RunStatus::Paused);

    // Resume via runs.resume -> re-runs Coder, then re-runs Reviewer, then stops at GateC
    let resumed = rpc
        .resume_run(&owner, run.id)
        .await
        .expect("runs.resume succeeds");
    assert_eq!(resumed.status, RunStatus::Running);
    assert_eq!(resumed.current_stage, Stage::GateC);
    assert_eq!(resumed.gate_states[&Stage::GateC], GateState::Pending);

    // Verify Coder and Reviewer both re-executed
    let sessions_after = store
        .list_sessions_by_run(run.id)
        .await
        .expect("list sessions");
    let coder_sessions_after = sessions_after
        .iter()
        .filter(|s| s.role == Role::Coder)
        .count();
    let reviewer_sessions_after = sessions_after
        .iter()
        .filter(|s| s.role == Role::Reviewer)
        .count();
    assert_eq!(
        coder_sessions_after, 2,
        "coder must re-run on Gate-C resume"
    );
    assert_eq!(
        reviewer_sessions_after, 2,
        "reviewer must re-run on Gate-C resume"
    );

    // Approving GateC now succeeds
    let approved = rpc
        .approve_gate(&owner, run.id, Stage::GateC, None)
        .await
        .expect("approve GateC succeeds");
    assert!(matches!(
        approved.gate_states[&Stage::GateC],
        GateState::Approved { .. }
    ));
}

#[tokio::test]
async fn runs_resume_budget_paused_run_succeeds_after_budget_set() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Budget Resume Project".to_string(),
            "Test budget pause & resume".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");
    let run = rpc
        .start_run(
            &owner,
            project.id,
            "Budgeted project".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("run started");

    // Simulate a budget-paused run (spent_cents == 100, budget_cents == 100).
    let (mut stored, v) = store.get_run_versioned(run.id).await.unwrap();
    stored.budget_cents = Some(100);
    stored.spent_cents = 100;
    stored.status = RunStatus::Paused;
    store.update_run_cas(&stored, v).await.unwrap();

    // Resuming before increasing budget fails.
    let err = rpc
        .resume_run(&owner, run.id)
        .await
        .expect_err("runs.resume must refuse while budget is exceeded");
    assert!(
        err.message().contains("Budget exceeded"),
        "unexpected error: {}",
        err.message()
    );

    // Increase budget via budget.set RPC.
    rpc.set_budget(&owner, project.id, 500)
        .await
        .expect("budget.set succeeds");

    // Now runs.resume succeeds.
    let resumed = rpc
        .resume_run(&owner, run.id)
        .await
        .expect("runs.resume succeeds after budget.set");
    assert_eq!(resumed.status, RunStatus::Running);
    assert_eq!(resumed.current_stage, Stage::GateA);
}

#[tokio::test]
async fn daemon_restart_recovers_interrupted_run_and_runs_resume_resumes_it() {
    let temp = crate::test_util::fresh_tempdir();
    let data_dir = temp.path().to_path_buf();

    let run_id = {
        let store = Store::open_at(data_dir.join("warsha.db"))
            .await
            .expect("store opens");
        let now = Utc::now();
        let project = Project {
            id: ProjectId::new(),
            name: "Restart Recovery Project".to_string(),
            description: "Verify restart recovery".to_string(),
            language: "en".to_string(),
            created_at: now,
            updated_at: now,
            repo_path: None,
            repo_url: None,
            ..Default::default()
        };
        store.create_project(&project).await.unwrap();

        let mut gate_states = HashMap::new();
        for stage in Stage::all() {
            if stage.is_gate() {
                gate_states.insert(*stage, GateState::Pending);
            }
        }
        let run = Run {
            id: RunId::new(),
            project_id: project.id,
            current_stage: Stage::Idea,
            gate_states: HashMap::new(),
            run_mode: warsha_core::RunMode::Agent,
            artifacts: HashMap::new(),
            created_at: now,
            updated_at: now,
            status: RunStatus::Running,
            budget_cents: None,
            spent_cents: 0,
            worktree_path: None,
            worktree_branch: None,
            confinement: None,
        };
        store.create_run(&run).await.unwrap();
        run.id
    };

    // Re-open / start daemon state over the existing data directory.
    let (state, store) = test_state(&data_dir).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    // Check that runs.get sees status = paused.
    let reloaded = rpc.get_run(&owner, run_id).await.unwrap();
    assert_eq!(reloaded.status, RunStatus::Paused);

    // Check that runs.events carries an {action: run_interrupted} event.
    let events = store.get_events(run_id).await.unwrap();
    assert!(events
        .iter()
        .any(|e| e.payload["action"] == "run_interrupted"));

    // Call runs.resume to resume the interrupted run.
    let resumed = rpc.resume_run(&owner, run_id).await.unwrap();
    assert_eq!(resumed.status, RunStatus::Running);
}
