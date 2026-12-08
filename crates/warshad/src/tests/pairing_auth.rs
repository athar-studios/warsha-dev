use super::*;

// ---- Security audit S1a: identity, authorization and the policy floor.

/// Every method the server registers has a policy, and every policy names a
/// method the server registers.
///
/// This is the check that the authorization table is the whole surface rather than
/// a list of the methods someone remembered: an RPC added later without an entry
/// fails here instead of shipping unauthenticated-by-omission.
#[tokio::test]
async fn every_registered_method_has_a_policy_and_no_policy_names_a_missing_one() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let module = WarshaRpc::new(state).into_rpc();

    let registered: std::collections::BTreeSet<&str> = module.method_names().collect();
    let table: std::collections::BTreeSet<&str> = auth::METHOD_POLICIES
        .iter()
        .map(|entry| entry.method)
        .collect();

    let unpoliced: Vec<&str> = registered.difference(&table).copied().collect();
    assert!(
        unpoliced.is_empty(),
        "methods the daemon serves with no entry in the policy table: {unpoliced:?}"
    );
    let unknown: Vec<&str> = table.difference(&registered).copied().collect();
    assert!(
        unknown.is_empty(),
        "the policy table names methods the daemon does not serve: {unknown:?}"
    );

    // The structural half of re-audit LOAD-1 finding 1. A method that is not handed
    // its caller cannot reach `authorize()`, and a `Tier` nobody spends is a ceiling
    // on paper — that is exactly how 24 read methods ended up bounded only by the
    // transport. Scanning the declarations is the check that keeps a new method from
    // joining that set by accident, which is what the behaviour tests below cannot see
    // until someone remembers to write one. The path is one directory up since A10 moved
    // this module to `tests/mod.rs`; the scanned file and the assertion are unchanged.
    let source = include_str!("../api.rs");
    let trait_body = source
        .split("pub trait WarshaApi {")
        .nth(1)
        .expect("the RPC trait is declared")
        .split("\n}")
        .next()
        .expect("the RPC trait has an end");
    let declared: Vec<&str> = trait_body
        .lines()
        .filter(|line| line.trim_start().starts_with("#[method(name ="))
        .collect();
    let without_session: Vec<&&str> = declared
        .iter()
        .filter(|line| !line.contains("with_extensions"))
        .collect();
    assert!(
        without_session.is_empty(),
        "methods declared without `with_extensions`, so their handlers cannot see the \
         caller and cannot spend their tier: {without_session:?}"
    );
    assert_eq!(
        declared.len(),
        auth::METHOD_POLICIES.len(),
        "the trait declares {} methods and the policy table names {}",
        declared.len(),
        auth::METHOD_POLICIES.len()
    );
}

#[tokio::test]
async fn an_authorized_method_refuses_no_session_and_a_paired_device_differently() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let project = ProjectId::new();

    // No verified session: the caller is nobody.
    let no_session = rpc
        .set_budget(&anonymous_ext(), project, 500)
        .await
        .expect_err("a caller with no session set a budget");
    assert_eq!(
        rpc_error_code(&no_session),
        auth::rpc_codes::UNAUTHENTICATED,
        "an unauthenticated caller got the wrong refusal"
    );

    // A verified session that is not the owner: somebody, but not that.
    let phone = uuid::Uuid::new_v4().to_string();
    let paired = rpc
        .set_budget(&paired_ext(&phone), project, 500)
        .await
        .expect_err("a paired device set a budget");
    assert_eq!(
        rpc_error_code(&paired),
        auth::rpc_codes::FORBIDDEN,
        "a paired device was allowed an owner's mutation"
    );

    // The same refusal shape on the other privileged surfaces.
    for (method, result) in [
        (
            "roles.set",
            rpc.set_role(&paired_ext(&phone), role_config())
                .await
                .map(|_| ()),
        ),
        (
            "backend.set",
            rpc.set_backend(
                &paired_ext(&phone),
                "run".to_string(),
                default_backend_kit("Shop"),
            )
            .await
            .map(|_| ()),
        ),
    ] {
        let error = result.expect_err(&format!("{method} accepted a paired device"));
        assert_eq!(
            rpc_error_code(&error),
            auth::rpc_codes::FORBIDDEN,
            "{method} refused a paired device for the wrong reason"
        );
    }
}

// ---- Audit H1/H2: the pairing credential's lifecycle.

/// A pairing a phone could present, with the offer's 10-minute expiry.
fn fresh_pairing_data() -> warsha_remote::PairingData {
    let device =
        warsha_remote::DeviceIdentity::generate("phone".to_string()).expect("a device identity");
    warsha_remote::PairingData::new(&device, None).expect("a pairing")
}

/// The same record with a deadline the caller names.
fn pairing_data_expiring_at(expires_at: chrono::DateTime<Utc>) -> warsha_remote::PairingData {
    warsha_remote::PairingData {
        expires_at,
        ..fresh_pairing_data()
    }
}

/// Audit H2 / test 3: enrolment is the owner's act. A paired actor gets the same
/// `-32002` any paired device gets for an owner method, and the CLI's path — the
/// owner token from `config.toml` — still pairs a phone.
#[tokio::test]
async fn devices_pair_refuses_a_paired_actor_and_the_owner_still_pairs() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    let data = fresh_pairing_data();
    let secret = data.secret_token();
    let device_id = data.device_id;
    let phone = uuid::Uuid::new_v4().to_string();

    let refused = rpc
        .pair_device(&paired_ext(&phone), data.clone())
        .await
        .expect_err("a paired device enrolled another device");
    assert_eq!(
        rpc_error_code(&refused),
        auth::rpc_codes::FORBIDDEN,
        "a paired device was refused enrolment for a reason other than the owner gate"
    );
    assert!(
        state.pairings.read().await.is_empty(),
        "the refused enrolment still wrote a pairing"
    );
    assert!(
        !state
            .devices
            .list_devices()
            .await
            .iter()
            .any(|device| device.device_id == device_id),
        "the refused enrolment still wrote a device row"
    );

    rpc.pair_device(&owner_ext(), data)
        .await
        .expect("the owner's `warsha pair` path was refused");
    let rows = state.pairings.read().await.list();
    let actor = state
        .sessions
        .resolve_at(&secret, &rows, now_epoch_secs())
        .expect("the owner's pairing does not authenticate");
    assert_eq!(actor.role(), auth::ActorRole::Paired);
}

/// Audit H1 / test 4: an expired offer is refused before anything is written, so a
/// stale QR leaves no device and no credential behind.
#[tokio::test]
async fn devices_pair_refuses_expired_pairing_data_without_writing_anything() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    let expired = pairing_data_expiring_at(Utc::now() - chrono::Duration::minutes(1));
    let device_id = expired.device_id;
    let error = rpc
        .pair_device(&owner_ext(), expired)
        .await
        .expect_err("an expired pairing was redeemed");
    assert_eq!(rpc_error_code(&error), -32000);
    assert!(
        error.message().contains("expired"),
        "the refusal does not say the pairing expired: {error}"
    );
    assert!(state.pairings.read().await.is_empty());
    assert!(
        !state
            .devices
            .list_devices()
            .await
            .iter()
            .any(|device| device.device_id == device_id),
        "the refused pairing wrote a device row"
    );
    assert!(
        state
            .settings
            .load_pairings()
            .await
            .expect("the stored pairings are readable")
            .is_empty(),
        "the refused pairing was persisted"
    );
}

/// Audit H1 / test 5: `devices.pair-start` writes the offer's deadline beside the
/// secret, and the persisted record stops resolving at that instant.
#[tokio::test]
async fn start_pairing_persists_the_offer_expiry_and_the_secret_dies_with_it() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    state
        .pairing_origin
        .set("http://127.0.0.1:9000".to_string())
        .expect("the pairing origin is set once");

    let offer = rpc
        .start_pairing(&owner_ext())
        .await
        .expect("the daemon minted a pairing");
    let expiry = u64::try_from(offer.expires_at().timestamp()).expect("the expiry is positive");
    let secret = offer.pairing.secret_token();
    let device_id = offer.pairing.device_id.to_string();

    let persisted = state
        .settings
        .load_pairings()
        .await
        .expect("the stored pairings are readable");
    let row = persisted
        .get(&device_id)
        .expect("the minted pairing was not persisted");
    assert_eq!(
        row.expires_at,
        Some(expiry),
        "the stored deadline is not the offer's"
    );
    assert!(row.is_active_at(expiry - 1));
    assert!(!row.is_active_at(expiry));

    let rows = persisted.list();
    assert!(
        state.sessions.resolve_at(&secret, &rows, expiry).is_none(),
        "the stored secret still resolved at its deadline"
    );
    assert!(
        state
            .sessions
            .resolve_at(&secret, &rows, expiry - 1)
            .is_some(),
        "the stored secret did not resolve inside its window"
    );
}

/// Audit H1 / test 7: revocation still takes effect on the next request; the
/// expiry check must not have replaced it.
#[tokio::test]
async fn revoke_device_still_removes_access_on_the_next_request() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    let data = fresh_pairing_data();
    let secret = data.secret_token();
    let device_id = data.device_id;
    rpc.pair_device(&owner_ext(), data)
        .await
        .expect("the owner paired a phone");
    assert_eq!(
        state
            .sessions
            .resolve_at(&secret, &state.active_pairings().await, now_epoch_secs())
            .map(|actor| actor.role()),
        Some(auth::ActorRole::Paired),
        "the paired secret did not authenticate before revocation"
    );

    rpc.revoke_device(&owner_ext(), device_id)
        .await
        .expect("the device is revoked");
    assert!(
        state
            .sessions
            .resolve_at(&secret, &state.active_pairings().await, now_epoch_secs())
            .is_none(),
        "a revoked pairing still authenticated on the next request"
    );
}

/// Owner UI finding #6: a paired device is a row, not a memory entry. Dropping
/// the daemon and rebuilding its state from the same data dir is a restart, and
/// `devices.list` still names the phone — plus the local server device this
/// process minted, which is not itself a row.
#[tokio::test]
async fn paired_device_survives_rebuilding_daemon_state_from_the_same_data_dir() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);

    let data = fresh_pairing_data();
    let device_id = data.device_id;
    let public_key = data.static_public;
    rpc.pair_device(&owner_ext(), data)
        .await
        .expect("the owner paired a phone");
    drop(rpc);

    let (restarted, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(restarted);
    let listed = rpc
        .list_devices(&owner_ext())
        .await
        .expect("devices.list answers after a restart");

    let paired = listed
        .iter()
        .find(|device| device.device_id == device_id)
        .expect("the paired device is missing after a restart");
    assert_eq!(paired.name, "Paired Device");
    assert_eq!(paired.static_public, public_key);
    assert!(!paired.revoked);
    assert!(
        listed.iter().any(|device| device.name == "Warsha Daemon"),
        "the internal server device is no longer listed"
    );
    assert!(listed.len() >= 2, "devices.list returned only {listed:?}");
}

#[tokio::test]
async fn local_daemon_identity_is_stable_across_restarts() {
    let temp = crate::test_util::fresh_tempdir();
    let (state1, _store) = test_state(temp.path()).await;
    let initial_device_id = state1.devices.local_identity().device_id;
    let initial_pubkey = state1.devices.local_identity().static_public;
    drop(state1);

    // Restart daemon from the exact same data directory
    let (state2, _store) = test_state(temp.path()).await;
    let restarted_device_id = state2.devices.local_identity().device_id;
    let restarted_pubkey = state2.devices.local_identity().static_public;

    assert_eq!(
        initial_device_id, restarted_device_id,
        "local daemon identity device_id must be stable across restarts"
    );
    assert_eq!(
        initial_pubkey, restarted_pubkey,
        "local daemon identity public key must be stable across restarts"
    );
}

#[tokio::test]
async fn daemon_startup_survives_undecodable_device_row() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    drop(state);

    // Insert corrupt row into devices table (16-byte public_key instead of 32-byte)
    sqlx::query(
        "INSERT INTO devices (id, name, public_key, paired_at, revoked, revoked_at) \
         VALUES (?, ?, ?, ?, 0, NULL)",
    )
    .bind(uuid::Uuid::new_v4().as_bytes().as_slice())
    .bind("Corrupt Phone")
    .bind(&[9u8; 16][..])
    .bind(chrono::Utc::now().to_rfc3339())
    .execute(store.pool())
    .await
    .unwrap();
    drop(store);

    // Daemon restarts without error and lists devices
    let (restarted, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(restarted);
    let listed = rpc
        .list_devices(&owner_ext())
        .await
        .expect("daemon startup and devices.list must succeed despite undecodable row");
    assert!(
        listed.iter().any(|d| d.name == "Warsha Daemon"),
        "daemon identity must still be listed"
    );
}

#[tokio::test]
async fn a_gate_decision_refuses_a_device_id_that_is_not_the_session() {
    // Audit H-03, at the seam: the legacy param is accepted, and a value that is
    // not the authenticated device is refused without touching the run.
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let run = stored_run_with_gate(&store, "Shop").await;
    let rpc = WarshaRpc::new(state.clone());

    let session_device = DeviceId::new();
    let ext = owner_ext_as(session_device);
    let claimed = DeviceId::new();

    let error = rpc
        .approve_gate(&ext, run.id, Stage::GateA, Some(claimed))
        .await
        .expect_err("a spoofed approver was recorded");
    assert_eq!(
        rpc_error_code(&error),
        auth::rpc_codes::IDENTITY_MISMATCH,
        "a claimed device id was not refused as a mismatch"
    );

    let untouched = store.get_run(run.id).await.expect("the run is readable");
    assert!(
        matches!(untouched.gate_states[&Stage::GateA], GateState::Pending),
        "the refused decision still moved the gate"
    );

    // The session's own id, sent the old way, is accepted — and what is recorded is
    // the session's device either way.
    let approved = rpc
        .approve_gate(&ext, run.id, Stage::GateA, Some(session_device))
        .await
        .expect("the session's own device id is accepted");
    assert!(
        matches!(
            approved.gate_states[&Stage::GateA],
            GateState::Approved { by, .. } if by == session_device
        ),
        "the approver recorded is not the session's device"
    );

    let mut at_gate_b = store.get_run(run.id).await.expect("the run is readable");
    at_gate_b.current_stage = Stage::GateB;
    store
        .update_run(&at_gate_b)
        .await
        .expect("run reached GateB");

    let omitted = rpc
        .reject_gate(&ext, run.id, Stage::GateB, "not yet".to_string(), None)
        .await
        .expect("a decision with no legacy param is served");
    assert!(
        matches!(
            omitted.gate_states[&Stage::GateB],
            GateState::Rejected { by, .. } if by == session_device
        ),
        "a decision without the legacy field lost its decider"
    );
}

#[tokio::test]
async fn a_session_with_no_device_id_cannot_be_recorded_as_an_approver() {
    // A pairing whose id is not a device id is a real session for reads, and has no
    // approver to record: the daemon says so rather than storing an invented uuid.
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let run = stored_run_with_gate(&store, "Shop").await;
    seed_pairing(&state, "a-phone-that-named-itself").await;
    let rpc = WarshaRpc::new(state);

    let error = rpc
        .approve_gate(
            &paired_ext("a-phone-that-named-itself"),
            run.id,
            Stage::GateA,
            None,
        )
        .await
        .expect_err("a session with no device id approved a gate");
    assert_eq!(
        rpc_error_code(&error),
        auth::rpc_codes::IDENTITY_MISMATCH,
        "an unrecordable approver was accepted"
    );
}

#[tokio::test]
async fn the_pipeline_refuses_a_gate_decision_for_no_device() {
    // The floor under the daemon (audit H-03): even a caller that reached the
    // pipeline directly cannot record the nil device as an approver.
    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let run = stored_run_with_gate(&store, "Shop").await;

    let nobody = DeviceId(uuid::Uuid::nil());
    let error = state
        .pipeline
        .approve_gate(run.id, Stage::GateA, nobody)
        .await
        .expect_err("a nil device approved a gate");
    assert!(
        error.to_string().contains("verified acting device"),
        "unexpected error: {error}"
    );
}

#[tokio::test]
async fn m3_explicit_steering_pairing_may_steer_but_never_writes_owner_preferences() {
    use warsha_pipeline::{PairingStore, PreferenceSignal, SignalKind};

    let temp = crate::test_util::fresh_tempdir();
    let (state, store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());
    let run = stored_run(&store, "Shop", None).await;
    let gate_run = stored_run_with_gate(&store, "ShopGate").await;
    let plain_id = uuid::Uuid::new_v4().to_string();
    let steer_id = uuid::Uuid::new_v4().to_string();
    let (plain_pairing, steer_pairing) = {
        let mut pairings = state.pairings.write().await;
        let plain = pairings
            .create(&plain_id, "plain-secret", 1_700_000_000)
            .expect("create plain");
        pairings
            .create(&steer_id, "steer-secret", 1_700_000_000)
            .expect("create steer");
        let steer = pairings
            .set_can_steer(&steer_id, true)
            .expect("grant steer");
        (plain, steer)
    };

    let mut plain_ext = RpcExtensions::default();
    plain_ext.insert(Actor::paired(&plain_pairing));
    let err = rpc
        .advance_run(&plain_ext, run.id)
        .await
        .expect_err("default pairing must not steer");
    assert_eq!(rpc_error_code(&err), auth::rpc_codes::FORBIDDEN);

    let mut steer_ext = RpcExtensions::default();
    steer_ext.insert(Actor::paired(&steer_pairing));
    rpc.advance_run(&steer_ext, run.id)
        .await
        .expect("explicit can_steer pairing may advance");
    rpc.followup_run(&steer_ext, run.id, "keep buttons clear".into())
        .await
        .expect("explicit can_steer pairing may send followup");
    rpc.request_changes(
        &steer_ext,
        gate_run.id,
        Stage::GateA,
        "tighten spacing".into(),
        None,
    )
    .await
    .expect("explicit can_steer pairing may request gate changes");

    let pref_err = rpc
        .record_preference(
            &steer_ext,
            PreferenceSignal {
                id: "sig-steer".into(),
                project_id: run.project_id.0.to_string(),
                owner_id: "owner-1".into(),
                kind: SignalKind::Approve,
                target: "button".into(),
                weight: 1.0,
                recorded_at: 1_700_000_000,
            },
        )
        .await
        .expect_err("even steering pairings must not write owner preferences");
    assert_eq!(rpc_error_code(&pref_err), auth::rpc_codes::FORBIDDEN);
}

#[tokio::test]
async fn owner_can_grant_and_revoke_device_steering_persisted_across_restart() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    let data = fresh_pairing_data();
    let secret = data.secret_token();
    let device_id = data.device_id;
    rpc.pair_device(&owner_ext(), data)
        .await
        .expect("owner pairs device");

    let mut paired_ext = RpcExtensions::default();
    let initial_actor = state
        .sessions
        .resolve_at(&secret, &state.active_pairings().await, now_epoch_secs())
        .expect("paired actor resolves");
    paired_ext.insert(initial_actor);

    // Default: paired phone cannot steer (`can_steer: false`), and cannot grant itself steering.
    assert!(
        !rpc.device_capabilities(&paired_ext)
            .await
            .expect("capabilities")
            .can_steer
    );
    let self_grant_err = rpc
        .set_device_can_steer(&paired_ext, device_id, true)
        .await
        .expect_err("paired device must not call owner-only devices.set_can_steer");
    assert_eq!(rpc_error_code(&self_grant_err), auth::rpc_codes::FORBIDDEN);

    // Owner grants steering -> capabilities and devices.list reflect true, and it survives restart.
    rpc.set_device_can_steer(&owner_ext(), device_id, true)
        .await
        .expect("owner grants steering");
    let listed = rpc.list_devices(&owner_ext()).await.expect("list devices");
    let row = listed
        .iter()
        .find(|d| d.device_id == device_id)
        .expect("device listed");
    assert!(row.can_steer);

    drop(rpc);
    let (restarted, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(restarted.clone());
    let restarted_actor = restarted
        .sessions
        .resolve_at(
            &secret,
            &restarted.active_pairings().await,
            now_epoch_secs(),
        )
        .expect("paired actor resolves after restart");
    assert!(restarted_actor.can_steer());

    let mut restarted_paired_ext = RpcExtensions::default();
    restarted_paired_ext.insert(restarted_actor);
    assert!(
        rpc.device_capabilities(&restarted_paired_ext)
            .await
            .expect("capabilities after restart")
            .can_steer
    );
    let listed_after = rpc
        .list_devices(&owner_ext())
        .await
        .expect("list after restart");
    assert!(
        listed_after
            .iter()
            .find(|d| d.device_id == device_id)
            .expect("device listed after restart")
            .can_steer
    );

    // Owner revokes steering -> persists as false.
    rpc.set_device_can_steer(&owner_ext(), device_id, false)
        .await
        .expect("owner revokes steering");
    let after_revoke_actor = restarted
        .sessions
        .resolve_at(
            &secret,
            &restarted.active_pairings().await,
            now_epoch_secs(),
        )
        .expect("paired actor still valid");
    assert!(!after_revoke_actor.can_steer());
}

#[tokio::test]
async fn paired_device_cannot_submit_or_poll_permission_asks() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state.clone());

    let device_id = uuid::Uuid::new_v4();
    let secret = "paired-perm-bridge-secret".to_string();
    {
        let mut pairings = state.pairings.write().await;
        pairings
            .create(&device_id.to_string(), &secret, now_epoch_secs())
            .expect("create pairing");
        pairings
            .set_can_steer(&device_id.to_string(), true)
            .expect("grant steering");
    }

    let actor = state
        .sessions
        .resolve_at(&secret, &state.active_pairings().await, now_epoch_secs())
        .expect("paired actor resolves");
    let mut paired_ext = RpcExtensions::default();
    paired_ext.insert(actor);

    let ask_err = rpc
        .submit_permission_ask_impl(
            &paired_ext,
            ulid::Ulid::new().to_string(),
            "fs".to_string(),
            "write_file".to_string(),
            serde_json::json!({ "path": "index.html" }),
            "write index.html".to_string(),
        )
        .await
        .expect_err("paired device must not enqueue permissions.ask (L-5)");
    assert_eq!(ask_err.code(), auth::rpc_codes::FORBIDDEN);

    let poll_err = rpc
        .poll_permission_decision_impl(&paired_ext, ulid::Ulid::new().to_string())
        .await
        .expect_err("paired device must not poll permissions.decision (L-5)");
    assert_eq!(poll_err.code(), auth::rpc_codes::FORBIDDEN);
}

/// A role-routing config with no targets, for a test that only needs it to parse.
fn role_config() -> RoleRoutingConfig {
    RoleRoutingConfig {
        role: "coder".to_string(),
        targets: Vec::new(),
        fallback_enabled: false,
        budget_cents_per_run: None,
        daily_spend_cap_cents: None,
    }
}
