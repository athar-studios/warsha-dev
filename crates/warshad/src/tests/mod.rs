use super::*;
use warsha_providers::{InMemorySecretStore, OneClickProvider};

#[cfg(unix)]
mod clean1_swarm;
mod project_source;
mod pull_requests;

mod e2e_backend_batch;
mod runs_resume;

mod runs_start_budget;

mod runs_followup;

mod provider_truth;

pub(crate) mod agent_lock;

/// KEEL K5b: plugins go through the process policy, and a launch gets only the
/// environment its row names.
mod spawn_hardening;

/// R-BRIDGE-B3a on the daemon side: the two RPCs, the audit trail, redaction,
/// resolution through `mcp.permissions.set`, and the fact that a grant dies with
/// the process.
mod mcp_approval;

/// R-EXT-2: the agent MCP tool call is on the run's stream (T1–T4), a loop with no
/// recorder is unchanged (T5), and a run's end is exactly one `run_finished` (T6/T8).
///
/// The transport is the in-process double the B3b fixtures use — records the call,
/// never starts a process, never reaches a network — and the model is the mock
/// provider, so nothing here spends or dials.
mod agent_tool_events;

mod daemon_config;
mod gates;
mod log_capture;
mod pairing_auth;
mod plugin_errors;
mod preview_lifecycle;
mod process_mcp;
mod provider_cooldown;
mod provider_models;
mod read_tiers;
mod run_lifecycle;
mod run_rpcs;
mod skills_catalog;
mod startup_logging;
use log_capture::{capture_subscriber, LogCapture};

/// A daemon state over a temporary store, plus the store so a test can write
/// the project and run the RPC reads.
pub(super) async fn test_state(data_dir: &Path) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_with(data_dir, |_| {}).await
}

/// The same state with a configuration the test names.
///
/// `configure` runs before the sessions and the ceilings are built from the
/// configuration, so a test that wants a command allowed by the process policy or
/// a bucket small enough to overflow in one loop gets exactly that.
async fn test_state_with(
    data_dir: &Path,
    configure: impl FnOnce(&mut DaemonConfig),
) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_custom(data_dir, configure, None).await
}

async fn test_state_with_custom_settings(
    data_dir: &Path,
    settings: Arc<SettingsStore>,
) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_custom(data_dir, |_| {}, Some(settings)).await
}

async fn test_state_custom(
    data_dir: &Path,
    configure: impl FnOnce(&mut DaemonConfig),
    custom_settings: Option<Arc<SettingsStore>>,
) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_with_seams(data_dir, configure, custom_settings, None, None).await
}

/// The same state with the two seams a repair test has to observe replaced.
///
/// `secrets` is what lets a test count keychain reads — R-KEEL row 5 says the
/// refusal of a foreign account must happen *before* that account is read, which
/// no observable state proves on its own — and `mcp` is what lets a test count
/// transport calls, which is how row 6 proves a refused RPC never reached one.
/// Both default to the real test doubles.
pub(super) async fn test_state_with_seams(
    data_dir: &Path,
    configure: impl FnOnce(&mut DaemonConfig),
    custom_settings: Option<Arc<SettingsStore>>,
    secrets: Option<Arc<dyn SecretStore>>,
    mcp: Option<Arc<dyn McpManager>>,
) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_with_all_seams(data_dir, configure, custom_settings, secrets, mcp, None).await
}

pub(super) async fn test_state_with_router(
    data_dir: &Path,
    router: ProviderRouter,
) -> (Arc<DaemonState>, Arc<Store>) {
    test_state_with_all_seams(
        data_dir,
        |_| {},
        None,
        None,
        None,
        Some(Arc::new(RwLock::new(router))),
    )
    .await
}

pub(super) async fn test_state_with_all_seams(
    data_dir: &Path,
    configure: impl FnOnce(&mut DaemonConfig),
    custom_settings: Option<Arc<SettingsStore>>,
    secrets: Option<Arc<dyn SecretStore>>,
    mcp: Option<Arc<dyn McpManager>>,
    custom_providers: Option<Arc<RwLock<ProviderRouter>>>,
) -> (Arc<DaemonState>, Arc<Store>) {
    std::fs::create_dir_all(data_dir).expect("the data directory is made");
    let mut config = DaemonConfig {
        data_dir: data_dir.to_path_buf(),
        auth_token: "test-token".to_string(),
        ..Default::default()
    };
    configure(&mut config);
    let store = Arc::new(
        Store::open_at(data_dir.join("warsha.db"))
            .await
            .expect("the store opens"),
    );
    store
        .recover_interrupted_runs()
        .await
        .expect("interrupted runs recover");
    let providers =
        custom_providers.unwrap_or_else(|| Arc::new(RwLock::new(agent_router_with_mock())));
    let settings = match custom_settings {
        Some(s) => s,
        None => {
            let s = Arc::new(
                SettingsStore::open(&data_dir.join("warsha.db"))
                    .await
                    .expect("the settings open"),
            );
            // The same seeding a real start performs, so a test's daemon answers
            // `harness.list` with the presets it ships and a catalog write has the row
            // under it that production would have.
            wave2::seed_bundled_records(&s)
                .await
                .expect("the bundled catalogs seed");
            s
        }
    };
    let mut pipeline =
        warsha_pipeline::PipelineEngine::new(store.clone(), providers.clone(), settings.clone());

    // The wiring side owns the environment selection: the pipeline never reads
    // `WARSHA_CODING_BACKEND` or names a backend, it only accepts an injected one.
    if let Some(backend) = BackendFactory::from_env() {
        pipeline = pipeline.with_coding_backend(Arc::from(backend));
    }
    let pipeline = Arc::new(pipeline);
    // The same reload a real start performs: the local identity is minted for
    // this process, and every phone already paired into this data dir comes back
    // with it. A test that rebuilds state over the same directory is a restart.
    let devices = Arc::new(
        crate::startup::load_device_registry(&store)
            .await
            .expect("paired devices reload"),
    );
    let identity = devices.local_identity().clone();

    let routines = Arc::new(RwLock::new(RoutineRegistry::new()));
    #[derive(Debug, Default)]
    struct TestRoutineRunner;
    impl RoutineRunner for TestRoutineRunner {
        fn run(
            &self,
            _routine: &Routine,
        ) -> std::result::Result<(), warsha_pipeline::RoutineError> {
            Ok(())
        }
    }
    let routine_runner: Arc<dyn RoutineRunner + Send + Sync> = Arc::new(TestRoutineRunner);
    let routine_scheduler = Arc::new(RoutineScheduler::new(routines.clone(), routine_runner));

    // A hand-built state carries the same session and ceiling wiring a real one
    // does: the daemon's own token is the owner session and speaks as the daemon's
    // device, which is exactly the desktop's situation.
    let sessions = Arc::new(Sessions::new(config.auth_token.clone(), identity.device_id));
    let rates = Arc::new(RateGovernor::new(&config.rate_limits));

    // One spawner for the daemon: the MCP stdio transport starts its server
    // through it and the live preview runs its dev server on it, so `process.list`
    // is the one place that names every child. It carries the configured
    // allow-list, so a restart re-checks the program the RPC edges admitted.
    let processes: Arc<dyn ProcessManager> = InMemoryProcessManager::shared_with_policy(
        CommandPolicy::from_config(&config.allowed_commands),
    );
    let mcp: Arc<dyn McpManager> = match mcp {
        Some(mcp) => mcp,
        None => Arc::new(InMemoryMcpManager::new(processes.clone())),
    };
    let previews = Arc::new(
        LivePreviewManager::new(processes.clone()).with_run_liveness(Arc::new(StoreRunLiveness {
            store: store.clone(),
        })),
    );

    // The agent loop's two seams, wired to the real thing: its file tools run
    // inside `<data_dir>/workspace`, and its model calls go out through the same
    // router the pipeline stages use — a router that now holds the configured
    // providers and the owner's routing, so an Agent-mode turn reaches a model
    // rather than reporting that nothing is wired.
    let default_kit = Arc::new(RwLock::new(default_backend_kit("default")));
    let mcp_permissions = Arc::new(StaticPermissions::new());
    // The same registry a real start builds, over the same daemon summarizer, so
    // a test drives the redaction and the audit trail production runs.
    let mcp_approvals = Arc::new(McpApprovals::new(Some(Box::new(
        mcp_approvals::DaemonSummarizer::new(config.auth_token.clone()),
    ))));
    let agent_loop = build_agent_loop(
        &config.data_dir,
        &config.allowed_commands,
        providers.clone(),
        mcp.clone(),
        mcp_permissions.clone(),
        mcp_approvals.clone(),
        default_kit,
    );

    let loaded_pairings = settings.load_pairings().await.unwrap_or_default();

    let state = Arc::new(DaemonState {
        config,
        store: store.clone(),
        providers,
        pipeline,
        backends: BackendFactory::all_available(),
        github: None,
        devices,
        backend_kits: Arc::new(RwLock::new(HashMap::new())),
        crash_reports: Arc::new(RwLock::new(InMemoryCrashReportStore::new())),
        store_reviews: Arc::new(RwLock::new(InMemoryStoreReviewStore::new())),
        agent_loop,
        mcp_permissions,
        mcp_approvals,
        run_worktrees: Arc::new(RwLock::new(HashMap::new())),
        agent_sessions: Arc::new(RunAgentSessions::new()),
        processes,
        mcp,
        previews,
        settings,
        // The seeded maps are what `start_daemon` builds; a state built by hand
        // starts from the defaults and no rows, which is the same shape.
        run_modes: Arc::new(RwLock::new(
            RunMode::all()
                .into_iter()
                .map(|mode| (mode, RunModeConfig::for_mode(mode)))
                .collect(),
        )),
        preferences: Arc::new(RwLock::new(InMemoryPreferenceStore::new())),
        stored_preferences: Arc::new(RwLock::new(HashMap::new())),
        pairings: Arc::new(RwLock::new(loaded_pairings)),
        // A state built by hand is a state under test: no OS keychain is
        // reached, and a test that adds a provider can read its key back.
        secrets: secrets.unwrap_or_else(|| Arc::new(InMemorySecretStore::new())),
        routines,
        routine_scheduler,
        sessions,
        rates,
        // The offline factory and no routing: a hand-built state is a state under
        // test, and a test that wants a routing sets one through `roles.set`.
        role_routings: Arc::new(RwLock::new(HashMap::new())),
        provider_factory: Arc::new(MockProviderFactory::new()),
        // No listener has bound: a hand-built state is a daemon that is not serving,
        // and `devices.pair-start` refuses rather than advertising a made-up origin.
        pairing_origin: std::sync::OnceLock::new(),
        // A hand-built state has no background pump, so this sequencer stays empty
        // unless a test publishes onto it directly; the live stream is exercised by
        // the real-daemon tests.
        events: Arc::new(EventSequencer::new()),
        start_time: std::time::Instant::now(),
        intake_tasks: Arc::new(std::sync::Mutex::new(Vec::new())),
        health_cache: Arc::new(tokio::sync::Mutex::new(None)),
    });
    (state, store)
}

/// The request extensions a verified **owner** session arrives with.
///
/// This is what the daemon's transport puts on a request after it checked the
/// bearer credential, so a test that calls an RPC with these extensions is in the
/// same position as the desktop app holding the daemon's own token.
pub(super) fn owner_ext() -> RpcExtensions {
    owner_ext_as(DeviceId::new())
}

/// The owner session speaking as a particular device, so a test can name the
/// approver it expects to be recorded.
fn owner_ext_as(device_id: DeviceId) -> RpcExtensions {
    let mut ext = RpcExtensions::new();
    ext.insert(Actor::owner(device_id));
    ext
}

/// The extensions a **paired device** session arrives with.
fn paired_ext(device_id: &str) -> RpcExtensions {
    let mut ext = RpcExtensions::new();
    ext.insert(Actor::paired(&PhonePairing::new(
        device_id,
        "a-pairing-secret",
        1_700_000_000,
    )));
    ext
}

/// Put a pairing in the daemon's store so a paired session is live, not stale.
///
/// `authorize` re-reads the store on every request (PAIR research finding 2), so a
/// test that expects a paired method to succeed has to represent a real pairing.
async fn seed_pairing(state: &DaemonState, device_id: &str) {
    state
        .pairings
        .write()
        .await
        .create_with_expiry(device_id, "a-pairing-secret", 1_700_000_000, None)
        .expect("the test pairing is recorded once");
}

/// The extensions of a request that never authenticated: an empty map, because
/// nothing but the transport can put an actor in one.
fn anonymous_ext() -> RpcExtensions {
    RpcExtensions::new()
}

/// The `code` of a JSON-RPC error, for asserting *which* refusal a caller got.
fn rpc_error_code(error: &jsonrpsee::types::ErrorObjectOwned) -> i32 {
    error.code()
}

/// A run whose own loop the owner approved over the wire, for the per-run turn tests.
///
/// `agent.turn` — the daemon-wide conversation — is retired (OD-E2), so a turn is
/// a run's own loop. `runs.start` builds that loop in Plan mode, and OD-E2b is the
/// wire path out of it: `agent.approve_mode` with the run's id moves the loop the
/// run's next turn executes on. The workspace is the one the run got: it names no
/// repository, so it is the daemon's agent workspace.
async fn approved_agent_run(state: &Arc<DaemonState>, store: &Arc<Store>) -> RunId {
    let project = Project {
        id: ProjectId::new(),
        name: "Agent Turn Project".to_string(),
        description: "Test".to_string(),
        language: "en".to_string(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        ..Default::default()
    };
    store.create_project(&project).await.expect("the project");
    let rpc = WarshaRpc::new(state.clone());
    let run = rpc
        .start_run(
            &owner_ext(),
            project.id,
            "An agent turn".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("the run starts");
    rpc.approve_agent_mode(&owner_ext(), Some(run.id))
        .await
        .expect("the owner approves the run's loop");
    run.id
}

/// A program the process floor can actually start.
///
/// A child now starts with a cleared environment and the fixed minimal PATH,
/// so a test that wants a program to *start* cannot rely on `cargo` being
/// found. A program inside the daemon's data directory needs no lookup — it
/// is the daemon's own scope — and runs on every OS: a shell script on Unix
/// and, on Windows, a copy of this test binary run with `--list` so it lists
/// and exits instead of running the suite again.
fn fixture_program(data_dir: &Path) -> String {
    #[cfg(windows)]
    {
        let target = data_dir.join("fixture-probe.exe");
        std::fs::copy(
            std::env::current_exe().expect("the test binary names itself"),
            &target,
        )
        .expect("the fixture copies");
        target.to_string_lossy().into_owned()
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let target = data_dir.join("fixture-probe.sh");
        std::fs::write(&target, "#!/bin/sh\necho fixture-ok\n").expect("the fixture writes");
        let mut permissions = std::fs::metadata(&target)
            .expect("the fixture exists")
            .permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(&target, permissions).expect("the fixture is executable");
        target.to_string_lossy().into_owned()
    }
}

/// A stored run sitting at pending GateA (with GateB also seeded Pending).
async fn stored_run_with_gate(store: &Arc<Store>, name: &str) -> Run {
    let run = stored_run(store, name, None).await;
    let mut run = store.get_run(run.id).await.expect("the run is readable");
    run.current_stage = Stage::GateA;
    run.gate_states.insert(Stage::GateA, GateState::Pending);
    run.gate_states.insert(Stage::GateB, GateState::Pending);
    store.update_run(&run).await.expect("the gates are pending");
    run
}

/// A provider router with the one mock provider routed for the agent role.
/// `warsha_providers::MockProvider` is the only provider a test may use
/// (AGENTS.md): no key, no network, no spend. Routing it for [`AGENT_ROLE`] is
/// what makes an Agent-mode turn's model path a real router call inside a test.
fn agent_router_with_mock() -> ProviderRouter {
    let mut router = ProviderRouter::new();
    router.register_provider(Box::new(warsha_providers::MockProvider::new("mock")));
    router.set_role_routing(RoleRouting {
        role: AGENT_ROLE,
        targets: vec![RoutingTarget {
            provider_id: "mock".to_string(),
            model_id: "mock-model".to_string(),
            weight: 100,
        }],
        fallback_enabled: false,
        budget_cents_per_run: None,
    });
    router
}

/// Store a project and a run in it, returning the run.
async fn stored_run(store: &Store, name: &str, repo_path: Option<&Path>) -> Run {
    let project = Project {
        id: ProjectId::new(),
        name: name.to_string(),
        description: format!("{name} description"),
        language: "en".to_string(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        repo_path: repo_path.map(|path| path.to_string_lossy().into_owned()),
        ..Default::default()
    };
    store
        .create_project(&project)
        .await
        .expect("the project is stored");

    let run = Run {
        id: RunId::new(),
        project_id: project.id,
        current_stage: Stage::Idea,
        gate_states: HashMap::new(),
        run_mode: warsha_core::RunMode::Agent,
        artifacts: HashMap::new(),
        created_at: Utc::now(),
        updated_at: Utc::now(),
        status: RunStatus::Running,
        budget_cents: None,
        spent_cents: 0,
        worktree_path: None,
        worktree_branch: None,
        confinement: None,
    };
    store.create_run(&run).await.expect("the run is stored");
    run
}

/// The tool name [`mcp_probe_server`] answers `tools/list` with.
const PROBE_TOOL: &str = "read_file";

/// The address [`preview_probe`] prints, as a dev server prints one.
const PROBE_URL: &str = "http://127.0.0.1:5199/";

/// A stdio MCP server, run as a child of this test binary.
///
/// `mcp.connect` now speaks the protocol, so a test server has to answer it.
/// The daemon starts a server with the program and arguments it was given and
/// no environment, so the child identifies itself by `--exact` and answers from
/// the constant above. `--nocapture` is what lets this `println!` reach the pipe
/// the manager reads instead of libtest's in-memory buffer, and the guard makes
/// the probe harmless if a full ignored run ever reaches it.
#[test]
#[ignore = "a child process, not a test"]
fn mcp_probe_server() {
    use std::io::BufRead;

    if !std::env::args().any(|arg| arg == "--exact") {
        return;
    }
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(request) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        let Some(id) = request.get("id").cloned() else {
            continue;
        };
        match request.get("method").and_then(serde_json::Value::as_str) {
            Some("initialize") => println!(
                "{}",
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "protocolVersion": "2024-11-05", "capabilities": {} },
                })
            ),
            Some("tools/list") => println!(
                "{}",
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "tools": [{ "name": PROBE_TOOL }] },
                })
            ),
            Some("tools/call") => {
                let tool_name = request
                    .get("params")
                    .and_then(|p| p.get("name"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                println!(
                    "{}",
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": format!("mcp called {tool_name}") }],
                            "isError": false,
                        }
                    })
                );
            }
            _ => println!(
                "{}",
                serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": "unknown method" },
                })
            ),
        }
    }
}

/// A dev server, run as a child of this test binary: it prints its address and
/// stays up, which is what `preview.start` waits to read.
#[test]
#[ignore = "a child process, not a test"]
fn preview_probe() {
    if !std::env::args().any(|arg| arg == "--exact") {
        return;
    }
    println!("  ➜  Local:   {PROBE_URL}");
    loop {
        std::thread::park();
    }
}

/// The command line that starts one probe of this test binary.
///
/// A preview is given one command line and splits it itself, so a binary path
/// with a space in it would not survive. It does not here, and the pipeline's
/// own preview tests rest on the same assumption.
fn probe_line(test: &str) -> String {
    let exe = std::env::current_exe().expect("the test binary names itself");
    format!(
        "{} --exact tests::{test} --ignored --nocapture",
        exe.display()
    )
}

/// Wait until the intake dispatch `runs.start` spawns in the background (M-1) has
/// settled: the run left the Idea stage, or it stopped running altogether.
///
/// Before M-1 `runs.start` ran intake inline, so a test could read the store the
/// instant it returned. Now the caller returns a Running run at Idea and intake
/// lands a moment later, so a test that cares about the state *after* intake has
/// to wait for it here.
async fn await_intake_settled(store: &Store, run_id: RunId) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if let Ok(run) = store.get_run(run_id).await {
            if run.current_stage != Stage::Idea || run.status != RunStatus::Running {
                return;
            }
        }
        if std::time::Instant::now() >= deadline {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}
