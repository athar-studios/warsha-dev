//! Where a provider's API key lives (PLAN.md M20, provider-RPC batch).
//!
//! A provider's *configuration* — its name, kind and base URL — is a settings row
//! in `warsha-store`. Its *secret* is not, and must never be: an API key in a
//! SQLite file is a key in every backup, every `SELECT *` pasted into a bug
//! report and every crash dump. So the two halves are stored in the two places
//! that suit them, and [`SecretStore`] is the one seam between the daemon and the
//! half that holds the secret:
//!
//! - **[`KeychainSecretStore`]** is what the daemon uses: the OS keychain, through
//!   the `store_key`/`load_key`/`delete_key` functions that already exist in
//!   [`crate::openai`]. This module adds no second keychain: it addresses the one
//!   seam that crate already had, under one service name
//!   ([`PROVIDER_KEYCHAIN_SERVICE`]) and with the provider's own name as the
//!   keychain *account*, so two providers cannot collide on one entry and a
//!   provider renamed by its owner is a different entry.
//! - **[`InMemorySecretStore`]** is the test double. The OS keychain is not
//!   available in a headless CI container or a WSL shell with no D-Bus secret
//!   service — `keyring` refuses with `PlatformFailure` there — so an integration
//!   test that drove `providers.add` through the real keychain would be a test of
//!   the runner, not of the daemon. The daemon therefore takes its store as a
//!   parameter, defaulting to the keychain.
//!
//! Nothing here logs a key, returns a key in an error and stores a key anywhere
//! but the store it was handed. `InMemorySecretStore`'s `Debug` impl prints the
//! accounts it holds and not the values, for the same reason `StoredPairing`'s
//! does.

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::RwLock as StdRwLock;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as TokioMutex;
use warsha_core::CredentialsRef;
use zeroize::Zeroize;

use crate::{delete_key, load_key, store_key, ProviderError, Result};

/// The keychain service every Warsha provider key is stored under.
///
/// One service for all providers, with the owner's name for the provider as the
/// account: a fixed service is what makes the entries findable (and wipeable) as
/// a group, and the per-provider account is what keeps them apart.
pub const PROVIDER_KEYCHAIN_SERVICE: &str = "warsha-provider";

/// The maximum duration to wait for an OS keychain operation before timing out.
///
/// On Linux with a locked keyring, or headless environments without secret service,
/// blocking calls to `keyring` can hang indefinitely waiting for user prompts or D-Bus responses.
/// Bounding keychain operations prevents wedging startup, health probes, or provider management.
pub const KEYCHAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// The stable text of the error a stored key that exists but cannot be used
/// produces (decrypt failure, truncated or foreign master key, unparsable secrets
/// file, or a blank value).
///
/// It is the contract between the secret stores and everything above them
/// (`providers.test`, `providers.list`, `providers.auth_status`, the desktop
/// Settings row): a key that cannot be read is **never** turned into an empty
/// string and sent to the provider as `Bearer `. It is never reported as a
/// plain missing key either, because the remedy differs
/// ("re-enter it" versus "add one").
pub const STORED_KEY_UNREADABLE: &str = "stored key could not be read; re-enter it";

impl ProviderError {
    /// The typed "a key is stored but cannot be read" error. Carries no account
    /// name, no path and no secret material.
    pub fn stored_key_unreadable() -> Self {
        ProviderError::StoredKeyUnreadable
    }

    /// True for the error [`ProviderError::stored_key_unreadable`] builds.
    pub fn is_stored_key_unreadable(&self) -> bool {
        matches!(self, ProviderError::StoredKeyUnreadable)
    }
}

/// One provider key, addressed by the provider's name.
///
/// Async because the keychain seam it wraps is (`store_key`/`load_key` are
/// `async`); a synchronous implementation would have to block the daemon's
/// runtime on a keychain prompt.
#[async_trait]
pub trait SecretStore: Send + Sync + fmt::Debug {
    /// Store `key` for `account`, replacing whatever was there.
    async fn store(&self, account: &str, key: &str) -> Result<()>;

    /// Read the key for `account`; an account with no entry is an error.
    async fn load(&self, account: &str) -> Result<String>;

    /// Forget `account`'s key. Deleting an account that has no entry is fine —
    /// removal is idempotent by design.
    async fn delete(&self, account: &str) -> Result<()>;
}

/// The OS keychain — Windows Credential Manager, macOS Keychain, or the freedesktop
/// Secret Service — under [`PROVIDER_KEYCHAIN_SERVICE`].
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct KeychainSecretStore;

impl KeychainSecretStore {
    /// The keychain service every provider key is filed under.
    pub const SERVICE: &'static str = PROVIDER_KEYCHAIN_SERVICE;

    /// The keychain store.
    pub fn new() -> Self {
        Self
    }

    /// The `CredentialsRef` that addresses `account` in the OS keychain.
    ///
    /// This is the address the crate's existing key helpers already understand,
    /// so there is exactly one piece of code in the workspace that names the
    /// keychain and this is not a second one.
    fn credentials(account: &str) -> CredentialsRef {
        CredentialsRef::Keychain {
            service: Self::SERVICE.to_string(),
            account: account.to_string(),
        }
    }
}

#[async_trait]
impl SecretStore for KeychainSecretStore {
    async fn store(&self, account: &str, key: &str) -> Result<()> {
        if key.trim().is_empty() {
            return Err(ProviderError::Auth("the API key is empty".to_string()));
        }
        store_key(&Self::credentials(account), Self::SERVICE, account, key).await
    }

    async fn load(&self, account: &str) -> Result<String> {
        let key = load_key(&Self::credentials(account), Self::SERVICE, account).await?;
        // An entry the keychain answers with a blank value is a damaged entry, not a
        // key: sending it would put `Bearer ` on the wire.
        if key.trim().is_empty() {
            return Err(ProviderError::stored_key_unreadable());
        }
        Ok(key)
    }

    async fn delete(&self, account: &str) -> Result<()> {
        delete_key(&Self::credentials(account)).await
    }
}

#[async_trait]
impl<S: SecretStore + ?Sized> SecretStore for Arc<S> {
    async fn store(&self, account: &str, key: &str) -> Result<()> {
        self.as_ref().store(account, key).await
    }

    async fn load(&self, account: &str) -> Result<String> {
        self.as_ref().load(account).await
    }

    async fn delete(&self, account: &str) -> Result<()> {
        self.as_ref().delete(account).await
    }
}
/// An in-memory store for tests and headless environments.
///
/// Storing credentials in plaintext on disk was explicitly rejected here to avoid plaintext keys
/// touching disk. Per the owner decision dated 2026-11-21, an ENCRYPTED file-backed store
/// ([`EncryptedFileSecretStore`]) is now approved strictly as a fallback when the OS keychain
/// is locked or unavailable, using XChaCha20-Poly1305 with random nonces and 0600 file
/// permissions so plaintext keys never touch the disk.
#[derive(Default)]
pub struct InMemorySecretStore {
    entries: Mutex<HashMap<String, String>>,
}

impl fmt::Debug for InMemorySecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // The accounts, never the keys: a `Debug` that printed the map would make
        // `tracing::debug!("{store:?}")` a way to leak every key in the process.
        f.debug_struct("InMemorySecretStore")
            .field("accounts", &self.accounts())
            .finish()
    }
}

impl InMemorySecretStore {
    /// An empty store.
    pub fn new() -> Self {
        Self::default()
    }

    /// What is stored for `account`, for a test that asserts the seam was used.
    pub fn key_for(&self, account: &str) -> Option<String> {
        self.lock().get(account).cloned()
    }

    /// Every account holding a key, in name order.
    pub fn accounts(&self) -> Vec<String> {
        let mut names: Vec<String> = self.lock().keys().cloned().collect();
        names.sort();
        names
    }

    /// The map, with a poisoned lock read as the panic it is rather than
    /// panicking again in a drop.
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        match self.entries.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }
}

#[async_trait]
impl SecretStore for InMemorySecretStore {
    async fn store(&self, account: &str, key: &str) -> Result<()> {
        self.lock().insert(account.to_string(), key.to_string());
        Ok(())
    }

    async fn load(&self, account: &str) -> Result<String> {
        self.lock().get(account).cloned().ok_or_else(|| {
            ProviderError::Auth(format!("no API key is stored for provider {account}"))
        })
    }

    async fn delete(&self, account: &str) -> Result<()> {
        self.lock().remove(account);
        Ok(())
    }
}

/// Master key file name in data_dir
pub const SECRETS_KEY_FILE: &str = "provider-secrets.key";
/// Encrypted secrets map file name in data_dir
pub const SECRETS_MAP_FILE: &str = "provider-secrets.enc.json";

fn reject_symlink(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(ProviderError::Auth(format!(
            "refusing symlinked secret path: {}",
            path.display()
        ))),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(ProviderError::Auth(format!(
            "failed to inspect secret path {}: {err}",
            path.display()
        ))),
    }
}

#[cfg(unix)]
fn set_restricted_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
}

#[cfg(unix)]
fn set_restricted_dir_permissions(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

#[cfg(windows)]
fn restrict_file_to_owner(path: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, ERROR_SUCCESS, HANDLE, HLOCAL};
    use windows::Win32::Security::Authorization::{
        SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W, SET_ACCESS, SE_FILE_OBJECT,
        TRUSTEE_IS_SID, TRUSTEE_IS_USER, TRUSTEE_W,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION, NO_INHERITANCE,
        PROTECTED_DACL_SECURITY_INFORMATION, PSID, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    const FILE_ALL_ACCESS_MASK: u32 = 0x001F_01FF;

    struct OwnedHandle(HANDLE);
    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            // SAFETY: `self.0` was populated by OpenProcessToken on the current process.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    struct OwnedLocal(*mut std::ffi::c_void);
    impl Drop for OwnedLocal {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` came from SetEntriesInAclW (`LocalAlloc`-backed ACL).
                unsafe {
                    let _ = LocalFree(Some(HLOCAL(self.0)));
                }
            }
        }
    }

    let mut token = HANDLE::default();
    // SAFETY: GetCurrentProcess returns a pseudo-handle; `token` receives an owned handle.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("OpenProcessToken failed: {e}"),
        )
    })?;
    let token = OwnedHandle(token);

    let mut needed = 0u32;
    // SAFETY: probing the required buffer length for TokenUser.
    let _ = unsafe { GetTokenInformation(token.0, TokenUser, None, 0, &mut needed) };
    if needed == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "GetTokenInformation returned empty TokenUser buffer size",
        ));
    }
    let mut buf = vec![0u8; needed as usize];
    // SAFETY: `buf` is at least `needed` bytes and read via `read_unaligned`.
    unsafe {
        GetTokenInformation(
            token.0,
            TokenUser,
            Some(buf.as_mut_ptr().cast()),
            needed,
            &mut needed,
        )
    }
    .map_err(|e| {
        std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("GetTokenInformation failed: {e}"),
        )
    })?;
    // SAFETY: `GetTokenInformation` wrote a `TOKEN_USER` followed by its SID inside `buf`.
    let token_user: TOKEN_USER = unsafe { std::ptr::read_unaligned(buf.as_ptr().cast()) };
    let owner_sid: PSID = token_user.User.Sid;

    let access = [EXPLICIT_ACCESS_W {
        grfAccessPermissions: FILE_ALL_ACCESS_MASK,
        grfAccessMode: SET_ACCESS,
        grfInheritance: NO_INHERITANCE,
        Trustee: TRUSTEE_W {
            pMultipleTrustee: std::ptr::null_mut(),
            MultipleTrusteeOperation: Default::default(),
            TrusteeForm: TRUSTEE_IS_SID,
            TrusteeType: TRUSTEE_IS_USER,
            ptstrName: PWSTR(owner_sid.0.cast()),
        },
    }];

    let mut acl: *mut ACL = std::ptr::null_mut();
    // SAFETY: `access` points to a single valid EXPLICIT_ACCESS_W backed by `buf`.
    let err = unsafe { SetEntriesInAclW(Some(&access), None, &mut acl) };
    if err != ERROR_SUCCESS {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("SetEntriesInAclW failed with {err:?}"),
        ));
    }
    let _acl_guard = OwnedLocal(acl.cast());

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `wide` is NUL-terminated UTF-16 and `acl` stays alive for the call.
    let err = unsafe {
        SetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            None,
            None,
            Some(acl),
            None,
        )
    };
    if err != ERROR_SUCCESS {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            format!("SetNamedSecurityInfoW failed with {err:?}"),
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn set_restricted_permissions(path: &Path) -> std::io::Result<()> {
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    #[cfg(windows)]
    restrict_file_to_owner(path)?;
    Ok(())
}

#[cfg(not(unix))]
fn set_restricted_dir_permissions(path: &Path) -> std::io::Result<()> {
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    #[cfg(windows)]
    restrict_file_to_owner(path)?;
    Ok(())
}

#[cfg(unix)]
fn create_restricted_file(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true).mode(0o600);
    options.open(path)
}

#[cfg(not(unix))]
fn create_restricted_file(path: &Path) -> std::io::Result<std::fs::File> {
    reject_symlink(path)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e.to_string()))?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(path)?;
    set_restricted_permissions(path)?;
    Ok(file)
}

fn ensure_restricted_dir(dir: &Path) -> Result<()> {
    reject_symlink(dir)?;
    if !dir.exists() {
        std::fs::create_dir_all(dir)
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    }
    let _ = set_restricted_dir_permissions(dir);
    Ok(())
}

/// Read the wrapping key without ever creating one: a missing or malformed key file
/// next to existing ciphertext means that ciphertext is unreadable, and a freshly
/// generated key would only make that permanent while looking like success.
fn read_master_key(key_path: &Path) -> Result<[u8; 32]> {
    if reject_symlink(key_path).is_err() {
        return Err(ProviderError::stored_key_unreadable());
    }
    let bytes = std::fs::read(key_path).map_err(|_| ProviderError::stored_key_unreadable())?;
    if bytes.len() != 32 {
        return Err(ProviderError::stored_key_unreadable());
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

fn get_or_create_master_key(key_path: &Path) -> Result<[u8; 32]> {
    reject_symlink(key_path)?;
    if key_path.exists() {
        return read_master_key(key_path);
    }
    let mut key = [0u8; 32];
    rand::rng().fill_bytes(&mut key);
    let tmp_path = key_path.with_extension("key.tmp");
    let mut file = create_restricted_file(&tmp_path)
        .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    std::io::Write::write_all(&mut file, &key)
        .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    drop(file);
    set_restricted_permissions(&tmp_path)
        .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    std::fs::rename(&tmp_path, key_path)
        .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    set_restricted_permissions(key_path)
        .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
    Ok(key)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EncryptedSecretEntry {
    nonce: String,
    ciphertext: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct EncryptedSecretsFile {
    version: u32,
    #[serde(default)]
    accounts: HashMap<String, EncryptedSecretEntry>,
}

/// An encrypted file-backed secret store that keeps provider keys in an AEAD-encrypted
/// JSON file (`provider-secrets.enc.json`) with owner-only permissions (`0600` on Unix,
/// single-owner protected DACL on Windows) under the daemon's data directory.
///
/// Encryption uses XChaCha20-Poly1305 with a cryptographically random 24-byte nonce
/// per entry. The 32-byte wrapping key (`provider-secrets.key`) is generated once with
/// owner-only permissions.
///
/// Security tradeoff:
/// By default both `provider-secrets.enc.json` and `provider-secrets.key` live in `data_dir`
/// (unless [`Self::with_key_dir`] places the key outside `data_dir`). That protects against
/// SQLite dumps, casual plaintext greps, and other local users on the host, **but** any
/// backup or attacker with read access to `data_dir` has both key and ciphertext — equivalent
/// to a `0600` secret file on disk. Plaintext secrets never touch logs.
#[derive(Clone)]
pub struct EncryptedFileSecretStore {
    data_dir: PathBuf,
    key_path: PathBuf,
    file_path: PathBuf,
    lock: Arc<TokioMutex<()>>,
}

impl fmt::Debug for EncryptedFileSecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Redact everything except file path: secrets must never leak via Debug.
        f.debug_struct("EncryptedFileSecretStore")
            .field("file_path", &self.file_path)
            .finish()
    }
}

impl EncryptedFileSecretStore {
    /// Create a new encrypted file secret store in `data_dir`.
    pub fn new(data_dir: impl AsRef<Path>) -> Result<Self> {
        let dir = data_dir.as_ref();
        Self::with_key_dir(dir, dir)
    }

    /// Create a new encrypted file secret store keeping the encrypted JSON file in
    /// `data_dir` and the wrapping key in `key_dir`.
    pub fn with_key_dir(data_dir: impl AsRef<Path>, key_dir: impl AsRef<Path>) -> Result<Self> {
        let dir = data_dir.as_ref().to_path_buf();
        let kdir = key_dir.as_ref().to_path_buf();
        Ok(Self {
            key_path: kdir.join(SECRETS_KEY_FILE),
            file_path: dir.join(SECRETS_MAP_FILE),
            data_dir: dir,
            lock: Arc::new(TokioMutex::new(())),
        })
    }

    /// Path to the encrypted JSON file.
    pub fn file_path(&self) -> &Path {
        &self.file_path
    }

    /// Path to the master key file.
    pub fn key_path(&self) -> &Path {
        &self.key_path
    }
}

#[async_trait]
impl SecretStore for EncryptedFileSecretStore {
    async fn store(&self, account: &str, secret: &str) -> Result<()> {
        if secret.trim().is_empty() {
            return Err(ProviderError::Auth("the API key is empty".to_string()));
        }
        let _guard = self.lock.lock().await;

        ensure_restricted_dir(&self.data_dir)?;
        if let Some(key_parent) = self.key_path.parent() {
            ensure_restricted_dir(key_parent)?;
        }
        reject_symlink(&self.file_path)?;
        reject_symlink(&self.key_path)?;

        // Never replace the wrapping key while existing ciphertext needs it.
        let mut master_key = if self.file_path.exists() {
            read_master_key(&self.key_path)?
        } else {
            get_or_create_master_key(&self.key_path)?
        };
        let mut file_content = if self.file_path.exists() {
            let data = std::fs::read_to_string(&self.file_path)
                .map_err(|_| ProviderError::stored_key_unreadable())?;
            serde_json::from_str::<EncryptedSecretsFile>(&data)
                .map_err(|_| ProviderError::stored_key_unreadable())?
        } else {
            EncryptedSecretsFile {
                version: 1,
                accounts: HashMap::new(),
            }
        };

        let mut nonce_bytes = [0u8; 24];
        rand::rng().fill_bytes(&mut nonce_bytes);

        let cipher = XChaCha20Poly1305::new(Key::from_slice(&master_key));
        master_key.zeroize();

        let ciphertext = cipher
            .encrypt(XNonce::from_slice(&nonce_bytes), secret.as_bytes())
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;

        let entry = EncryptedSecretEntry {
            nonce: BASE64_STANDARD.encode(nonce_bytes),
            ciphertext: BASE64_STANDARD.encode(ciphertext),
        };

        file_content.version = 1;
        file_content.accounts.insert(account.to_string(), entry);

        let json_bytes = serde_json::to_vec_pretty(&file_content)
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;

        let tmp_path = self.file_path.with_extension("tmp");
        let mut tmp_file = create_restricted_file(&tmp_path)
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
        std::io::Write::write_all(&mut tmp_file, &json_bytes)
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
        let _ = set_restricted_permissions(&tmp_path);
        std::fs::rename(&tmp_path, &self.file_path)
            .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
        let _ = set_restricted_permissions(&self.file_path);

        Ok(())
    }

    async fn load(&self, account: &str) -> Result<String> {
        let _guard = self.lock.lock().await;

        let no_key = || ProviderError::Auth(format!("no API key is stored for provider {account}"));
        if reject_symlink(&self.file_path).is_err() {
            return Err(ProviderError::stored_key_unreadable());
        }
        if !self.file_path.exists() {
            return Err(no_key());
        }

        // From here on an entry may exist, so every failure is "stored but cannot be
        // read" (typed), never a missing key and never an empty string.
        let unreadable = |stage: &str| {
            tracing::warn!(stage, "encrypted secret entry could not be read");
            ProviderError::stored_key_unreadable()
        };
        let data = std::fs::read_to_string(&self.file_path).map_err(|_| unreadable("read"))?;
        let file_content: EncryptedSecretsFile =
            serde_json::from_str(&data).map_err(|_| unreadable("parse"))?;

        let entry = file_content.accounts.get(account).ok_or_else(no_key)?;

        let nonce_bytes = BASE64_STANDARD
            .decode(&entry.nonce)
            .map_err(|_| unreadable("nonce"))?;
        if nonce_bytes.len() != 24 {
            return Err(unreadable("nonce-length"));
        }
        let ciphertext_bytes = BASE64_STANDARD
            .decode(&entry.ciphertext)
            .map_err(|_| unreadable("ciphertext"))?;

        let mut master_key = read_master_key(&self.key_path).map_err(|_| unreadable("key"))?;
        let cipher = XChaCha20Poly1305::new(Key::from_slice(&master_key));
        master_key.zeroize();

        let decrypted = cipher
            .decrypt(XNonce::from_slice(&nonce_bytes), ciphertext_bytes.as_ref())
            .map_err(|_| unreadable("decrypt"))?;
        let key_str = String::from_utf8(decrypted).map_err(|_| unreadable("utf8"))?;
        if key_str.trim().is_empty() {
            return Err(unreadable("blank"));
        }
        Ok(key_str)
    }

    async fn delete(&self, account: &str) -> Result<()> {
        let _guard = self.lock.lock().await;

        reject_symlink(&self.file_path)?;
        if !self.file_path.exists() {
            return Ok(());
        }

        let data = std::fs::read_to_string(&self.file_path)
            .map_err(|_| ProviderError::stored_key_unreadable())?;
        let mut file_content: EncryptedSecretsFile =
            serde_json::from_str(&data).map_err(|_| ProviderError::stored_key_unreadable())?;

        if file_content.accounts.remove(account).is_some() {
            let json_bytes = serde_json::to_vec_pretty(&file_content)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
            let tmp_path = self.file_path.with_extension("tmp");
            let mut tmp_file = create_restricted_file(&tmp_path)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
            std::io::Write::write_all(&mut tmp_file, &json_bytes)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
            drop(tmp_file);
            set_restricted_permissions(&tmp_path)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
            std::fs::rename(&tmp_path, &self.file_path)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
            set_restricted_permissions(&self.file_path)
                .map_err(|_| ProviderError::Auth("fallback store failed".to_string()))?;
        }

        Ok(())
    }
}

fn is_unavailable_keychain_error(err: &ProviderError) -> bool {
    let lower = err.to_string().to_ascii_lowercase();
    lower.contains("no entry")
        || lower.contains("no matching entry")
        || lower.contains("no d-bus")
        || lower.contains("no storage access")
        || lower.contains("secret service")
        || lower.contains("couldn't access")
}

/// A secret store that tries the primary store first (typically the OS keychain),
/// and seamlessly falls back to a secondary encrypted store (typically [`EncryptedFileSecretStore`])
/// if the primary store is locked, unavailable, or times out.
#[derive(Clone)]
pub struct FallbackSecretStore {
    primary: Arc<dyn SecretStore>,
    fallback: Arc<dyn SecretStore>,
    primary_timeout: Duration,
}

impl FallbackSecretStore {
    /// Create a new fallback secret store with default 1.5s primary timeout.
    pub fn new(primary: Arc<dyn SecretStore>, fallback: Arc<dyn SecretStore>) -> Self {
        Self {
            primary,
            fallback,
            primary_timeout: Duration::from_millis(1500),
        }
    }

    /// Override the primary store timeout.
    pub fn with_primary_timeout(mut self, timeout: Duration) -> Self {
        self.primary_timeout = timeout;
        self
    }

    /// Reference to the primary secret store.
    pub fn primary(&self) -> &Arc<dyn SecretStore> {
        &self.primary
    }

    /// Reference to the fallback secret store.
    pub fn fallback(&self) -> &Arc<dyn SecretStore> {
        &self.fallback
    }
}

impl fmt::Debug for FallbackSecretStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FallbackSecretStore")
            .field("primary", &self.primary)
            .field("fallback", &self.fallback)
            .finish()
    }
}

#[async_trait]
impl SecretStore for FallbackSecretStore {
    async fn store(&self, account: &str, key: &str) -> Result<()> {
        match tokio::time::timeout(self.primary_timeout, self.primary.store(account, key)).await {
            Ok(Ok(())) => {
                // Evict any older fallback copy once the OS keychain succeeds.
                self.fallback.delete(account).await?;
                Ok(())
            }
            Ok(Err(primary_err)) => {
                tracing::warn!(
                    account,
                    "OS keychain store failed; falling back to encrypted secret store: {primary_err}"
                );
                self.fallback.store(account, key).await
            }
            Err(_) => {
                tracing::warn!(
                    account,
                    timeout_secs = self.primary_timeout.as_secs_f32(),
                    "OS keychain store timed out; falling back to encrypted secret store"
                );
                self.fallback.store(account, key).await
            }
        }
    }

    async fn load(&self, account: &str) -> Result<String> {
        match tokio::time::timeout(self.primary_timeout, self.primary.load(account)).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(primary_err)) => match self.fallback.load(account).await {
                Ok(val) => Ok(val),
                // A fallback entry that exists but cannot be decrypted is the
                // more specific truth than the keychain's "no entry": report it
                // so the owner is told to re-enter the key, not to add one.
                Err(fallback_err) if fallback_err.is_stored_key_unreadable() => Err(fallback_err),
                Err(_) => Err(primary_err),
            },
            Err(_) => match self.fallback.load(account).await {
                Ok(val) => Ok(val),
                Err(fallback_err) if fallback_err.is_stored_key_unreadable() => Err(fallback_err),
                Err(_) => Err(ProviderError::Auth(format!(
                    "keychain timed out after {}s",
                    self.primary_timeout.as_secs()
                ))),
            },
        }
    }

    async fn delete(&self, account: &str) -> Result<()> {
        let primary_res =
            tokio::time::timeout(self.primary_timeout, self.primary.delete(account)).await;
        self.fallback.delete(account).await?;
        match primary_res {
            Ok(Ok(())) => Ok(()),
            Ok(Err(primary_err)) if is_unavailable_keychain_error(&primary_err) => Ok(()),
            Ok(Err(primary_err)) => Err(primary_err),
            Err(_) => Err(ProviderError::Auth(format!(
                "keychain delete timed out after {}s",
                self.primary_timeout.as_secs()
            ))),
        }
    }
}

static GLOBAL_FALLBACK_STORE: StdRwLock<Option<Arc<dyn SecretStore>>> = StdRwLock::new(None);

/// Register a global fallback secret store used by adapter key loading/storage helpers.
pub fn set_fallback_store(store: Arc<dyn SecretStore>) {
    if let Ok(mut lock) = GLOBAL_FALLBACK_STORE.write() {
        *lock = Some(store);
    }
}

/// Clear any registered global fallback secret store.
pub fn clear_fallback_store() {
    if let Ok(mut lock) = GLOBAL_FALLBACK_STORE.write() {
        *lock = None;
    }
}

/// Retrieve the currently registered global fallback secret store, if any.
pub fn fallback_store() -> Option<Arc<dyn SecretStore>> {
    GLOBAL_FALLBACK_STORE
        .read()
        .ok()
        .and_then(|lock| lock.clone())
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn store_load_and_delete_round_trip() {
        let store = InMemorySecretStore::new();

        store
            .store("open_router", "sk-or-canary")
            .await
            .expect("stored");
        assert_eq!(
            store.load("open_router").await.expect("loaded"),
            "sk-or-canary"
        );
        assert_eq!(
            store.key_for("open_router").as_deref(),
            Some("sk-or-canary")
        );

        store.delete("open_router").await.expect("deleted");
        assert!(store.load("open_router").await.is_err());
        // Deleting what is not there is not an error: removal is idempotent.
        store.delete("open_router").await.expect("delete again");
    }

    #[tokio::test]
    async fn two_providers_do_not_share_one_entry() {
        let store = InMemorySecretStore::new();
        store
            .store("open_router", "sk-or-canary")
            .await
            .expect("stored");
        store
            .store("deep_seek", "sk-ds-canary")
            .await
            .expect("stored");

        assert_eq!(store.accounts(), vec!["deep_seek", "open_router"]);
        assert_eq!(
            store.load("open_router").await.expect("loaded"),
            "sk-or-canary"
        );
        assert_eq!(
            store.load("deep_seek").await.expect("loaded"),
            "sk-ds-canary"
        );

        // Removing one leaves the other alone.
        store.delete("open_router").await.expect("deleted");
        assert_eq!(
            store.load("deep_seek").await.expect("loaded"),
            "sk-ds-canary"
        );
    }

    #[tokio::test]
    async fn a_re_store_replaces_the_previous_key() {
        let store = InMemorySecretStore::new();
        store.store("kimi", "sk-old").await.expect("stored");
        store.store("kimi", "sk-new").await.expect("replaced");

        assert_eq!(store.load("kimi").await.expect("loaded"), "sk-new");
        assert_eq!(store.accounts(), vec!["kimi"]);
    }

    #[tokio::test]
    async fn debug_prints_accounts_and_not_keys() {
        let store = InMemorySecretStore::new();
        store.store("glm", "sk-glm-canary").await.expect("stored");

        let rendered = format!("{store:?}");
        assert!(rendered.contains("glm"), "the account is not a secret");
        // `HashMap`'s own `Debug` would print the value, so this store must not
        // derive it — this is the assertion that keeps that true.
        assert!(
            !rendered.contains("sk-glm-canary"),
            "a key must never be printable: {rendered}"
        );
    }

    #[test]
    fn the_keychain_store_names_the_service_and_the_account() -> Result<()> {
        let credentials = KeychainSecretStore::credentials("my-gateway");
        match credentials {
            CredentialsRef::Keychain { service, account } => {
                assert_eq!(service, PROVIDER_KEYCHAIN_SERVICE);
                assert_eq!(account, "my-gateway");
                Ok(())
            }
            other => Err(ProviderError::Auth(format!(
                "expected a keychain reference, got {other:?}"
            ))),
        }
    }

    #[derive(Debug)]
    struct FailingSecretStore;

    #[async_trait]
    impl SecretStore for FailingSecretStore {
        async fn store(&self, _account: &str, _key: &str) -> Result<()> {
            Err(ProviderError::Auth("keychain is locked".to_string()))
        }
        async fn load(&self, _account: &str) -> Result<String> {
            Err(ProviderError::Auth("keychain is locked".to_string()))
        }
        async fn delete(&self, _account: &str) -> Result<()> {
            Err(ProviderError::Auth("keychain is locked".to_string()))
        }
    }

    #[derive(Debug)]
    struct HangingSecretStore;

    #[async_trait]
    impl SecretStore for HangingSecretStore {
        async fn store(&self, _account: &str, _key: &str) -> Result<()> {
            tokio::time::sleep(Duration::from_secs(60)).await;
            Ok(())
        }
        async fn load(&self, _account: &str) -> Result<String> {
            tokio::time::sleep(Duration::from_secs(60)).await;
            Ok("hung".to_string())
        }
        async fn delete(&self, _account: &str) -> Result<()> {
            tokio::time::sleep(Duration::from_secs(60)).await;
            Ok(())
        }
    }

    #[tokio::test]
    async fn keychain_primary_does_not_create_file_or_consult_fallback() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        let primary = Arc::new(InMemorySecretStore::new());
        let store = FallbackSecretStore::new(primary.clone(), fallback.clone());

        store
            .store("openai", "sk-secret-key-1234")
            .await
            .expect("stored");

        // Primary has the key
        assert_eq!(
            primary.load("openai").await.expect("loaded"),
            "sk-secret-key-1234"
        );

        // Fallback file was NOT created
        assert!(
            !fallback.file_path().exists(),
            "fallback file must not exist when primary succeeds"
        );
    }

    #[tokio::test]
    async fn fallback_on_lock_stores_to_encrypted_file() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        let primary = Arc::new(FailingSecretStore);
        let store = FallbackSecretStore::new(primary, fallback.clone());

        let secret_key = "sk-fallback-test-secret-9999";
        store
            .store("openai", secret_key)
            .await
            .expect("stored to fallback");

        // File exists
        assert!(fallback.file_path().exists(), "fallback file must exist");

        // Raw bytes do not contain secret_key
        let raw_bytes = std::fs::read(fallback.file_path()).expect("read file");
        let raw_content = String::from_utf8_lossy(&raw_bytes);
        assert!(
            !raw_content.contains(secret_key),
            "raw content must never contain plaintext secret"
        );
    }

    #[tokio::test]
    async fn encrypted_at_rest_permissions_and_ciphertext() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let store = EncryptedFileSecretStore::new(tmp.path()).expect("store");
        let secret_key = "sk-plaintext-must-not-appear-on-disk";

        store
            .store("test-provider", secret_key)
            .await
            .expect("stored");

        assert!(store.file_path().exists());
        assert!(store.key_path().exists());

        let raw_file = std::fs::read(store.file_path()).expect("read file");
        let raw_key = std::fs::read(store.key_path()).expect("read key file");

        assert_eq!(raw_key.len(), 32);
        assert!(!String::from_utf8_lossy(&raw_file).contains(secret_key));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_perms = std::fs::metadata(store.file_path())
                .expect("metadata")
                .permissions()
                .mode();
            let key_perms = std::fs::metadata(store.key_path())
                .expect("metadata")
                .permissions()
                .mode();
            assert_eq!(file_perms & 0o777, 0o600, "secrets file must be 0600");
            assert_eq!(key_perms & 0o777, 0o600, "key file must be 0600");
        }
    }

    #[tokio::test]
    async fn read_from_fallback_when_keychain_fails() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        let primary = Arc::new(FailingSecretStore);
        let store = FallbackSecretStore::new(primary, fallback.clone());

        // Pre-populate fallback
        fallback
            .store("anthropic", "sk-ant-fallback-key")
            .await
            .expect("stored");

        // Store load falls back to encrypted file
        let loaded = store.load("anthropic").await.expect("loaded from fallback");
        assert_eq!(loaded, "sk-ant-fallback-key");
    }

    #[tokio::test]
    async fn no_logging_of_secrets() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let store = EncryptedFileSecretStore::new(tmp.path()).expect("store");
        let sensitive_key = "sk-ultra-secret-key-material-do-not-leak";

        // Debug output does not leak
        let debug_str = format!("{store:?}");
        assert!(!debug_str.contains(sensitive_key));

        let fallback_store = FallbackSecretStore::new(
            Arc::new(InMemorySecretStore::new()),
            Arc::new(store.clone()),
        );
        let fb_debug = format!("{fallback_store:?}");
        assert!(!fb_debug.contains(sensitive_key));

        // Non-existent key error does not leak
        let err = store.load("missing_provider").await.unwrap_err();
        let err_str = err.to_string();
        assert!(!err_str.contains(sensitive_key));
        assert!(err_str.contains("no API key is stored for provider missing_provider"));

        // Corrupted file error does not leak key
        std::fs::write(store.file_path(), b"corrupted data").expect("write corrupt");
        let err = store.load("test").await.unwrap_err();
        let err_str = err.to_string();
        assert!(err_str.contains(STORED_KEY_UNREADABLE));
        assert!(!err_str.contains(sensitive_key));
    }

    #[tokio::test]
    async fn delete_semantics_removes_from_both_and_is_idempotent() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        let primary = Arc::new(InMemorySecretStore::new());
        let store = FallbackSecretStore::new(primary.clone(), fallback.clone());

        // Store in both
        primary
            .store("openai", "key-primary")
            .await
            .expect("primary store");
        fallback
            .store("openai", "key-fallback")
            .await
            .expect("fallback store");

        assert!(primary.load("openai").await.is_ok());
        assert!(fallback.load("openai").await.is_ok());

        // Delete removes from both
        store.delete("openai").await.expect("delete");
        assert!(primary.load("openai").await.is_err());
        assert!(fallback.load("openai").await.is_err());

        // Second delete is idempotent Ok
        store.delete("openai").await.expect("second delete is ok");
    }

    #[tokio::test]
    async fn fallback_on_keychain_timeout() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        let primary = Arc::new(HangingSecretStore);
        let store = FallbackSecretStore::new(primary, fallback.clone())
            .with_primary_timeout(Duration::from_millis(50));

        let secret = "sk-timeout-key";
        store
            .store("openai", secret)
            .await
            .expect("stored despite timeout");
        assert_eq!(fallback.load("openai").await.expect("loaded"), secret);

        let loaded = store
            .load("openai")
            .await
            .expect("loaded despite primary timeout");
        assert_eq!(loaded, secret);
    }

    #[tokio::test]
    async fn an_entry_that_cannot_be_decrypted_is_a_typed_error_never_an_empty_key() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let store = EncryptedFileSecretStore::new(tmp.path()).expect("store");
        store
            .store("9router", "sk-live-secret-1234")
            .await
            .expect("store");

        // The wrapping key is replaced by another 32-byte key (a profile restored
        // from a backup, a key file regenerated by another build).
        std::fs::write(store.key_path(), [7u8; 32]).expect("swap key");
        let err = store.load("9router").await.expect_err("must not decrypt");
        assert!(err.is_stored_key_unreadable(), "typed error, got {err}");
        assert!(!err.to_string().contains("sk-live-secret-1234"));

        // A missing key file is the same typed error and must NOT mint a new key.
        std::fs::remove_file(store.key_path()).expect("rm key");
        let err = store.load("9router").await.expect_err("no key file");
        assert!(err.is_stored_key_unreadable(), "typed error, got {err}");
        assert!(!store.key_path().exists(), "load must never create a key");

        // A truncated key file likewise.
        std::fs::write(store.key_path(), [1u8; 5]).expect("short key");
        let err = store.load("9router").await.expect_err("short key");
        assert!(err.is_stored_key_unreadable(), "typed error, got {err}");

        // A genuinely absent account stays "no key", not "unreadable".
        let err = store.load("other").await.expect_err("absent");
        assert!(!err.is_stored_key_unreadable());
    }

    #[tokio::test]
    async fn blank_keys_are_refused_on_store_and_on_read() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let store = EncryptedFileSecretStore::new(tmp.path()).expect("store");
        assert!(store.store("a", "").await.is_err());
        assert!(store.store("a", "  \n").await.is_err());
        assert!(!store.file_path().exists());
    }

    #[tokio::test]
    async fn fallback_surfaces_an_unreadable_fallback_entry_over_the_primary_miss() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        fallback
            .store("9router", "sk-abc-123456")
            .await
            .expect("store");
        std::fs::write(fallback.key_path(), [9u8; 32]).expect("swap key");

        // Primary has no entry (a different, ordinary error); fallback entry is broken.
        let store = FallbackSecretStore::new(Arc::new(InMemorySecretStore::new()), fallback);
        let err = store.load("9router").await.expect_err("unreadable");
        assert!(err.is_stored_key_unreadable(), "got {err}");

        // Primary hang: same answer.
        let tmp2 = tempfile::tempdir().expect("tempdir");
        let fallback2 = Arc::new(EncryptedFileSecretStore::new(tmp2.path()).expect("store"));
        fallback2.store("x", "sk-abc-123456").await.expect("store");
        std::fs::write(fallback2.key_path(), [9u8; 32]).expect("swap key");
        let hung = FallbackSecretStore::new(Arc::new(HangingSecretStore), fallback2)
            .with_primary_timeout(Duration::from_millis(30));
        let err = hung.load("x").await.expect_err("unreadable");
        assert!(err.is_stored_key_unreadable(), "got {err}");
    }

    #[tokio::test]
    async fn m1_stale_fallback_is_evicted_when_primary_succeeds_and_delete_surfaces_errors() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let fallback = Arc::new(EncryptedFileSecretStore::new(tmp.path()).expect("store"));
        fallback
            .store("openai", "sk-stale-fallback-123")
            .await
            .expect("seed stale fallback");

        let healthy_primary = Arc::new(InMemorySecretStore::new());
        let recovered = FallbackSecretStore::new(healthy_primary.clone(), fallback.clone());
        recovered
            .store("openai", "sk-fresh-primary-456")
            .await
            .expect("store into recovered primary");
        assert_eq!(
            healthy_primary.load("openai").await.expect("primary"),
            "sk-fresh-primary-456"
        );
        assert!(
            fallback.load("openai").await.is_err(),
            "stale fallback entry must be deleted once primary store succeeds"
        );

        let locked = FallbackSecretStore::new(Arc::new(FailingSecretStore), fallback.clone());
        let err = locked
            .delete("openai")
            .await
            .expect_err("locked primary delete must fail rather than return Ok");
        assert!(err.to_string().contains("keychain is locked"));

        let timed_out = FallbackSecretStore::new(Arc::new(HangingSecretStore), fallback.clone())
            .with_primary_timeout(Duration::from_millis(30));
        let err = timed_out
            .delete("openai")
            .await
            .expect_err("timed-out primary delete must fail rather than return Ok");
        assert!(err.to_string().contains("timed out"));

        std::fs::write(fallback.file_path(), b"not-valid-json").expect("corrupt fallback");
        let corrupt = FallbackSecretStore::new(healthy_primary, fallback);
        assert!(
            corrupt.delete("openai").await.is_err(),
            "corrupt fallback file on delete must surface error"
        );
    }

    #[tokio::test]
    async fn m1_encrypted_store_supports_separate_key_dir_and_rejects_symlinks() {
        let data_tmp = tempfile::tempdir().expect("data dir");
        let key_tmp = tempfile::tempdir().expect("key dir");
        let store = EncryptedFileSecretStore::with_key_dir(data_tmp.path(), key_tmp.path())
            .expect("separate key dir store");

        store
            .store("anthropic", "sk-ant-123456")
            .await
            .expect("store with separate key dir");
        assert!(!data_tmp.path().join(SECRETS_KEY_FILE).exists());
        assert!(key_tmp.path().join(SECRETS_KEY_FILE).exists());
        assert_eq!(
            store.load("anthropic").await.expect("load"),
            "sk-ant-123456"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let key_mode = std::fs::metadata(store.key_path())
                .expect("key meta")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(key_mode, 0o600);

            let real_dir = tempfile::tempdir().expect("real dir");
            let real_store = EncryptedFileSecretStore::new(real_dir.path()).expect("real store");
            real_store
                .store("x", "sk-real-secret")
                .await
                .expect("seed real encrypted store");

            // Case 1: map file is a symlink to a valid, decryptable map (with real key copied).
            let sym_map_dir = tempfile::tempdir().expect("sym map dir");
            std::fs::copy(
                real_dir.path().join(SECRETS_KEY_FILE),
                sym_map_dir.path().join(SECRETS_KEY_FILE),
            )
            .expect("copy key");
            std::os::unix::fs::symlink(
                real_dir.path().join(SECRETS_MAP_FILE),
                sym_map_dir.path().join(SECRETS_MAP_FILE),
            )
            .expect("symlink map");
            let sym_map_store =
                EncryptedFileSecretStore::new(sym_map_dir.path()).expect("sym map store");
            assert!(sym_map_store.store("y", "sk-123").await.is_err());
            assert!(sym_map_store.load("x").await.is_err());
            assert!(sym_map_store.delete("x").await.is_err());

            // Case 2: key file is a symlink to a valid 32-byte key (with real map copied).
            let sym_key_dir = tempfile::tempdir().expect("sym key dir");
            std::fs::copy(
                real_dir.path().join(SECRETS_MAP_FILE),
                sym_key_dir.path().join(SECRETS_MAP_FILE),
            )
            .expect("copy map");
            std::os::unix::fs::symlink(
                real_dir.path().join(SECRETS_KEY_FILE),
                sym_key_dir.path().join(SECRETS_KEY_FILE),
            )
            .expect("symlink key");
            let sym_key_store =
                EncryptedFileSecretStore::new(sym_key_dir.path()).expect("sym key store");
            assert!(sym_key_store.load("x").await.is_err());
            assert!(sym_key_store.store("y", "sk-456").await.is_err());
        }
    }
}
