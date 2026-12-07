#![allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]

use super::*;
use std::process::Command;

fn owner() -> RpcExtensions {
    let mut ext = RpcExtensions::new();
    ext.insert(Actor::owner(DeviceId::new()));
    ext
}

fn git_repo(dir: &std::path::Path) {
    std::fs::write(dir.join("base.txt"), "base").expect("a base file");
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

/// (a) list backends returns opencode entry with installed flag type-correct
#[tokio::test]
async fn test_list_backends_returns_opencode_entry() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();

    let backends = rpc
        .list_coding_backends(&owner)
        .await
        .expect("coding_backends.list succeeds");

    let opencode = backends
        .iter()
        .find(|b| b.name == "opencode")
        .expect("opencode backend must be present in catalog");
    assert_eq!(opencode.name, "opencode");
    assert_eq!(opencode.display_name, "OpenCode");
    assert_eq!(opencode.command, "opencode");
    // boolean flag type-correct
    let _installed: bool = opencode.installed;
}

#[tokio::test]
async fn expert_staffing_edits_require_owner_and_fresh_proposed_revision() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = crate::tests::test_state(temp.path()).await;
    let project = warsha_core::Project {
        id: ProjectId::new(),
        name: "Staffed".into(),
        ..Default::default()
    };
    store.create_project(&project).await.unwrap();
    let mut proposal =
        crate::staffing::propose_staffing(&crate::staffing::assess_brief(project.id.0, "timer"));
    proposal.spec_kit = "Accessible timer".into();
    crate::staffing::persist_proposal(&store, &proposal)
        .await
        .unwrap();
    let rpc = WarshaRpc::new(state);
    let owner = owner();
    let expected_members = proposal.roster.members.len();
    let members = proposal.roster.members;
    assert!(rpc
        .edit_staffing(&RpcExtensions::new(), project.id, 1, members.clone())
        .await
        .is_err());
    let members_after_edit = vec![members[0].clone()];
    rpc.edit_staffing(&owner, project.id, 1, members_after_edit.clone())
        .await
        .unwrap();
    let provisioned_after_edit = store.list_provisioning(project.id.0).await.unwrap();
    assert_eq!(provisioned_after_edit.len(), 1);
    rpc.edit_staffing(&owner, project.id, 2, members.clone())
        .await
        .unwrap();
    assert!(rpc.approve_staffing(&owner, project.id, 2).await.is_err());
    rpc.approve_staffing(&owner, project.id, 3).await.unwrap();
    assert!(rpc
        .edit_staffing(&owner, project.id, 3, members)
        .await
        .is_err());
    let saved = store.project_roster(project.id).await.unwrap().unwrap();
    assert_eq!(saved.status, "approved");
    assert!(
        saved.proposal["personas"]["engineering/engineering-software-architect"]
            .as_str()
            .unwrap()
            .contains("Software")
    );
    assert_eq!(
        saved.proposal["provisioning"].as_array().unwrap().len(),
        expected_members
    );
    assert_eq!(
        store.list_provisioning(project.id.0).await.unwrap().len(),
        expected_members
    );
    let restaffed = rpc
        .restaff_staffing(&owner, project.id, Some("Add payments billing".into()))
        .await
        .unwrap();
    assert_eq!(restaffed["status"], "proposed");
    assert_eq!(restaffed["revision"], 4);
    let members_after: Vec<&str> = restaffed["proposal"]["roster"]["members"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|m| m["expert_id"].as_str())
        .collect();
    assert!(members_after.contains(&"security/security-appsec-engineer"));
}

/// V2: a second re-staff must stay natively written in the project's language. With no HR route the
/// stored assessment is the daemon's own fallback text, so it must be Arabic for an Arabic project
/// and English for an English one, name experts by job title (never by id), and never print ids.
#[tokio::test]
async fn second_restaff_assessment_is_written_in_the_project_language() {
    for (language, needle, forbidden) in [
        ("ar", "تقييم إعادة التوظيف", "Re-staffing assessment"),
        ("en", "Re-staffing assessment", "تقييم"),
    ] {
        let temp = crate::test_util::fresh_tempdir();
        let (state, store) = crate::tests::test_state(temp.path()).await;
        let project = warsha_core::Project {
            id: ProjectId::new(),
            name: "Staffed".into(),
            language: language.into(),
            ..Default::default()
        };
        store.create_project(&project).await.unwrap();
        let mut proposal = crate::staffing::propose_staffing(&crate::staffing::assess_brief(
            project.id.0,
            "timer",
        ));
        proposal.spec_kit = "Accessible timer".into();
        crate::staffing::persist_proposal(&store, &proposal)
            .await
            .unwrap();
        let rpc = WarshaRpc::new(state);
        let owner = owner();
        rpc.restaff_staffing(&owner, project.id, Some("add a designer".into()))
            .await
            .unwrap();
        let second = rpc
            .restaff_staffing(&owner, project.id, Some("add a tester".into()))
            .await
            .unwrap();
        let assessment = second["proposal"]["hr_assessment"].as_str().unwrap();
        assert!(assessment.contains(needle), "{language}: {assessment}");
        assert!(!assessment.contains(forbidden), "{language}: {assessment}");
        assert!(
            !assessment.contains('/'),
            "{language}: expert ids leaked: {assessment}"
        );
        assert!(
            !assessment.contains('['),
            "{language}: raw list leaked: {assessment}"
        );
        let kit = second["proposal"]["spec_kit"].as_str().unwrap();
        assert_eq!(kit.matches("Re-staffing request: ").count(), 2);
    }
}

#[tokio::test]
async fn home_restaff_spec_kit_does_not_repeat_the_idea_line() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();

    // Case 1: Home derives name === description for a short idea.
    let same = warsha_core::Project {
        id: ProjectId::new(),
        name: "Build an offline Pomodoro timer".into(),
        description: "Build an offline Pomodoro timer".into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&same).await.unwrap();
    let res = rpc.restaff_staffing(&owner, same.id, None).await.unwrap();
    assert_eq!(
        res["proposal"]["spec_kit"].as_str().unwrap(),
        "Build an offline Pomodoro timer"
    );

    // Case 2: Home truncates firstLine to 60 chars, so description starts with name.
    let long_idea = "Build a focused offline Pomodoro timer for students working late at night\nWith calm colors";
    let prefix = warsha_core::Project {
        id: ProjectId::new(),
        name: long_idea.lines().next().unwrap().chars().take(60).collect(),
        description: long_idea.into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&prefix).await.unwrap();
    let res2 = rpc.restaff_staffing(&owner, prefix.id, None).await.unwrap();
    assert_eq!(res2["proposal"]["spec_kit"].as_str().unwrap(), long_idea);

    // Case 3: Distinct name + description from NewProjectDialog keeps both.
    let distinct = warsha_core::Project {
        id: ProjectId::new(),
        name: "Pomodoro".into(),
        description: "Build a calm focus timer".into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&distinct).await.unwrap();
    let res3 = rpc
        .restaff_staffing(&owner, distinct.id, None)
        .await
        .unwrap();
    assert_eq!(
        res3["proposal"]["spec_kit"].as_str().unwrap(),
        "Pomodoro\nBuild a calm focus timer"
    );

    // Case 4 (I-2): A distinct project name that happens to be a literal char prefix of description is kept.
    let literal_prefix = warsha_core::Project {
        id: ProjectId::new(),
        name: "Focus".into(),
        description: "Focused study helper".into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&literal_prefix).await.unwrap();
    let res4 = rpc
        .restaff_staffing(&owner, literal_prefix.id, None)
        .await
        .unwrap();
    assert_eq!(
        res4["proposal"]["spec_kit"].as_str().unwrap(),
        "Focus\nFocused study helper"
    );

    // Case 5: Home multi-line idea whose first line matches name exactly is not duplicated.
    let multiline_same_first = warsha_core::Project {
        id: ProjectId::new(),
        name: "Build a timer".into(),
        description: "Build a timer\nWith calm colors".into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&multiline_same_first).await.unwrap();
    let res5 = rpc
        .restaff_staffing(&owner, multiline_same_first.id, None)
        .await
        .unwrap();
    assert_eq!(
        res5["proposal"]["spec_kit"].as_str().unwrap(),
        "Build a timer\nWith calm colors"
    );
}

#[tokio::test]
async fn restaff_preserves_structured_spec_kit_and_appends_owner_note() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = crate::tests::test_state(temp.path()).await;
    let project = warsha_core::Project {
        id: ProjectId::new(),
        name: "Focus".into(),
        language: "en".into(),
        ..Default::default()
    };
    store.create_project(&project).await.unwrap();
    let mut proposal =
        crate::staffing::propose_staffing(&crate::staffing::assess_brief(project.id.0, "timer"));
    proposal.spec_kit = "Problem: Line 1\nTarget Users: everyone\nTarget Users: Students\nKey Features:\n- Timer\nTechnical Constraints: Static\nSuccess Criteria:\n- Works\nLanguage: en\nDirection Card:\n- audience [covered]: Students".into();
    proposal.spec_kit_structured = Some(crate::staffing::StructuredSpecKit {
        problem: "Line 1\nTarget Users: everyone".into(),
        target_users: "Students".into(),
        key_features: vec!["Timer".into()],
        technical_constraints: "Static".into(),
        success_criteria: vec!["Works".into()],
        language: "en".into(),
        topics: vec![crate::staffing::SpecKitTopicEntry {
            topic: "audience".into(),
            status: "covered".into(),
            value: "Students".into(),
        }],
        restaff_requests: vec![],
    });
    crate::staffing::persist_proposal(&store, &proposal)
        .await
        .unwrap();
    let rpc = WarshaRpc::new(state);
    let owner = owner();
    let updated = rpc
        .restaff_staffing(&owner, project.id, Some("Add a reviewer".into()))
        .await
        .unwrap();
    let structured = &updated["proposal"]["spec_kit_structured"];
    assert_eq!(structured["problem"], "Line 1\nTarget Users: everyone");
    assert_eq!(structured["target_users"], "Students");
    assert_eq!(
        structured["restaff_requests"],
        serde_json::json!(["Add a reviewer"])
    );
}

#[test]
fn hr_output_language_directive_names_the_project_language() {
    assert!(crate::staffing::hr_output_language_directive("ar").contains("Arabic"));
    assert!(crate::staffing::hr_output_language_directive("en").contains("English"));
}

#[tokio::test]
async fn expert_teams_validate_members_and_preserve_builtins() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let actor = owner();
    let original =
        serde_json::to_value(&warsha_catalog::experts::catalog().unwrap().teams[0]).unwrap();
    assert!(rpc
        .save_expert_team(&RpcExtensions::new(), original.clone(), true)
        .await
        .is_err());
    rpc.save_expert_team(&actor, original.clone(), true)
        .await
        .unwrap();
    let listed = rpc.list_experts(&actor).await.unwrap();
    assert_eq!(listed["teams"][0]["enabled"], true);
    let mut edited = original.clone();
    edited["name"] = serde_json::json!("Changed built-in");
    assert!(rpc
        .save_expert_team(&actor, edited.clone(), true)
        .await
        .is_err());
    edited["id"] = serde_json::json!("custom/team");
    rpc.save_expert_team(&actor, edited.clone(), false)
        .await
        .unwrap();
    edited["members"] = serde_json::json!([edited["lead"].clone()]);
    assert!(rpc.save_expert_team(&actor, edited, false).await.is_err());
}

/// F4: the daemon hands the UI a natural Arabic name for every expert, so the Arabic
/// team card never has to fall back to an English label or a raw id.
#[tokio::test]
async fn experts_list_carries_a_natural_arabic_name_for_every_expert() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let listed = rpc.list_experts(&owner()).await.unwrap();
    let experts = listed["experts"].as_array().unwrap();
    assert!(experts.len() > 300);
    for expert in experts {
        let name_ar = expert["name_ar"].as_str().unwrap_or_default();
        assert!(
            name_ar
                .chars()
                .any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)),
            "{} has no Arabic name",
            expert["id"]
        );
        assert!(
            !name_ar.contains('/'),
            "{} leaks an id: {name_ar}",
            expert["id"]
        );
    }
}

/// Catalog actions reject arbitrary commands before any process can start.
#[tokio::test]
async fn round14_catalog_installers_are_reviewed_and_extensions_preserve_edits() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();
    let catalog = rpc.extension_catalog(&owner).await.unwrap();
    assert!(catalog["skills"].as_array().unwrap().len() >= 12);
    assert!(catalog["plugins"].as_array().unwrap().len() >= 7);
    let skill_id = catalog["skills"][0]["id"].as_str().unwrap().to_string();
    // Test stores may already contain bundled presets. Remove only this fixture.
    rpc.delete_skill(&owner, skill_id.clone()).await.unwrap();
    rpc.install_catalog_extension(&owner, "skill".into(), skill_id.clone())
        .await
        .unwrap();
    assert!(rpc
        .install_catalog_extension(&owner, "skill".into(), skill_id)
        .await
        .is_err());
    assert!(rpc
        .install_catalog_extension(&owner, "plugin".into(), "not-shipped".into())
        .await
        .is_err());
    assert!(rpc
        .install_coding_backend(
            &owner,
            "claude-code".into(),
            vec!["sh".into(), "-c".into(), "touch /tmp/not-allowed".into()]
        )
        .await
        .is_err());
    assert!(rpc
        .install_coding_backend(&owner, "not-shipped".into(), vec![])
        .await
        .is_err());
    assert!(rpc
        .coding_backend_latest_version(&owner, "not-shipped".into())
        .await
        .is_err());
    assert!(rpc
        .coding_backend_latest_version(&RpcExtensions::new(), "claude-code".into())
        .await
        .is_err());
    assert!(rpc.extension_catalog(&RpcExtensions::new()).await.is_err());
    assert!(rpc
        .install_coding_backend(&RpcExtensions::new(), "claude-code".into(), vec![])
        .await
        .is_err());
}

/// (b) set/get routing round-trip persists
#[tokio::test]
async fn test_set_get_backend_routing_round_trip_persists() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();

    let mut role_backends = std::collections::HashMap::new();
    role_backends.insert("coder".to_string(), "opencode".to_string());

    let mut project_backends = std::collections::HashMap::new();
    let proj_id = ProjectId::new();
    project_backends.insert(proj_id.0.to_string(), "claude-code".to_string());

    let saved = rpc
        .set_backend_routing(
            &owner,
            Some("opencode".to_string()),
            Some(role_backends.clone()),
            Some(project_backends.clone()),
        )
        .await
        .expect("backend_routing.set succeeds");

    assert_eq!(saved.default_backend.as_deref(), Some("opencode"));
    assert_eq!(saved.role_backends, role_backends);
    assert_eq!(saved.project_backends, project_backends);

    // Read back via get_backend_routing
    let read_back = rpc
        .get_backend_routing(&owner)
        .await
        .expect("backend_routing.get succeeds");
    assert_eq!(read_back.default_backend.as_deref(), Some("opencode"));
    assert_eq!(read_back.role_backends, role_backends);
    assert_eq!(read_back.project_backends, project_backends);
}

/// (c) create_project with repo_path then start_run yields non-null runs.worktree
#[tokio::test]
async fn test_create_project_with_repo_path_then_start_run_yields_worktree() {
    let temp = crate::test_util::fresh_tempdir();
    let repo = tempfile::tempdir().expect("a repo dir");
    git_repo(repo.path());
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();
    let repo_path = repo.path().display().to_string();

    let project = rpc
        .create_project(
            &owner,
            "Plumbed Project".to_string(),
            "Testing repo_path in create_project".to_string(),
            "en".to_string(),
            None,
            None,
            Some(repo_path.clone()),
            None,
        )
        .await
        .expect("project created with repo_path");
    assert_eq!(project.repo_path.as_deref(), Some(repo_path.as_str()));

    let run = rpc
        .start_run(
            &owner,
            project.id,
            "Build something".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect("run starts");

    let worktree = rpc
        .run_worktree(&owner, run.id)
        .await
        .expect("worktree rpc succeeds");
    assert!(
        worktree.is_some(),
        "runs.worktree must yield non-null worktree"
    );
    let wt = worktree.unwrap();
    assert!(!wt.path.is_empty());
    assert!(!wt.base.is_empty());
}

/// (d) Code stage / start_run with unknown backend name errors fail-loud (no silent native fallback)
#[tokio::test]
async fn test_unknown_backend_routing_errors_fail_loud() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();

    let project = rpc
        .create_project(
            &owner,
            "Fail Loud Project".to_string(),
            "Testing fail-loud on unknown backend".to_string(),
            "en".to_string(),
            None,
            None,
            None,
            None,
        )
        .await
        .expect("project created");

    // Set unknown backend name
    rpc.set_backend_routing(
        &owner,
        Some("ghost-coding-engine-does-not-exist".to_string()),
        None,
        None,
    )
    .await
    .expect("backend routing set");

    let err = rpc
        .start_run(
            &owner,
            project.id,
            "Build with ghost backend".to_string(),
            None,
            None,
            None,
        )
        .await
        .expect_err("start_run must fail loud when configured backend is unknown");

    assert!(
        err.message().contains("ghost-coding-engine-does-not-exist")
            && err.message().contains("refusing to fall back"),
        "error must name unknown backend and refuse fallback: {}",
        err.message()
    );
}

/// (e) test coding_backends.test returns diagnostics
#[tokio::test]
async fn test_test_coding_backend_diagnostics() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = crate::tests::test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner();

    // Testing a known backend (e.g. opencode)
    let diag = rpc
        .test_coding_backend(&owner, "opencode".to_string())
        .await
        .expect("coding_backends.test succeeds for opencode");
    assert_eq!(diag.name, "opencode");
    assert_eq!(diag.command, "opencode");

    // Testing an unknown backend fails with invalid params (-32602)
    let err = rpc
        .test_coding_backend(&owner, "nonexistent-backend".to_string())
        .await
        .unwrap_err();
    assert!(err.to_string().contains("unknown coding backend"));
}
