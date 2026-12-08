use super::*;

#[tokio::test]
async fn revoking_an_unknown_device_returns_an_rpc_error() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let unknown = DeviceId::new();
    let err = rpc
        .revoke_device(&owner, unknown)
        .await
        .expect_err("revoking an unknown device must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);
}

#[tokio::test]
async fn toggle_plugin_returns_an_rpc_error_when_mcp_connect_fails() {
    let temp = crate::test_util::fresh_tempdir();
    let exe = std::env::current_exe()
        .expect("the test binary names itself")
        .to_string_lossy()
        .into_owned();
    let allowed = exe.clone();
    let (state, _store) = test_state_with(temp.path(), move |config| {
        config.allowed_commands = vec![allowed];
    })
    .await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    // A program the policy allows that is not an MCP server: it lists and exits,
    // so the handshake cannot complete and the failure has to surface.
    let manifest = serde_json::json!({
        "name": "Bad MCP Plugin",
        "transport": "stdio",
        "command": exe,
        "args": ["--list"],
        "enabled": false,
    })
    .to_string();
    let installed = rpc
        .install_plugin(&owner, manifest)
        .await
        .expect("plugin installs cleanly in disabled state");
    assert!(!installed.enabled);

    let err = rpc
        .toggle_plugin(&owner, installed.id, true)
        .await
        .expect_err("enabling a plugin whose server dies must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);
}

/// R-KEEL checkpoint row 16: the row was written *before* the spawn, so a connect that
/// failed left it claiming `enabled` with no process behind it until the next toggle.
/// It is still the caller's error (the RPC contract above), but the row goes back.
#[tokio::test]
async fn a_failed_toggle_connect_leaves_the_row_disabled() {
    let temp = crate::test_util::fresh_tempdir();
    let exe = std::env::current_exe()
        .expect("the test binary names itself")
        .to_string_lossy()
        .into_owned();
    let allowed = exe.clone();
    let (state, _store) = test_state_with(temp.path(), move |config| {
        config.allowed_commands = vec![allowed];
    })
    .await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();
    let manifest = serde_json::json!({
        "name": "Bad MCP Plugin",
        "transport": "stdio",
        "command": exe,
        "args": ["--list"],
        "enabled": false,
    })
    .to_string();
    let installed = rpc
        .install_plugin(&owner, manifest)
        .await
        .expect("plugin installs cleanly in disabled state");

    let err = rpc
        .toggle_plugin(&owner, installed.id.clone(), true)
        .await
        .expect_err("enabling a plugin whose server dies must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);

    let stored = state
        .settings
        .get_plugin(&installed.id)
        .await
        .expect("the catalog answers")
        .expect("the row is still there");
    assert!(
        !stored.enabled,
        "a failed connect must put the row back to disabled, not leave it enabled with no process"
    );
    assert!(
        state
            .mcp
            .list()
            .await
            .iter()
            .all(|connection| !connection.status.is_connected()),
        "a failed connect must not leave a connected server behind"
    );
}

/// The `configure` half of row 16: the new environment was persisted before the child
/// started, so a failed connect left the row naming an environment whose process never
/// existed. The caller keeps the connect's error; the row keeps its old environment.
#[tokio::test]
async fn a_failed_configure_connect_leaves_the_previous_environment() {
    let temp = crate::test_util::fresh_tempdir();
    let exe = std::env::current_exe()
        .expect("the test binary names itself")
        .to_string_lossy()
        .into_owned();
    let allowed = exe.clone();
    let (state, _store) = test_state_with(temp.path(), move |config| {
        config.allowed_commands = vec![allowed];
    })
    .await;
    let rpc = WarshaRpc::new(state.clone());
    let owner = owner_ext();
    // Enabled but not connected: `install` files the row without spawning it, which is
    // the state `configure` re-launches from.
    let manifest = serde_json::json!({
        "name": "Configured Bad MCP Plugin",
        "transport": "stdio",
        "command": exe,
        "args": ["--list"],
        "enabled": true,
    })
    .to_string();
    let installed = rpc
        .install_plugin(&owner, manifest)
        .await
        .expect("plugin installs cleanly in enabled state");
    let before = state
        .settings
        .get_plugin(&installed.id)
        .await
        .expect("the catalog answers")
        .expect("the row exists")
        .env_json;

    let mut env = HashMap::new();
    env.insert(
        "GITHUB_TOKEN".to_string(),
        "material-never-launched".to_string(),
    );
    let err = rpc
        .configure_plugin(&owner, installed.id.clone(), env)
        .await
        .expect_err("configuring a pack whose server dies must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);

    let after = state
        .settings
        .get_plugin(&installed.id)
        .await
        .expect("the catalog answers")
        .expect("the row is still there")
        .env_json;
    assert_eq!(
        after, before,
        "a failed connect must restore the previous environment instead of leaving the new one filed"
    );
    assert!(
        !after.contains("GITHUB_TOKEN"),
        "the environment whose child never started must not remain in the row: {after}"
    );
}

#[tokio::test]
async fn preview_policy_allows_allow_listed_quoted_path_with_spaces() {
    let temp = crate::test_util::fresh_tempdir();
    let custom_bin = "C:/Program Files/My Tools/dev-server.exe".to_string();
    let (state, _store) = test_state_with(temp.path(), |config| {
        config.allowed_commands = vec![custom_bin.clone()];
    })
    .await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let cmd = format!("\"{custom_bin}\" --port 3000");
    let result = rpc.start_preview(&owner, "proj-1".to_string(), cmd).await;
    if let Err(err) = result {
        assert_ne!(
            rpc_error_code(&err),
            auth::rpc_codes::POLICY_REFUSED,
            "allow-listed quoted command was rejected by policy"
        );
    }
}

#[tokio::test]
async fn preview_policy_refuses_quoted_path_with_spaces_not_allowed() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let cmd = "\"C:/Program Files/Disallowed Tool/evil.exe\" --port 3000".to_string();
    let err = rpc
        .start_preview(&owner, "proj-1".to_string(), cmd)
        .await
        .expect_err("disallowed quoted command must be rejected by policy");
    assert_eq!(
        rpc_error_code(&err),
        auth::rpc_codes::POLICY_REFUSED,
        "disallowed command must return POLICY_REFUSED (-32001)"
    );
}

#[test]
fn bootstrap_admin_token_is_never_sent_to_tracing_or_stderr_and_writes_private_file() {
    let _env_lock = crate::test_util::ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let capture = LogCapture::default();
    let subscriber = capture_subscriber(&capture);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a current-thread runtime");
    let temp = crate::test_util::fresh_tempdir();
    let config_file = temp.path().join("config.toml");
    let token_file = temp.path().join("bootstrap.token");

    let prev_auth_token = std::env::var_os("WARSHA_AUTH_TOKEN");
    std::env::remove_var("WARSHA_AUTH_TOKEN");
    std::env::set_var("WARSHA_PRINT_BOOTSTRAP_TOKEN", "1");
    std::env::set_var("WARSHA_BOOTSTRAP_TOKEN_FILE", &token_file);
    struct EnvGuard(Option<std::ffi::OsString>);
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            std::env::remove_var("WARSHA_PRINT_BOOTSTRAP_TOKEN");
            std::env::remove_var("WARSHA_BOOTSTRAP_TOKEN_FILE");
            match &self.0 {
                Some(prev) => std::env::set_var("WARSHA_AUTH_TOKEN", prev),
                None => std::env::remove_var("WARSHA_AUTH_TOKEN"),
            }
        }
    }
    let _guard = EnvGuard(prev_auth_token);

    let token = tracing::subscriber::with_default(subscriber, || {
        runtime.block_on(async {
            let config = load_or_create_config(Some(&config_file))
                .await
                .expect("config created");
            config.auth_token
        })
    });

    assert!(!token.is_empty(), "token should be generated");
    assert_eq!(
        capture.count_matching("BOOTSTRAP_ADMIN_TOKEN"),
        0,
        "tracing subscriber saw BOOTSTRAP_ADMIN_TOKEN: {:?}",
        capture.lines()
    );
    assert_eq!(
        capture.count_matching(&token),
        0,
        "tracing subscriber saw the auth token: {:?}",
        capture.lines()
    );
    let handoff = std::fs::read_to_string(&token_file).expect("private handoff file written");
    assert_eq!(handoff, token, "handoff file must contain generated token");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&token_file)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "handoff file must be 0600");
    }
}

/// The owner-only write is the only thing that keeps the daemon token's file out of
/// other accounts' reach on Unix, and nothing asserted it (R-KEEL checkpoint row 18).
/// `write_private_file` sets the mode on the temporary file **before** any content and
/// renames it into place, so this reads the finished file: mode `0600`, the new
/// content, no temporary left behind. The target starts out `0666` on purpose, so the
/// mode asserted is the write's rather than a fresh file's default or a directory's.
#[cfg(unix)]
#[test]
fn write_private_file_leaves_a_file_its_owner_alone_can_read_and_write() {
    use std::os::unix::fs::PermissionsExt;

    let temp = crate::test_util::fresh_tempdir();
    let path = temp.path().join("config.toml");
    std::fs::write(&path, "auth_token = \"stale\"\n").expect("a permissive file to replace");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o666))
        .expect("the permissive mode is set");

    write_private_file(&path, "auth_token = \"probe\"\n").expect("the private file writes");

    let mode = std::fs::metadata(&path)
        .expect("the finished file")
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(
        mode, 0o600,
        "the private file must be readable and writable by its owner alone: mode was {mode:o}"
    );
    assert_eq!(
        std::fs::read_to_string(&path).expect("the finished file reads"),
        "auth_token = \"probe\"\n",
        "the rename must carry the new content, not the file it replaced"
    );
    let temporary = temp
        .path()
        .join(format!(".config.toml.tmp-{}", std::process::id()));
    assert!(
        !temporary.exists(),
        "the temporary file {temporary:?} must not survive the rename"
    );
}

#[tokio::test]
async fn create_pairing_returns_an_rpc_error_when_device_already_paired() {
    let temp = crate::test_util::fresh_tempdir();
    let (state, _store) = test_state(temp.path()).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let device_id = "test-device-duplicate".to_string();

    let first = rpc
        .create_pairing(&owner, device_id.clone(), "secret-1".to_string())
        .await
        .expect("first pairing creation succeeds");
    assert_eq!(first.device_id, device_id);

    let err = rpc
        .create_pairing(&owner, device_id.clone(), "secret-2".to_string())
        .await
        .expect_err("creating duplicate pairing must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);
    assert!(
        err.message().contains("already paired"),
        "expected duplicate pairing error, got: {}",
        err.message()
    );
}

#[tokio::test]
async fn toggle_plugin_returns_an_rpc_error_when_mcp_disconnect_fails() {
    let temp = crate::test_util::fresh_tempdir();
    let exe = std::env::current_exe()
        .expect("the test binary names itself")
        .to_string_lossy()
        .into_owned();
    let allowed = exe.clone();
    let (state, _store) = test_state_with(temp.path(), move |config| {
        config.allowed_commands = vec![allowed];
    })
    .await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let manifest = serde_json::json!({
        "name": "Enabled Plugin For Disconnect",
        "transport": "stdio",
        "command": exe,
        "args": ["--list"],
        "enabled": true,
    })
    .to_string();
    let installed = rpc
        .install_plugin(&owner, manifest)
        .await
        .expect("plugin installs cleanly in enabled state");
    assert!(installed.enabled);

    let err = rpc
        .toggle_plugin(&owner, installed.id, false)
        .await
        .expect_err("disabling an unconnected plugin must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);
}

#[tokio::test]
async fn get_active_harness_db_error_returns_an_rpc_error() {
    let temp = crate::test_util::fresh_tempdir();
    let corrupt_db = temp.path().join("corrupt_warsha.db");
    std::fs::write(&corrupt_db, b"not-a-sqlite-database-header")
        .expect("corrupt database file written");
    let settings = Arc::new(SettingsStore::open_unvalidated(&corrupt_db));
    let (state, _store) = test_state_with_custom_settings(temp.path(), settings).await;
    let rpc = WarshaRpc::new(state);
    let owner = owner_ext();
    let err = rpc
        .list_harnesses(&owner)
        .await
        .expect_err("corrupt settings db in list_harnesses must fail with an RPC error");
    assert_eq!(rpc_error_code(&err), -32000);
}

#[tokio::test]
async fn a_protected_file_is_marked_and_not_read() {
    let temp = crate::test_util::fresh_tempdir();
    let root = temp.path().join("repo");
    std::fs::create_dir_all(&root).expect("the directory is made");
    std::fs::write(root.join(".env"), "SECRET=true").expect("a file is written");
    std::fs::write(root.join("config.rs"), "pub fn x() {}").expect("a file is written");

    // The list_tree and read_text tests.
    let entries = crate::wave2::list_tree(&root, &root).expect("the root lists");

    let env_entry = entries
        .iter()
        .find(|e| e.name == ".env")
        .expect("entry should exist");
    assert!(env_entry.protected, "protected files should be marked");

    crate::wave2::read_text(&root, &root.join(".env"))
        .expect_err("protected files should not be served");
    crate::wave2::read_text(&root, &root.join("config.rs"))
        .expect("normal files should be readable");
}
