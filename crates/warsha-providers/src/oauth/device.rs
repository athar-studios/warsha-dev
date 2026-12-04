use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Deserialize)]
pub struct DeviceAuthInfo {
    pub user_code: String,
    pub verification_uri: String,
}

/// The device code is private daemon state, never a browser-visible credential.
#[derive(Deserialize)]
pub struct DeviceCode {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    #[serde(default = "default_interval")]
    pub interval: u64,
}

fn default_interval() -> u64 {
    5
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum DevicePoll {
    Pending,
    SlowDown,
    Authorized { access_token: String },
}

/// Return immediately so the UI can show the code and open the browser.
pub async fn begin_device_flow(
    client: &reqwest::Client,
    device_auth_endpoint: &str,
    client_id: &str,
) -> anyhow::Result<DeviceCode> {
    let response = client
        .post(device_auth_endpoint)
        .header("Accept", "application/json")
        .form(&[("client_id", client_id), ("scope", "repo read:user")])
        .send()
        .await?
        .error_for_status()?
        .json::<DeviceCode>()
        .await?;
    anyhow::ensure!(
        response.expires_in > 0,
        "Device authorization already expired"
    );
    Ok(response)
}

pub async fn poll_device_flow(
    client: &reqwest::Client,
    token_endpoint: &str,
    client_id: &str,
    device_code: &str,
) -> anyhow::Result<DevicePoll> {
    let response = client
        .post(token_endpoint)
        .header("Accept", "application/json")
        .form(&[
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ("device_code", device_code),
            ("client_id", client_id),
        ])
        .send()
        .await?
        .error_for_status()?
        .json::<serde_json::Value>()
        .await?;
    decode_poll(&response)
}

fn decode_poll(response: &serde_json::Value) -> anyhow::Result<DevicePoll> {
    if let Some(token) = response["access_token"]
        .as_str()
        .filter(|token| !token.is_empty())
    {
        return Ok(DevicePoll::Authorized {
            access_token: token.to_owned(),
        });
    }
    match response["error"].as_str() {
        Some("authorization_pending") => Ok(DevicePoll::Pending),
        Some("slow_down") => Ok(DevicePoll::SlowDown),
        Some("expired_token") => anyhow::bail!("Device authorization expired; start login again"),
        Some("access_denied") => anyhow::bail!("Device authorization denied"),
        // Never include the response body: gateways can echo credentials.
        _ => anyhow::bail!("Device authorization failed"),
    }
}

/// Compatibility wrapper for callers that do not need interactive progress.
pub async fn start_device_flow(
    client: &reqwest::Client,
    token_endpoint: &str,
    device_auth_endpoint: &str,
    client_id: &str,
) -> anyhow::Result<(DeviceAuthInfo, String)> {
    let response = begin_device_flow(client, device_auth_endpoint, client_id).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(response.expires_in);
    let mut interval = response.interval.max(1);
    loop {
        tokio::time::sleep_until(
            (tokio::time::Instant::now() + Duration::from_secs(interval)).min(deadline),
        )
        .await;
        anyhow::ensure!(
            tokio::time::Instant::now() < deadline,
            "Device authorization expired; start login again"
        );
        let poll = tokio::time::timeout_at(
            deadline,
            poll_device_flow(client, token_endpoint, client_id, &response.device_code),
        )
        .await??;
        match poll {
            DevicePoll::Pending => {}
            DevicePoll::SlowDown => interval = interval.saturating_add(5),
            DevicePoll::Authorized { access_token } => {
                return Ok((
                    DeviceAuthInfo {
                        user_code: response.user_code,
                        verification_uri: response.verification_uri,
                    },
                    access_token,
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use serde_json::json;

    #[test]
    fn github_http_success_is_not_authorization_success() {
        assert!(matches!(
            decode_poll(&json!({"error":"authorization_pending"})).unwrap(),
            DevicePoll::Pending
        ));
        assert!(matches!(
            decode_poll(&json!({"error":"slow_down"})).unwrap(),
            DevicePoll::SlowDown
        ));
        assert!(matches!(
            decode_poll(&json!({"access_token":"mock-token"})).unwrap(),
            DevicePoll::Authorized { .. }
        ));
        for error in ["expired_token", "access_denied", "unknown"] {
            assert!(decode_poll(&json!({"error":error,"secret":"never-echo"})).is_err());
        }
        assert!(decode_poll(&json!({"access_token":""})).is_err());
    }
}
