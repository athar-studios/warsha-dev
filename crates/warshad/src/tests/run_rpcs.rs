use super::*;

#[test]
fn the_default_backend_kit_comes_from_the_run_project() {
    let kit = default_backend_kit("Shop");

    assert_eq!(kit.config.kind, BackendKind::PocketBase);
    assert_eq!(kit.config.url, LOCAL_POCKETBASE_URL);
    // The project name, not the run id, names the export and its archive.
    assert_eq!(kit.config.project_name, "Shop");
    assert!(kit.config.enabled_features.is_empty());
    assert!(kit.is_empty());
    assert!(kit.export().sql_dump.contains("-- project: Shop"));
}

/// The loop `runs.start` gives a run with no repository: the daemon's agent
/// workspace, the configured command policy, and the daemon's router and MCP seams.
fn agent_loop_for_run(state: &DaemonState) -> AgentLoop {
    build_agent_loop_in(
        &state.config.data_dir.join(AGENT_WORKSPACE_DIR),
        &state.config.allowed_commands,
        state.providers.clone(),
        state.mcp.clone(),
        state.mcp_permissions.clone(),
        state.mcp_approvals.clone(),
        None,
        Arc::new(RwLock::new(default_backend_kit("run"))),
        None,
    )
}

#[tokio::test]
async fn apply_handoff_writes_the_files_and_reports_the_conflict_and_backup() {
    use warsha_pipeline::ApplyResult;

    let temp = crate::test_util::fresh_tempdir();
    let working_tree = temp.path().join("repo");
    std::fs::create_dir_all(working_tree.join("src")).expect("the working tree is made");
    std::fs::write(working_tree.join("src/lib.rs"), "local edit\n")
        .expect("the local file is written");

    let (state, store) = test_state(&temp.path().join("data")).await;
    let run = stored_run(&store, "Shop", Some(&working_tree)).await;

    // The bundle the remote run sends back, written where handoff.create puts
    // it: the same directory shape, one JSON file per run.
    let bundle = HandoffManager::new().create_bundle(
        &run.id.0.to_string(),
        &[("src/lib.rs", "remote\n"), ("src/new.rs", "new\n")],
    );
    let handoff_dir = temp.path().join("handoff");
    let path = HandoffManager::new()
        .write_bundle(&bundle, &handoff_dir.to_string_lossy())
        .expect("the bundle is written");

    let rpc = WarshaRpc::new(state);
    let summary = rpc
        .apply_handoff(&owner_ext(), path, false)
        .await
        .expect("a bundle with a project repo is applied");
    let result: ApplyResult = serde_json::from_str(&summary).expect("the summary is a result");

    // Remote wins: the conflict is overwritten and still on record.
    assert_eq!(result.applied, vec!["src/lib.rs", "src/new.rs"]);
    assert_eq!(result.conflicts.len(), 1);
    assert_eq!(result.conflicts[0].path, "src/lib.rs");
    assert!(result.requires_gate());
    // The file the two sides agreed nothing about is a plain write.
    assert_eq!(
        std::fs::read_to_string(working_tree.join("src/new.rs")).expect("the new file"),
        "new\n"
    );
    assert_eq!(
        std::fs::read_to_string(working_tree.join("src/lib.rs")).expect("the overwritten file"),
        "remote\n"
    );

    // The summary names the backup directory, and the local edit is in it.
    let backup_dir = result
        .backup_dir
        .as_deref()
        .expect("the summary names the backup directory");
    assert!(Path::new(backup_dir).starts_with(working_tree.join(".warsha-backup")));
    assert_eq!(
        std::fs::read_to_string(Path::new(backup_dir).join("src/lib.rs"))
            .expect("the backup is readable"),
        "local edit\n"
    );
}

#[tokio::test]
async fn apply_handoff_refuses_a_run_with_no_project_repo() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let run = stored_run(&store, "Shop", None).await;

    let bundle = HandoffManager::new().create_bundle(&run.id.0.to_string(), &[("a.rs", "a\n")]);
    let handoff_dir = temp.path().join("handoff");
    let path = HandoffManager::new()
        .write_bundle(&bundle, &handoff_dir.to_string_lossy())
        .expect("the bundle is written");

    let error = WarshaRpc::new(state)
        .apply_handoff(&owner_ext(), path, true)
        .await
        .expect_err("an apply needs a working tree to write into");
    let message = format!("{error:?}");
    assert!(
        message.contains("has no project repo"),
        "unexpected error: {message}"
    );
    // Nothing was written next to the daemon's own bundle file.
    assert!(!handoff_dir.join("a.rs").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn apply_handoff_refuses_symlink_bundle_and_git_internal_targets() {
    let temp = crate::test_util::fresh_tempdir();
    let working_tree = temp.path().join("repo");
    std::fs::create_dir_all(working_tree.join(".git")).expect("create .git");
    std::fs::write(working_tree.join(".git/config"), "[core]\n").expect("write git config");

    let (state, store) = test_state(&temp.path().join("data")).await;
    let run = stored_run(&store, "Shop", Some(&working_tree)).await;
    let rpc = WarshaRpc::new(state);

    let bundle = HandoffManager::new().create_bundle(
        &run.id.0.to_string(),
        &[(".git/config", "[core]\n\tfsmonitor = pwn\n")],
    );
    let handoff_dir = temp.path().join("handoff");
    let path = HandoffManager::new()
        .write_bundle(&bundle, &handoff_dir.to_string_lossy())
        .expect("write bundle");
    let err = rpc
        .apply_handoff(&owner_ext(), path.clone(), false)
        .await
        .expect_err("handoff.apply must refuse .git targets");
    assert!(format!("{err:?}").contains("protected"));

    let symlink_path = temp.path().join("symlink-bundle.json");
    std::os::unix::fs::symlink(&path, &symlink_path).expect("symlink bundle");
    let err = rpc
        .apply_handoff(
            &owner_ext(),
            symlink_path.to_string_lossy().into_owned(),
            false,
        )
        .await
        .expect_err("handoff.apply must refuse symlink bundle path");
    assert!(format!("{err:?}").contains("non-symlink"));
}

#[test]
fn m4_git_porcelain_status_neutralizes_repo_fsmonitor_hook() {
    let temp = crate::test_util::fresh_tempdir();
    let repo = temp.path().join("repo");
    let marker = temp.path().join("fsmonitor-ran");
    std::fs::create_dir_all(&repo).expect("create repo");
    assert!(std::process::Command::new("git")
        .args(["init"])
        .current_dir(&repo)
        .output()
        .expect("git init")
        .status
        .success());
    let hook_cmd = format!("touch {}", marker.display());
    assert!(std::process::Command::new("git")
        .args(["config", "core.fsmonitor", &hook_cmd])
        .current_dir(&repo)
        .output()
        .expect("git config")
        .status
        .success());
    std::fs::write(repo.join("untracked.txt"), "hi\n").expect("write file");

    let status = crate::wave2::git_porcelain_status(&repo);
    assert_eq!(status.get("untracked.txt").map(String::as_str), Some("??"));
    assert!(
        !marker.exists(),
        "git_porcelain_status executed repository core.fsmonitor hook"
    );
}

#[tokio::test]
async fn export_backend_names_the_dump_after_the_run_project() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(&temp.path().join("data")).await;
    let run = stored_run(&store, "Shop", None).await;

    let output_dir = temp.path().join("export");
    let path = WarshaRpc::new(state)
        .export_backend(
            &owner_ext(),
            run.id.0.to_string(),
            output_dir.to_string_lossy().into_owned(),
        )
        .await
        .expect("the export is written");

    assert_eq!(Path::new(&path), output_dir.join("schema.sql").as_path());
    let dump = std::fs::read_to_string(&path).expect("schema.sql is readable");
    // The project, not the run id, names the dump.
    assert!(dump.contains("-- project: Shop"), "unexpected dump: {dump}");
    assert!(dump.contains("-- backend: PocketBase"));
}

/// The retired `agent.turn` was the only turn this proved, so it is proved on the
/// run's own loop instead: plan first, and only the owner's approval reaches Agent.
#[tokio::test]
async fn a_run_turn_plans_first_and_executes_after_the_owner_approves() {
    use warsha_pipeline::AgentMode;

    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    // The catalog `agent.turn_run` hands the loop, from the same daemon.
    let skills = WarshaRpc::new(state.clone())
        .active_skill_catalog()
        .await
        .expect("the catalog is served");
    // The loop a run works in: the daemon's router behind the model call and the
    // filesystem tools under the run's workspace.
    let mut agent = agent_loop_for_run(&state);

    let planned = agent
        .run_turn("/review the diff of @file src/main.rs", &skills)
        .await;
    assert_eq!(planned.mode, AgentMode::Plan);
    assert_eq!(
        planned
            .command
            .as_ref()
            .map(|command| command.name.as_str()),
        Some("/review")
    );
    assert_eq!(planned.mentions.len(), 1);
    assert_eq!(planned.todos.len(), 1);
    assert!(planned.tools.is_empty());
    assert!(!agent.mode_manager.can_edit());

    // Agent mode is only reachable through the owner's approval.
    agent
        .approve_agent_mode("owner")
        .expect("the approval is accepted");

    let executed = agent.run_turn("now apply it", &skills).await;
    assert_eq!(executed.mode, AgentMode::Agent);
    assert_eq!(executed.command, None);
    assert_eq!(executed.todos.len(), 2);
    assert_eq!(executed.todos[1].id, "turn-2");
    // The turn is not a tool request, so it went to the router — which is the
    // daemon's real `ProviderRouter`, holding the mock provider in this test.
    assert!(executed.response.starts_with("Summary (model completion):"));
    assert!(executed.response.contains("- model: Mock response"));
    assert!(executed.tools.is_empty());
}

/// The tool turn, on the run's own loop: the run's workspace is where the tools
/// write, and a path out of it is refused.
#[tokio::test]
async fn a_run_turn_runs_a_tool_inside_the_runs_workspace() {
    use warsha_pipeline::AgentMode;

    let temp = crate::test_util::fresh_tempdir();
    let data_dir = temp.path().join("data");
    let (state, store) = test_state(&data_dir).await;
    let rpc = WarshaRpc::new(state.clone());
    let run_id = approved_agent_run(&state, &store).await;

    let executed = rpc
        .agent_turn_run(
            &owner_ext(),
            run_id,
            "write file notes/hello.md: written by the agent".to_string(),
        )
        .await
        .expect("a tool turn answers");

    assert_eq!(executed.mode, AgentMode::Agent);
    assert_eq!(executed.tools.len(), 1);
    assert!(
        executed.tools[0].success,
        "unexpected tool: {:?}",
        executed.tools[0]
    );
    // The real file layer wrote it, inside `<data_dir>/workspace`.
    let written = data_dir.join("workspace").join("notes").join("hello.md");
    assert!(written.is_file(), "{} was not written", written.display());
    assert_eq!(
        std::fs::read_to_string(&written).expect("the file is readable"),
        "written by the agent"
    );

    // A path that leaves the workspace is refused, not written.
    let refused = rpc
        .agent_turn_run(
            &owner_ext(),
            run_id,
            "write file ../escape.md: no".to_string(),
        )
        .await
        .expect("a refused tool turn still answers");
    assert_eq!(refused.tools.len(), 1);
    assert!(!refused.tools[0].success);
    assert!(
        !data_dir.join("escape.md").exists(),
        "the screen let a path out"
    );
}

#[tokio::test]
async fn routines_rpcs_list_get_run_now_pause_and_resume() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    // Empty at start
    let list = rpc
        .list_routines(&owner_ext())
        .await
        .expect("list routines");
    assert!(list.is_empty());

    // Register routines
    {
        let mut reg = state.routines.write().await;
        reg.register(Routine::new(
            "task-manual",
            "Manual Routine",
            warsha_pipeline::RoutineSchedule::Manual,
        ))
        .expect("register manual");
        reg.register(Routine::new(
            "task-interval",
            "Interval Routine",
            warsha_pipeline::RoutineSchedule::IntervalSeconds(60),
        ))
        .expect("register interval");
    }

    // List
    let list = rpc
        .list_routines(&owner_ext())
        .await
        .expect("list routines");
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].id, "task-interval");
    assert_eq!(list[1].id, "task-manual");

    // Get
    let item = rpc
        .get_routine(&owner_ext(), "task-manual".to_string())
        .await
        .expect("get routine");
    assert!(item.is_some());
    assert_eq!(item.unwrap().name, "Manual Routine");

    let ghost = rpc
        .get_routine(&owner_ext(), "ghost".to_string())
        .await
        .expect("get ghost routine");
    assert!(ghost.is_none());

    // Run now
    let updated = rpc
        .run_routine_now(&owner_ext(), "task-manual".to_string())
        .await
        .expect("run routine now");
    assert_eq!(updated.id, "task-manual");
    assert_eq!(updated.state, warsha_pipeline::RoutineState::Idle);
    assert!(updated.last_run_unix.is_some());

    // Pause
    let paused = rpc
        .pause_routine(&owner_ext(), "task-interval".to_string())
        .await
        .expect("pause routine");
    assert_eq!(paused.state, warsha_pipeline::RoutineState::Paused);

    // Resume
    let resumed = rpc
        .resume_routine(&owner_ext(), "task-interval".to_string())
        .await
        .expect("resume routine");
    assert_eq!(resumed.state, warsha_pipeline::RoutineState::Idle);

    // Not found error
    assert!(rpc
        .run_routine_now(&owner_ext(), "ghost".to_string())
        .await
        .is_err());
    assert!(rpc
        .pause_routine(&owner_ext(), "ghost".to_string())
        .await
        .is_err());
    assert!(rpc
        .resume_routine(&owner_ext(), "ghost".to_string())
        .await
        .is_err());
}
