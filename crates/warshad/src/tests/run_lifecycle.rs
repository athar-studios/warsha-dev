use super::*;

/// Proving test for watchdog / intake hang: `runs.cancel` promptly interrupts a hung provider dispatch.
#[tokio::test]
async fn cancel_during_hung_stage_stops_promptly() {
    let temp = crate::test_util::fresh_tempdir();
    let data_dir = temp.path().join("data");

    let mut router = ProviderRouter::new();
    // Long stage timeout (60s) so it would definitely hang without prompt cancellation
    router.set_dispatch_timeout(std::time::Duration::from_secs(60));
    let hung = warsha_providers::MockProvider::new("hung-provider").with_hang();
    router.register_provider(Box::new(hung));
    let mock = warsha_providers::MockProvider::new("mock");
    router.register_provider(Box::new(mock));
    router.set_role_routing(RoleRouting {
        role: Role::Intake,
        targets: vec![RoutingTarget {
            provider_id: "mock".to_string(),
            model_id: "mock-model".to_string(),
            weight: 100,
        }],
        fallback_enabled: false,
        budget_cents_per_run: None,
    });
    router.set_role_routing(RoleRouting {
        role: Role::Researcher,
        targets: vec![RoutingTarget {
            provider_id: "hung-provider".to_string(),
            model_id: "mock-model".to_string(),
            weight: 100,
        }],
        fallback_enabled: false,
        budget_cents_per_run: None,
    });

    let (state, store) = test_state_with_router(&data_dir, router).await;
    let rpc = WarshaRpc::new(state.clone());

    let project = Project {
        id: ProjectId::new(),
        name: "Hung Stage Cancel Project".to_string(),
        description: "Test".to_string(),
        language: "en".to_string(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        ..Default::default()
    };
    store
        .create_project(&project)
        .await
        .expect("project created");

    // The pipeline's own start, not `runs.start`: the RPC spawns an intake task that
    // commits the brief and advances Idea -> GateA, writing the run row and the
    // Intake session itself. This test overwrites the row to force an approved
    // GateA and then drives `advance_run`, so it must be the only writer; an intake
    // write landing after the overwrite moves the run (and the stage) under it.
    let run = state
        .pipeline
        .start_run(project.id, "test cancel while hanging")
        .await
        .expect("run starts");

    // Approve GateA so advance_run will enter Research stage and execute hung provider
    let mut updated_run = store.get_run(run.id).await.unwrap();
    updated_run.current_stage = Stage::GateA;
    updated_run.gate_states.insert(
        Stage::GateA,
        GateState::Approved {
            by: DeviceId::new(),
            at: Utc::now(),
        },
    );
    store.update_run(&updated_run).await.unwrap();

    let advance_rpc = WarshaRpc::new(state.clone());
    let run_id = run.id;
    let advance_handle =
        tokio::spawn(async move { advance_rpc.advance_run(&owner_ext(), run_id).await });

    // Wait until stage creates a working session
    let mut working = false;
    for _ in 0..50 {
        if let Ok(sessions) = store.list_sessions_by_run(run_id).await {
            if sessions
                .iter()
                .any(|s| s.status == warsha_core::SessionStatus::Working)
            {
                working = true;
                break;
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(working, "stage must have entered Working session");

    // Cancel during hung stage: must return promptly and not wait for 60s timeout
    let canceller = DeviceId::new();
    let cancel_start = std::time::Instant::now();
    let cancel_res = tokio::time::timeout(
        std::time::Duration::from_secs(3),
        rpc.cancel_run(
            &owner_ext_as(canceller),
            run_id,
            Some("hung stage cancelled".to_string()),
        ),
    )
    .await
    .expect("cancel_run must return promptly and not hang");

    let cancelled_run = cancel_res.expect("cancel_run succeeds");
    assert_eq!(cancelled_run.status, RunStatus::Cancelled);
    assert!(
        cancel_start.elapsed() < std::time::Duration::from_secs(2),
        "cancellation took too long: {:?}",
        cancel_start.elapsed()
    );

    // advance_run background task must also resolve promptly
    let advance_outcome = tokio::time::timeout(std::time::Duration::from_secs(2), advance_handle)
        .await
        .expect("advance_run task must resolve promptly on cancellation");
    let advance_res = advance_outcome.expect("advance_run task joined cleanly");
    // Under prompt cancellation, advance_run resolves either with an error (cancellation
    // observed mid-flight) or with the cancelled run (if cancel completed the store CAS
    // update first). In neither case can it return a non-cancelled run or hang.
    match advance_res {
        Ok(advanced_run) => {
            assert_eq!(
                advanced_run.status,
                RunStatus::Cancelled,
                "advance_run resolved with Ok but run was not Cancelled"
            );
        }
        Err(_) => {
            // Cancelled mid-flight before run status updated
        }
    }

    // Verify stored state and events
    let final_run = store.get_run(run_id).await.unwrap();
    assert_eq!(final_run.status, RunStatus::Cancelled);

    let sessions = store.list_sessions_by_run(run_id).await.unwrap();
    assert!(!sessions.is_empty());
    for s in sessions {
        assert_ne!(
            s.status,
            warsha_core::SessionStatus::Working,
            "no session should remain in Working status after cancel"
        );
    }

    let events = store.get_events(run_id).await.unwrap();
    let has_cancelled_event = events.iter().any(|ev| {
        ev.kind == EventKind::RunFinished
            && ev.payload.get("status").and_then(|s| s.as_str()) == Some("cancelled")
    });
    assert!(
        has_cancelled_event,
        "must emit run_finished cancelled event"
    );
}

/// F-R20-1: start_run in Agent/Simple mode executes initial Idea (intake) stage
/// with mock provider, creating a session row, updating brief/idea artifacts,
/// and advancing to GateA for supervisor approval.
#[tokio::test]
async fn start_run_in_agent_mode_executes_intake_and_advances_to_gate_a() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Intake Dispatch Project".to_string(),
            "A test project for intake dispatch".to_string(),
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
            "pomodoro timer with audio alert".to_string(),
            Some("agent".to_string()),
            None,
            Some(2500),
        )
        .await
        .expect("start_run succeeds");

    // M-1: start_run returns Running run immediately
    assert_eq!(
        run.status,
        RunStatus::Running,
        "start_run must return Running run immediately"
    );

    // Poll store until background intake completes and advances to GateA
    let start_time = std::time::Instant::now();
    let mut updated_run = store.get_run(run.id).await.unwrap();
    while start_time.elapsed() < std::time::Duration::from_secs(5) {
        updated_run = store.get_run(run.id).await.unwrap();
        let events = store.get_events(run.id).await.unwrap_or_default();
        if updated_run.current_stage == Stage::GateA
            && events
                .iter()
                .any(|ev| ev.kind == EventKind::StageStarted && ev.stage == Stage::GateA)
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    // Must advance beyond Stage::Idea to Stage::GateA
    assert_eq!(
        updated_run.current_stage,
        Stage::GateA,
        "intake execution must reach GateA"
    );

    // Session row for Intake must exist and be Done
    let sessions = store.list_sessions_by_run(run.id).await.unwrap();
    let intake_session = sessions
        .iter()
        .find(|s| s.role == Role::Intake)
        .expect("intake session must be created");
    assert_eq!(
        intake_session.status,
        warsha_core::SessionStatus::Done,
        "intake session must be Completed (Done)"
    );

    // Brief artifact must exist
    let updated_run = store.get_run(run.id).await.unwrap();
    assert!(
        updated_run.artifacts.contains_key("brief"),
        "brief artifact must be present"
    );
    assert!(
        updated_run.artifacts.contains_key("idea"),
        "idea artifact must be present"
    );

    // Events must include events beyond initial StageStarted: e.g. AgentStep
    // and StageStarted for GateA
    let events = store.get_events(run.id).await.unwrap();
    let has_agent_step = events.iter().any(|ev| {
        ev.kind == EventKind::AgentStep && ev.stage == Stage::Idea && ev.role == Some(Role::Intake)
    });
    assert!(
        has_agent_step,
        "must emit AgentStep event for intake during initial stage execution"
    );

    let started_gate_a = events
        .iter()
        .any(|ev| ev.kind == EventKind::StageStarted && ev.stage == Stage::GateA);
    assert!(started_gate_a, "must emit StageStarted for GateA");
}

/// R21-B2: Unrouted runs.start in Agent mode (no route, no env key, no fake)
/// surfaces Paused + provider_required immediately, without a 180s stall.
#[tokio::test]
async fn unrouted_agent_run_start_pauses_immediately_with_provider_required() {
    let temp = crate::test_util::fresh_tempdir();
    let empty_router = ProviderRouter::new();
    let (state, store) = test_state_with_router(temp.path(), empty_router).await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Unrouted Intake Project".to_string(),
            "A test project for unrouted intake".to_string(),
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
            "unrouted idea".to_string(),
            Some("agent".to_string()),
            None,
            Some(2500),
        )
        .await
        .expect("start_run succeeds");

    // Poll the store briefly (with a short timeout like 2s, NOT 180s watchdog wait)
    // to verify the run records Paused + provider_required immediately. The error
    // event is appended just after the status CAS, so the loop waits for both.
    let start_time = std::time::Instant::now();
    let mut reloaded = store.get_run(run.id).await.unwrap();
    let mut provider_required = false;
    while start_time.elapsed() < std::time::Duration::from_secs(2) {
        reloaded = store.get_run(run.id).await.unwrap();
        let events = store.get_events(run.id).await.unwrap_or_default();
        provider_required = events.iter().any(|ev| {
            ev.kind == EventKind::Error
                && ev.payload.get("action").and_then(|v| v.as_str()) == Some("provider_required")
        });
        if reloaded.status == RunStatus::Paused && provider_required {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    assert_eq!(
        reloaded.status,
        RunStatus::Paused,
        "unrouted run must be Paused immediately, but was {:?}",
        reloaded.status
    );

    assert!(
        provider_required,
        "unrouted run must record Error event with action 'provider_required'"
    );
}

/// The failure transition must rebase a stage snapshot after another run-row writer.
#[tokio::test]
async fn unrouted_agent_run_start_rebases_pause_after_concurrent_budget_write() {
    let temp = crate::test_util::fresh_tempdir();
    let mut router = ProviderRouter::new();
    router.register_provider(Box::new(warsha_providers::MockProvider::new("unrouted")));
    let (state, store) = test_state_with_router(temp.path(), router).await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();
    let project = rpc
        .create_project(
            &owner,
            "CAS pause".into(),
            "".into(),
            "en".into(),
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();

    // Block dispatch until we own the same state lock used by budget/cancel writers.
    // Intake reads its version before taking the router read lock; no timing sleeps.
    let router_guard = state.providers.write().await;
    let run = rpc
        .start_run(
            &owner,
            project.id,
            "unrouted idea".into(),
            Some("agent".into()),
            None,
            Some(2500),
        )
        .await
        .unwrap();
    let ctrl = state.pipeline.control_for(run.id).await;
    let state_guard = ctrl.state_lock.lock().await;
    drop(router_guard);
    tokio::time::timeout(std::time::Duration::from_secs(2), async {
        loop {
            if store
                .list_sessions_by_run(run.id)
                .await
                .unwrap()
                .iter()
                .any(|s| s.role == Role::Intake && s.status == warsha_core::SessionStatus::Failed)
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("unrouted dispatch finishes before the pause acquires state_lock");

    // Exactly the budget writer's read/modify/CAS, under its state_lock. The
    // failure path is queued behind us with the older stage snapshot/version.
    let (mut latest, version) = store.get_run_versioned(run.id).await.unwrap();
    latest.budget_cents = Some(4321);
    let budget_version = store.update_run_cas(&latest, version).await.unwrap();
    drop(state_guard);
    let tasks: Vec<_> = state.intake_tasks.lock().unwrap().drain(..).collect();
    for task in tasks {
        tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .expect("intake settles promptly")
            .unwrap();
    }
    let (persisted, settled_version) = store.get_run_versioned(run.id).await.unwrap();
    assert_eq!(
        persisted.status,
        RunStatus::Paused,
        "pause must survive the stale stage version"
    );
    assert_eq!(
        persisted.budget_cents,
        Some(4321),
        "rebase must preserve the concurrent budget"
    );
    assert_eq!(
        settled_version,
        budget_version + 1,
        "pause must commit on the latest version"
    );
    let events = store.get_events(run.id).await.unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|ev| ev.kind == EventKind::Error
                && ev.payload.get("action").and_then(|v| v.as_str()) == Some("provider_required"))
            .count(),
        1
    );
}

/// F-R20-1: A run stalled at a non-gate stage without any sessions for longer than
/// dispatch_timeout must be reaped by the watchdog to Failed with stage_failed and retry_hint.
#[tokio::test]
async fn watchdog_reaps_stalled_stage_without_sessions() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;

    // Set a short dispatch timeout (1 second)
    state
        .providers
        .write()
        .await
        .set_dispatch_timeout(std::time::Duration::from_secs(1));

    let project = Project {
        id: ProjectId::new(),
        name: "Stall Test Project".to_string(),
        description: "Testing stall watchdog".to_string(),
        language: "en".to_string(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        ..Default::default()
    };
    store.create_project(&project).await.unwrap();

    let stalled_run = Run {
        id: RunId::new(),
        project_id: project.id,
        current_stage: Stage::Idea,
        gate_states: HashMap::new(),
        artifacts: HashMap::new(),
        created_at: Utc::now() - chrono::Duration::seconds(10),
        updated_at: Utc::now() - chrono::Duration::seconds(10),
        status: RunStatus::Running,
        budget_cents: Some(1000),
        spent_cents: 0,
        worktree_path: None,
        worktree_branch: None,
        confinement: None,
        run_mode: warsha_core::RunMode::Agent,
    };
    store.create_run(&stalled_run).await.unwrap();

    // Verify 0 sessions
    let sessions = store.list_sessions_by_run(stalled_run.id).await.unwrap();
    assert!(sessions.is_empty(), "stalled run has zero sessions");

    // Call check_stale_run
    let reaped = state
        .pipeline
        .check_stale_run(stalled_run.id)
        .await
        .expect("check_stale_run succeeds");

    assert_eq!(
        reaped.status,
        RunStatus::Failed,
        "watchdog must mark stalled run Failed"
    );

    // Verify error event with retry_hint
    let events = store.get_events(stalled_run.id).await.unwrap();
    let error_event = events
        .iter()
        .find(|ev| ev.kind == EventKind::Error)
        .expect("watchdog must emit Error event");
    assert_eq!(
        error_event.payload.get("action").and_then(|v| v.as_str()),
        Some("stage_failed")
    );
    assert_eq!(
        error_event
            .payload
            .get("retry_hint")
            .and_then(|v| v.as_str()),
        Some("Check model provider configuration and retry stage")
    );

    let finished_event = events
        .iter()
        .find(|ev| ev.kind == EventKind::RunFinished)
        .expect("watchdog must emit RunFinished event");
    assert_eq!(
        finished_event
            .payload
            .get("status")
            .and_then(|v| v.as_str()),
        Some("failed")
    );
}

#[tokio::test]
async fn active_run_with_fresh_working_session_is_not_reaped() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;

    // Set a short dispatch timeout (1 second)
    state
        .providers
        .write()
        .await
        .set_dispatch_timeout(std::time::Duration::from_secs(1));

    let project = Project {
        id: ProjectId::new(),
        name: "Fresh Session Test Project".to_string(),
        description: "Testing active run watchdog immunity".to_string(),
        language: "en".to_string(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        ..Default::default()
    };
    store.create_project(&project).await.unwrap();

    // Run updated_at is older than the 1s timeout (10s ago)
    let active_run = Run {
        id: RunId::new(),
        project_id: project.id,
        current_stage: Stage::Idea,
        gate_states: HashMap::new(),
        artifacts: HashMap::new(),
        created_at: Utc::now() - chrono::Duration::seconds(10),
        updated_at: Utc::now() - chrono::Duration::seconds(10),
        status: RunStatus::Running,
        budget_cents: Some(1000),
        spent_cents: 0,
        worktree_path: None,
        worktree_branch: None,
        confinement: None,
        run_mode: warsha_core::RunMode::Agent,
    };
    store.create_run(&active_run).await.unwrap();

    // Create a fresh Working session (started_at = now, well within 1s timeout)
    let session = warsha_core::Session {
        id: warsha_core::SessionId::new(),
        run_id: Some(active_run.id),
        project_id: project.id,
        role: Role::Intake,
        backend: "native".to_string(),
        provider: "test-provider".to_string(),
        model: "test-model".to_string(),
        status: warsha_core::SessionStatus::Working,
        started_at: Utc::now(),
        ended_at: None,
        parent_session_id: None,
        cli_session_id: None,
    };
    store.create_session(&session).await.unwrap();

    // Call check_stale_run
    let checked = state
        .pipeline
        .check_stale_run(active_run.id)
        .await
        .expect("check_stale_run succeeds");

    assert_eq!(
        checked.status,
        RunStatus::Running,
        "watchdog must NOT reap run with active fresh working session"
    );

    // Verify session is still Working
    let sessions = store.list_sessions_by_run(active_run.id).await.unwrap();
    assert_eq!(sessions[0].status, warsha_core::SessionStatus::Working);

    // Verify no error events emitted
    let events = store.get_events(active_run.id).await.unwrap();
    assert!(
        !events.iter().any(|ev| ev.kind == EventKind::Error),
        "no error events should be emitted for healthy active run"
    );
}

/// A completed interview writes one provisioning row per rostered agent.
///
/// The walk is the desktop order: `projects.create`, then `interview.start` and
/// `interview.turn` on the real handlers, then `secretary.provisioning.list`.
/// The provider is the in-process mock. No key, no network.
#[tokio::test]
async fn secretary_interview_completion_writes_one_provisioning_row_per_rostered_agent() {
    let temp = crate::test_util::fresh_tempdir();
    let mut router = ProviderRouter::new();
    router.register_provider(Box::new(warsha_providers::MockProvider::new("mock")));
    router.set_role_routing(RoleRouting {
        role: Role::Secretary,
        targets: vec![RoutingTarget {
            provider_id: "mock".to_string(),
            model_id: "mock-model".to_string(),
            weight: 100,
        }],
        fallback_enabled: false,
        budget_cents_per_run: None,
    });
    let (state, store) = test_state_with_router(temp.path(), router).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();

    let project = rpc
        .create_project(
            &owner,
            "Payments bakery".to_string(),
            "A checkout for a bakery".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");

    let start = rpc
        .interview_start(&owner, project.id, None)
        .await
        .expect("interview starts");
    assert!(
        matches!(
            start,
            crate::secretary::TurnOutcome::NextQuestion {
                topic: crate::secretary::Topic::Audience,
                ..
            }
        ),
        "a fresh interview asks the audience first"
    );

    // Topic order is fixed: audience, problem, status quo, scope, constraints,
    // success, non-goals. The mock answers are not JSON, so each reply lands in
    // the active slot. Payments plus a dashboard hire Security and the data expert.
    let replies = [
        "Bakery owners who take card payments",
        "Checkout fails when the card reader drops",
        "A paper book and a card machine, which lose the sale",
        "Card checkout, a daily sales dashboard",
        "Offline-first, Arabic RTL, under $20/month",
        "Complete a card payment without a dropped sale",
        "No payroll in v1",
    ];
    let mut done = false;
    for reply in replies {
        let outcome = rpc
            .interview_turn(&owner, project.id, reply.to_string())
            .await
            .expect("interview turn");
        if matches!(outcome, crate::secretary::TurnOutcome::Done { .. }) {
            done = true;
            break;
        }
    }
    assert!(done, "the seventh turn presents the roster");

    let rows = rpc
        .secretary_provisioning_list(&owner, project.id)
        .await
        .expect("provisioning list");
    let stored = store
        .list_provisioning(project.id.0)
        .await
        .expect("store read");
    assert_eq!(rows, stored, "the RPC is the store read the desktop uses");

    let ids: Vec<&str> = rows.iter().map(|row| row.agent_id.as_str()).collect();
    assert_eq!(
        ids,
        vec![
            "builtin/secretary",
            "engineering/engineering-devops-automator",
            "engineering/engineering-software-architect",
            "product/product-manager",
            "security/security-appsec-engineer",
            "support/support-analytics-reporter",
            "testing/testing-reality-checker"
        ],
        "one row per rostered agent, ordered by agent id"
    );
    for row in &rows {
        assert!(!row.skills.is_empty(), "{} has skills", row.agent_id);
        assert!(!row.source.is_empty(), "{} has a source", row.agent_id);
        assert!(row.audited, "{} is audited", row.agent_id);
        assert!(
            !row.source.contains("sk-"),
            "{} source is not a secret",
            row.agent_id
        );
    }
    let secretary = rows
        .iter()
        .find(|row| row.agent_id == "builtin/secretary")
        .expect("secretary row");
    assert!(
        secretary.tools.is_empty(),
        "the catalog assigns the Secretary no tools, and that empty assignment is stored"
    );
    assert!(rows
        .iter()
        .any(|row| row.agent_id != "builtin/secretary" && !row.tools.is_empty()));
    assert_eq!(
        rows.iter()
            .find(|row| row.agent_id == "security/security-appsec-engineer")
            .map(|row| row.role.as_str()),
        Some("security")
    );
    assert_eq!(
        rows.iter()
            .find(|row| row.agent_id == "support/support-analytics-reporter")
            .map(|row| row.role.as_str()),
        Some("researcher")
    );
}

fn routing_with(
    role: &str,
    budget: Option<u64>,
    daily: Option<u64>,
) -> crate::api::RoleRoutingConfig {
    crate::api::RoleRoutingConfig {
        role: role.to_string(),
        targets: vec![crate::api::RoutingTargetConfig {
            provider_id: "mock".to_string(),
            model_id: "mock-model".to_string(),
            weight: 100,
        }],
        fallback_enabled: false,
        budget_cents_per_run: budget,
        daily_spend_cap_cents: daily,
    }
}

/// Hands-on finding 3: a small per-run budget on any OTHER role used to become the
/// Secretary's daily cap, so one cheap Coder budget shut every interview.
#[tokio::test]
async fn another_roles_small_budget_does_not_shrink_the_secretary_daily_cap() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    {
        let mut routings = state.role_routings.write().await;
        routings.insert(Role::Coder, routing_with("coder", Some(1), None));
        routings.insert(Role::QA, routing_with("qa", Some(0), None));
    }
    assert_eq!(
        rpc.secretary_daily_cap_cents().await,
        crate::secretary::DEFAULT_SECRETARY_DAILY_CAP_CENTS,
        "only the Secretary's own configuration may set the Secretary cap"
    );
    // The Secretary's own per-run budget is not the daily cap either.
    state
        .role_routings
        .write()
        .await
        .insert(Role::Secretary, routing_with("secretary", Some(2), None));
    assert_eq!(
        rpc.secretary_daily_cap_cents().await,
        crate::secretary::DEFAULT_SECRETARY_DAILY_CAP_CENTS
    );
}

/// An explicit Secretary-only daily cap still wins over the default.
#[tokio::test]
async fn an_explicit_secretary_daily_cap_is_honoured() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    state
        .role_routings
        .write()
        .await
        .insert(Role::Secretary, routing_with("secretary", None, Some(7)));
    assert_eq!(rpc.secretary_daily_cap_cents().await, 7);
}
