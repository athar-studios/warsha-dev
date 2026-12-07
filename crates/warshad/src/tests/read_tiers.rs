use super::*;

// ---- Re-audit LOAD-1 finding 1: the tier table has to bind the read surface too.
//
// 24 of the 56 methods were declared without `with_extensions`, so their handlers had
// no `RpcExtensions` to read and never reached `authorize()` — the only place a tier
// token is spent. Their `Tier::Standard` rows in `METHOD_POLICIES` were dead on the
// RPC surface and the spike run proved it: 1.34M requests, zero `-32004`, and the
// admitted total landed exactly on the far looser transport ceiling. These tests are
// the two claims the fix has to hold: a method-level ceiling now fires on a read, and
// no read answers a caller that never authenticated.

/// Every read method, refused for want of a session.
///
/// Driven in-process, which is the floor under the transport: a paired device, an
/// unpaired caller or an embedded host that forgets to build the extensions must not
/// get data out of a handler that no longer has an identity to check. The wire
/// half — a request with no credential never reaches a handler at all — is
/// `security_identity.rs` and `security_rate_limits.rs`.
#[tokio::test]
async fn every_read_method_refuses_a_caller_with_no_session() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let anonymous = anonymous_session();
    let project = ProjectId::new();
    let run = RunId::new();

    let outcomes = [
        ("health", rpc.health(&anonymous).await.map(|_| ())),
        (
            "projects.list",
            rpc.list_projects(&anonymous).await.map(|_| ()),
        ),
        (
            "projects.get",
            rpc.get_project(&anonymous, project).await.map(|_| ()),
        ),
        ("runs.get", rpc.get_run(&anonymous, run).await.map(|_| ())),
        (
            "runs.list",
            rpc.list_runs(&anonymous, project).await.map(|_| ()),
        ),
        (
            "runs.events",
            rpc.get_events(&anonymous, run).await.map(|_| ()),
        ),
        (
            "providers.list",
            rpc.list_providers(&anonymous).await.map(|_| ()),
        ),
        ("roles.list", rpc.list_roles(&anonymous).await.map(|_| ())),
        (
            "budget.show",
            rpc.show_budget(&anonymous, project).await.map(|_| ()),
        ),
        (
            "devices.list",
            rpc.list_devices(&anonymous).await.map(|_| ()),
        ),
        (
            "devices.capabilities",
            rpc.device_capabilities(&anonymous).await.map(|_| ()),
        ),
        (
            "pairing.list",
            rpc.list_pairings(&anonymous).await.map(|_| ()),
        ),
        (
            "backend.get",
            rpc.get_backend(&anonymous, "run".to_string())
                .await
                .map(|_| ()),
        ),
        (
            "runmode.list",
            rpc.list_run_modes(&anonymous).await.map(|_| ()),
        ),
        (
            "preferences.list",
            rpc.list_preferences(&anonymous, "project".to_string())
                .await
                .map(|_| ()),
        ),
        (
            "preferences.record",
            rpc.record_preference(
                &anonymous,
                PreferenceSignal::new(
                    "signal-1",
                    "project",
                    "owner",
                    warsha_pipeline::SignalKind::Approve,
                    "button",
                    1_700_000_000,
                ),
            )
            .await
            .map(|_| ()),
        ),
        (
            "postlaunch.crashes",
            rpc.list_crash_reports(&anonymous, "run".to_string())
                .await
                .map(|_| ()),
        ),
        (
            "postlaunch.reviews",
            rpc.list_store_reviews(&anonymous, "apple".to_string())
                .await
                .map(|_| ()),
        ),
        ("skills.list", rpc.list_skills(&anonymous).await.map(|_| ())),
        (
            "process.status",
            rpc.process_status(&anonymous, "proc-1".to_string())
                .await
                .map(|_| ()),
        ),
        (
            "process.list",
            rpc.list_processes(&anonymous).await.map(|_| ()),
        ),
        ("mcp.list", rpc.list_mcp(&anonymous).await.map(|_| ())),
        (
            "preview.status",
            rpc.preview_status(&anonymous, "project".to_string())
                .await
                .map(|_| ()),
        ),
        (
            "routines.list",
            rpc.list_routines(&anonymous).await.map(|_| ()),
        ),
        (
            "routines.get",
            rpc.get_routine(&anonymous, "task".to_string())
                .await
                .map(|_| ()),
        ),
    ];

    assert_eq!(
        outcomes.len(),
        25,
        "the read surface the re-audit counted is what this asserts over"
    );
    for (method, outcome) in outcomes {
        let error = outcome.expect_err(&format!("{method} served a caller with no session"));
        assert_eq!(
            rpc_error_code(&error),
            auth::rpc_codes::UNAUTHENTICATED,
            "{method} refused an unauthenticated caller for the wrong reason"
        );
    }
}

/// The `standard` tier is spent by a read now, which is the finding's actual claim:
/// `projects.list` can be refused with the method-tier code while the transport
/// ceiling in front of it is still serving traffic normally.
#[tokio::test]
async fn a_read_is_measured_by_its_own_tier_and_not_only_by_the_transport() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state_with(temp.path(), |config| {
        // The transport stays wide — the refusal below has to come from the method
        // tier, not from the whole-request bucket in front of it.
        config.rate_limits = RateLimitConfig {
            transport: QuotaConfig {
                burst: 600,
                sustained: 600,
                window_secs: 60,
            },
            standard: QuotaConfig {
                burst: 3,
                sustained: 3,
                window_secs: 60,
            },
            ..RateLimitConfig::default()
        };
    })
    .await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();

    for _ in 0..3 {
        rpc.list_projects(&owner)
            .await
            .expect("the standard burst is served");
    }

    let refused = rpc
        .list_projects(&owner)
        .await
        .map(|_| ())
        .expect_err("a read past the standard ceiling was served");
    assert_eq!(
        rpc_error_code(&refused),
        auth::rpc_codes::RATE_LIMITED,
        "the method tier did not bind the method tier's own caller"
    );

    // A second identity is not refused for the first one's flood.
    let phone = uuid::Uuid::new_v4().to_string();
    seed_pairing(&rpc.state, &phone).await;
    rpc.list_projects(&paired_ext(&phone))
        .await
        .expect("one caller's ceiling is not another's");

    // The refusal is the tier's, not the method's: `health` sits in `standard` with
    // the other reads, so the same caller that drained the bucket is refused there too
    // — which is what the table claiming one ceiling per tier has to mean.
    let health_refused = rpc
        .health(&owner)
        .await
        .map(|_| ())
        .expect_err("the standard tier refueled between two calls in one test");
    assert_eq!(
        rpc_error_code(&health_refused),
        auth::rpc_codes::RATE_LIMITED,
        "the tier is not per identity and ceiling"
    );
}

/// M-3: `preferences.record` is an `Owner` write with a rate ceiling (`Standard`)
/// and an unauthenticated / paired-device refusal before touching the store.
#[tokio::test]
async fn recording_a_preference_is_a_write_with_a_ceiling_and_an_actor() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state_with(temp.path(), |config| {
        config.rate_limits = RateLimitConfig {
            standard: QuotaConfig {
                burst: 1,
                sustained: 1,
                window_secs: 60,
            },
            ..RateLimitConfig::default()
        };
    })
    .await;
    let rpc = WarshaRpc::new(state);
    let phone = uuid::Uuid::new_v4().to_string();
    seed_pairing(&rpc.state, &phone).await;
    let paired = paired_ext(&phone);
    let signal = || {
        PreferenceSignal::new(
            uuid::Uuid::new_v4().to_string(),
            "project-1",
            "owner-1",
            warsha_pipeline::SignalKind::Approve,
            "button",
            1_700_000_000,
        )
    };

    // A paired phone cannot mutate owner taste weights.
    let err = rpc
        .record_preference(&paired, signal())
        .await
        .map(|_| ())
        .expect_err("paired device must not record owner preferences");
    assert_eq!(rpc_error_code(&err), auth::rpc_codes::FORBIDDEN);

    // Owner writes once, and its own ceiling binds the next one.
    let owner = owner_ext();
    rpc.record_preference(&owner, signal())
        .await
        .expect("owner records taste");
    let refused = rpc
        .record_preference(&owner, signal())
        .await
        .map(|_| ())
        .expect_err("an unbounded write on the read surface");
    assert_eq!(
        rpc_error_code(&refused),
        auth::rpc_codes::RATE_LIMITED,
        "the standard tier did not bind the write it names"
    );

    // A caller with no session writes nothing at all.
    let anonymous = rpc
        .record_preference(&anonymous_session(), signal())
        .await
        .map(|_| ())
        .expect_err("no session recorded a preference");
    assert_eq!(
        rpc_error_code(&anonymous),
        auth::rpc_codes::UNAUTHENTICATED,
        "an unauthenticated caller persisted a preference"
    );
}
