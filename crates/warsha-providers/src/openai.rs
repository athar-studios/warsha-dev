//! OpenAI-compatible adapter (OpenAI, Azure, DeepSeek, OpenRouter, etc.)

use crate::*;
use futures::StreamExt;
use reqwest::{
    header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE},
    Client,
};
use serde_json::json;
#[cfg(test)]
use std::time::Duration;
use warsha_core::{CredentialsRef, ProviderKind, ProviderQuota};

/// OpenAI-compatible provider
pub struct OpenAIProvider {
    kind: ProviderKind,
    id: String,
    client: Client,
    api_base: String,
    _api_key: String,
    models: Vec<ModelInfo>,
}

impl OpenAIProvider {
    /// Create a new OpenAI-compatible provider
    pub async fn new(
        id: String,
        kind: ProviderKind,
        api_base: Option<String>,
        credentials: &CredentialsRef,
        keyring_service: &str,
    ) -> Result<Self> {
        let api_base = api_base.unwrap_or_else(|| "https://api.openai.com/v1".to_string());
        let api_key = load_key(credentials, keyring_service, &id).await?;

        let mut headers = HeaderMap::new();
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {}", api_key))
                .map_err(|e| ProviderError::Auth(format!("Invalid API key: {}", e)))?,
        );
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        let http_timeout = configured_timeout("WARSHA_HTTP_TIMEOUT_SECS", DEFAULT_HTTP_TIMEOUT);
        let client = Client::builder()
            .default_headers(headers)
            .timeout(http_timeout)
            .build()
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let provider = Self {
            id: id.clone(),
            kind,
            client,
            api_base,
            _api_key: api_key,
            models: Vec::new(),
        };

        // Fetch models on creation
        let models = provider.fetch_models().await.unwrap_or_else(|_| {
            vec![
                default_model_info(&id, "gpt-4o"),
                default_model_info(&id, "gpt-4o-mini"),
                default_model_info(&id, "gpt-4-turbo"),
            ]
        });

        Ok(Self { models, ..provider })
    }

    /// Create a new OpenAI-compatible provider using an already-loaded API key
    pub async fn with_api_key(
        id: String,
        kind: ProviderKind,
        api_base: Option<String>,
        api_key: String,
    ) -> Result<Self> {
        let api_base = api_base.unwrap_or_else(|| "https://api.openai.com/v1".to_string());

        let mut headers = HeaderMap::new();
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {}", api_key))
                .map_err(|e| ProviderError::Auth(format!("Invalid API key: {}", e)))?,
        );
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        let http_timeout = configured_timeout("WARSHA_HTTP_TIMEOUT_SECS", DEFAULT_HTTP_TIMEOUT);
        let client = Client::builder()
            .default_headers(headers)
            .timeout(http_timeout)
            .build()
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let provider = Self {
            id: id.clone(),
            kind,
            client,
            api_base,
            _api_key: api_key,
            models: Vec::new(),
        };

        // Fetch models on creation
        let models = provider.fetch_models().await.unwrap_or_else(|_| {
            vec![
                default_model_info(&id, "gpt-4o"),
                default_model_info(&id, "gpt-4o-mini"),
                default_model_info(&id, "gpt-4-turbo"),
            ]
        });

        Ok(Self { models, ..provider })
    }

    /// Build an OpenAI-compatible provider directly from an [`EnvLlmConfig`] —
    /// its `base_url`, its key and its model — without touching the OS keychain
    /// and without making any network call at construction time.
    ///
    /// A config with no key cannot serve a hosted endpoint, so this refuses with
    /// [`ProviderError::Auth`] rather than building a client that would fail at
    /// the first call. The key never appears in the error text.
    pub fn from_env_config(id: String, kind: ProviderKind, config: &EnvLlmConfig) -> Result<Self> {
        let api_key = config.api_key.as_ref().ok_or_else(|| {
            ProviderError::Auth(format!(
                "no API key in the environment (WARSHA_LLM_API_KEY) for provider {id}"
            ))
        })?;

        let mut headers = HeaderMap::new();
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {api_key}"))
                .map_err(|e| ProviderError::Auth(format!("Invalid API key: {e}")))?,
        );
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        let http_timeout = configured_timeout("WARSHA_HTTP_TIMEOUT_SECS", DEFAULT_HTTP_TIMEOUT);
        let client = Client::builder()
            .default_headers(headers)
            .timeout(http_timeout)
            .build()
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        Ok(Self {
            models: vec![default_model_info(&id, &config.model)],
            id,
            kind,
            client,
            api_base: config.base_url.clone(),
            _api_key: api_key.clone(),
        })
    }

    async fn fetch_models(&self) -> Result<Vec<ModelInfo>> {
        let url = format!("{}/models", self.api_base.trim_end_matches('/'));
        let resp = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(map_openai_error(status, body, Some(&self._api_key)));
        }

        let data: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let models = data["data"]
            .as_array()
            .ok_or_else(|| ProviderError::Other("Invalid models response".to_string()))?
            .iter()
            .filter_map(|m| {
                let id = m["id"].as_str()?;
                Some(default_model_info(&self.id, id))
            })
            .collect();

        Ok(models)
    }
}

fn default_model_info(provider: &str, id: &str) -> ModelInfo {
    let (pricing, context, max_out) = match id {
        s if s.contains("gpt-4o-mini") => (
            ModelPricing {
                input_per_million_cents: 15,
                output_per_million_cents: 60,
            },
            128_000,
            16_384,
        ),
        s if s.contains("gpt-4o") => (
            ModelPricing {
                input_per_million_cents: 250,
                output_per_million_cents: 1_000,
            },
            128_000,
            16_384,
        ),
        s if s.contains("gpt-4-turbo") => (
            ModelPricing {
                input_per_million_cents: 1_000,
                output_per_million_cents: 3_000,
            },
            128_000,
            4_096,
        ),
        s if s.contains("gpt-3.5-turbo") => (
            ModelPricing {
                input_per_million_cents: 50,
                output_per_million_cents: 150,
            },
            16_384,
            4_096,
        ),
        _ => (
            ModelPricing {
                input_per_million_cents: 100,
                output_per_million_cents: 200,
            },
            4_096,
            2_048,
        ),
    };

    ModelInfo {
        id: id.to_string(),
        name: id.to_string(),
        provider: provider.to_string(),
        context_window: context,
        max_output: max_out,
        pricing,
    }
}

#[async_trait]
impl ChatProvider for OpenAIProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn kind(&self) -> ProviderKind {
        self.kind
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>> {
        match self.fetch_models().await {
            Ok(models) if !models.is_empty() => Ok(models),
            _ => Ok(self.models.clone()),
        }
    }

    async fn health(&self) -> Result<HealthCheck> {
        let start = std::time::Instant::now();
        let url = format!("{}/models", self.api_base.trim_end_matches('/'));
        match self.client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => Ok(HealthCheck {
                healthy: true,
                latency_ms: Some(start.elapsed().as_millis() as u64),
                error: None,
            }),
            Ok(resp) => Ok(HealthCheck {
                healthy: false,
                latency_ms: Some(start.elapsed().as_millis() as u64),
                error: Some(format!("HTTP {}", resp.status())),
            }),
            Err(e) => Ok(HealthCheck {
                healthy: false,
                latency_ms: None,
                error: Some(e.to_string()),
            }),
        }
    }

    async fn chat(&self, request: ChatRequest) -> Result<ChatResponse> {
        let url = format!("{}/chat/completions", self.api_base.trim_end_matches('/'));

        let body = json!({
            "model": request.model,
            "messages": crate::wire::openai_messages(&request.messages),
            "temperature": request.temperature,
            "max_tokens": request.max_tokens,
            "stream": request.stream,
        });

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(map_openai_error(status, err_text, Some(&self._api_key)));
        }

        let data: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let usage = data["usage"].clone();
        let input = usage["prompt_tokens"].as_u64().unwrap_or(0);
        let output = usage["completion_tokens"].as_u64().unwrap_or(0);

        let choices = data["choices"]
            .as_array()
            .ok_or_else(|| ProviderError::Other("No choices in response".to_string()))?
            .iter()
            .map(|c| ChatChoice {
                index: c["index"].as_u64().unwrap_or(0) as u32,
                message: ChatMessage {
                    role: c["message"]["role"]
                        .as_str()
                        .map(parse_role)
                        .unwrap_or(MessageRole::Assistant),
                    content: response_text(&c["message"]["content"]),
                },
                finish_reason: c["finish_reason"].as_str().map(|s| s.to_string()),
            })
            .collect();

        Ok(ChatResponse {
            id: data["id"].as_str().unwrap_or("").to_string(),
            model: data["model"].as_str().unwrap_or(&request.model).to_string(),
            choices,
            usage: TokenUsage {
                input,
                output,
                total: input + output,
                cost_cents: None,
            },
        })
    }

    async fn chat_stream(
        &self,
        request: ChatRequest,
    ) -> Result<Box<dyn futures::Stream<Item = Result<ChatStreamChunk>> + Send + Unpin>> {
        let url = format!("{}/chat/completions", self.api_base.trim_end_matches('/'));

        let body = json!({
            "model": request.model,
            "messages": crate::wire::openai_messages(&request.messages),
            "temperature": request.temperature,
            "max_tokens": request.max_tokens,
            "stream": true,
        });

        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let status = resp.status();
        if !status.is_success() {
            let err_text = resp.text().await.unwrap_or_default();
            return Err(map_openai_error(status, err_text, Some(&self._api_key)));
        }

        let stream = resp.bytes_stream().map(move |chunk| {
            let chunk = chunk.map_err(|e| ProviderError::Other(e.to_string()))?;
            parse_openai_stream_chunk(&chunk)
        });

        Ok(Box::new(stream.boxed()))
    }

    fn cost_of(&self, model: &str, usage: &TokenUsage) -> Result<u64> {
        let pricing = self
            .models
            .iter()
            .find(|m| m.id == model)
            .map(|m| m.pricing)
            .unwrap_or_else(|| ModelPricing {
                input_per_million_cents: 100,
                output_per_million_cents: 200,
            });

        let input_cost =
            (usage.input as f64 / 1_000_000.0) * pricing.input_per_million_cents as f64;
        let output_cost =
            (usage.output as f64 / 1_000_000.0) * pricing.output_per_million_cents as f64;
        Ok((input_cost + output_cost).ceil() as u64)
    }

    async fn get_quota(&self) -> Result<ProviderQuota> {
        if self.kind == ProviderKind::OpenRouter {
            // OpenRouter quota logic
            let url = format!("{}/key", self.api_base.trim_end_matches('/'));
            let resp = self
                .client
                .get(&url)
                .send()
                .await
                .map_err(|e| ProviderError::Other(e.to_string()))?;
            if !resp.status().is_success() {
                return Ok(ProviderQuota::Unknown);
            }
            let data: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| ProviderError::Other(e.to_string()))?;
            // Based on OpenRouter docs, GET /api/v1/key returns:
            // { "data": { "limit": ..., "limit_remaining": ..., "usage": ... } }
            if let Some(data) = data["data"].as_object() {
                let used = data.get("usage").and_then(|v| v.as_u64()).unwrap_or(0);
                let limit = data.get("limit").and_then(|v| v.as_u64()).unwrap_or(0);
                return Ok(ProviderQuota::Reported { used, limit });
            }
        }
        Ok(ProviderQuota::Unknown)
    }
}

fn map_openai_error(
    status: reqwest::StatusCode,
    body: String,
    api_key: Option<&str>,
) -> ProviderError {
    let scrubbed = if let Some(key) = api_key {
        crate::scrub_key(&body, key)
    } else {
        body
    };
    let code = status.as_u16();
    match code {
        400 | 422 => ProviderError::Http(code, scrubbed),
        401 | 403 => ProviderError::Auth(code.to_string()),
        404 => ProviderError::ModelNotFound(scrubbed),
        429 => ProviderError::RateLimited(scrubbed),
        402 => ProviderError::QuotaExhausted(scrubbed),
        500..=599 => ProviderError::Other(format!("Server error: {code}")),
        408 => ProviderError::Timeout("Request timeout".to_string()),
        _ => ProviderError::Http(code, scrubbed),
    }
}

fn parse_openai_stream_chunk(chunk: &[u8]) -> Result<ChatStreamChunk> {
    let text = std::str::from_utf8(chunk).map_err(|e| ProviderError::Other(e.to_string()))?;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line == "data: [DONE]" {
            continue;
        }
        if let Some(json_str) = line.strip_prefix("data: ") {
            if let Ok(data) = serde_json::from_str::<serde_json::Value>(json_str) {
                if let Some(choices) = data["choices"].as_array() {
                    if let Some(choice) = choices.first() {
                        return Ok(ChatStreamChunk {
                            id: data["id"].as_str().unwrap_or("").to_string(),
                            model: data["model"].as_str().unwrap_or("").to_string(),
                            choices: vec![StreamChoice {
                                index: choice["index"].as_u64().unwrap_or(0) as u32,
                                delta: ChatMessageDelta {
                                    role: choice["delta"]["role"].as_str().map(parse_role),
                                    content: choice["delta"]["content"]
                                        .as_str()
                                        .map(|s| s.to_string()),
                                },
                                finish_reason: choice["finish_reason"]
                                    .as_str()
                                    .map(|s| s.to_string()),
                            }],
                        });
                    }
                }
            }
        }
    }
    Err(ProviderError::Other("No valid chunk data".to_string()))
}

/// Parse role from string
// OpenAI-compatible gateways may return structured text parts instead of a string.
// Do not mistake those successful responses for empty model output or expose reasoning.
fn response_text(content: &serde_json::Value) -> String {
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    content
        .as_array()
        .map(|parts| {
            parts
                .iter()
                .filter(|part| matches!(part["type"].as_str(), Some("text" | "output_text")))
                .filter_map(|part| part["text"].as_str())
                .collect::<String>()
        })
        .unwrap_or_default()
}

fn parse_role(s: &str) -> MessageRole {
    match s.to_lowercase().as_str() {
        "system" => MessageRole::System,
        "user" => MessageRole::User,
        "assistant" => MessageRole::Assistant,
        "tool" => MessageRole::Tool,
        _ => MessageRole::Assistant,
    }
}
pub async fn load_key(
    credentials: &CredentialsRef,
    service: &str,
    account: &str,
) -> Result<String> {
    load_key_with_fallback(
        credentials,
        service,
        account,
        crate::secrets::fallback_store().as_deref(),
    )
    .await
}

/// Run a synchronous keyring operation on a detached OS thread with timeout rendezvous.
///
/// Spawning on a detached `std::thread` instead of `tokio::task::spawn_blocking`
/// prevents hanging Tokio's runtime drop on shutdown (R5-M1) when the OS keyring
/// is locked and blocks indefinitely on D-Bus.
async fn run_detached_keyring<T, F>(f: F, timeout: Duration, op_name: &str) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> std::result::Result<T, keyring::Error> + Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    let thread_spawn = std::thread::Builder::new()
        .name(format!("warsha-keyring-{op_name}"))
        .spawn(move || {
            let res = f();
            let _ = tx.send(res);
        });

    if let Err(e) = thread_spawn {
        return Err(ProviderError::Auth(format!(
            "failed to spawn thread for keychain {op_name}: {e}"
        )));
    }

    match tokio::time::timeout(timeout, rx).await {
        Ok(recv_res) => match recv_res {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(keyring_err)) => Err(ProviderError::Auth(keyring_err.to_string())),
            Err(_) => Err(ProviderError::Auth(format!(
                "keychain {op_name} thread exited without sending result"
            ))),
        },
        Err(_) => Err(ProviderError::Auth(format!(
            "keychain timed out after {}s",
            timeout.as_secs()
        ))),
    }
}

pub async fn load_key_with_fallback(
    credentials: &CredentialsRef,
    _service: &str,
    account: &str,
    fallback: Option<&dyn SecretStore>,
) -> Result<String> {
    match credentials {
        CredentialsRef::Keychain {
            service: svc,
            account: acc,
        } => {
            let svc = svc.clone();
            let acc_for_keyring = acc.clone();
            let res = run_detached_keyring(
                move || {
                    let entry = keyring::Entry::new(&svc, &acc_for_keyring);
                    entry.get_password()
                },
                crate::secrets::KEYCHAIN_TIMEOUT,
                "get",
            )
            .await;

            match res {
                Ok(k) => Ok(k),
                Err(primary_err) => {
                    let fallback_account = if !acc.is_empty() { acc } else { account };
                    if let Some(fb) = fallback {
                        fb.load(fallback_account).await
                    } else {
                        Err(primary_err)
                    }
                }
            }
        }
        CredentialsRef::EnvVar { var } => {
            std::env::var(var).map_err(|_| ProviderError::Auth(format!("Env var {} not set", var)))
        }
        CredentialsRef::None => Err(ProviderError::Auth("No credentials configured".to_string())),
    }
}

/// Store API key to keychain, falling back to registered fallback store if keychain fails or times out
pub async fn store_key(
    credentials: &CredentialsRef,
    service: &str,
    account: &str,
    key: &str,
) -> Result<()> {
    store_key_with_fallback(
        credentials,
        service,
        account,
        key,
        crate::secrets::fallback_store().as_deref(),
    )
    .await
}

pub async fn store_key_with_fallback(
    credentials: &CredentialsRef,
    _service: &str,
    account: &str,
    key: &str,
    fallback: Option<&dyn SecretStore>,
) -> Result<()> {
    match credentials {
        CredentialsRef::Keychain {
            service: svc,
            account: acc,
        } => {
            let svc = svc.clone();
            let acc_for_keyring = acc.clone();
            let secret = key.to_string();
            let res = run_detached_keyring(
                move || {
                    let entry = keyring::Entry::new(&svc, &acc_for_keyring);
                    entry.set_password(&secret)
                },
                crate::secrets::KEYCHAIN_TIMEOUT,
                "set",
            )
            .await;

            match res {
                Ok(()) => Ok(()),
                Err(primary_err) => {
                    let fallback_account = if !acc.is_empty() { acc } else { account };
                    if let Some(fb) = fallback {
                        fb.store(fallback_account, key).await
                    } else {
                        Err(primary_err)
                    }
                }
            }
        }
        CredentialsRef::EnvVar { .. } => {
            Err(ProviderError::Auth("Cannot store to env var".to_string()))
        }
        CredentialsRef::None => Err(ProviderError::Auth("No credentials configured".to_string())),
    }
}

/// Delete API key from keychain and registered fallback store
pub async fn delete_key(credentials: &CredentialsRef) -> Result<()> {
    delete_key_with_fallback(credentials, crate::secrets::fallback_store().as_deref()).await
}

pub async fn delete_key_with_fallback(
    credentials: &CredentialsRef,
    fallback: Option<&dyn SecretStore>,
) -> Result<()> {
    match credentials {
        CredentialsRef::Keychain {
            service: svc,
            account: acc,
        } => {
            let svc = svc.clone();
            let acc_str = acc.clone();
            let primary_res = run_detached_keyring(
                move || {
                    let entry = keyring::Entry::new(&svc, &acc_str);
                    match entry.delete_password() {
                        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                        Err(e) => Err(e),
                    }
                },
                crate::secrets::KEYCHAIN_TIMEOUT,
                "delete",
            )
            .await;
            if let Some(fb) = fallback {
                fb.delete(acc).await?;
            }
            primary_res
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::panic, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn compatible_response_parts_preserve_text_not_reasoning() {
        assert_eq!(response_text(&json!("code")), "code");
        assert_eq!(
            response_text(&json!([
                {"type":"thinking","text":"private reasoning"},
                {"type":"text","text":"```html\n"},
                {"type":"output_text","text":"<html></html>\n```"}
            ])),
            "```html\n<html></html>\n```"
        );
        assert_eq!(response_text(&serde_json::Value::Null), "");
    }

    fn config_with_key() -> EnvLlmConfig {
        EnvLlmConfig {
            base_url: "https://router.test/v1".to_string(),
            api_key: Some("sk-test-not-a-real-key".to_string()),
            model: "vendor/test-model".to_string(),
        }
    }

    #[tokio::test]
    async fn from_env_config_builds_without_keychain_or_network() {
        // Construction reads nothing but the config it is given: no keychain and
        // no model fetch. `list_models` answering from the stored catalog proves
        // the built client carries the config's model.
        let provider = OpenAIProvider::from_env_config(
            "env-openai".to_string(),
            ProviderKind::OpenAI,
            &config_with_key(),
        )
        .expect("a config with a key builds");
        assert_eq!(provider.id(), "env-openai");
        let models = provider
            .list_models()
            .await
            .expect("the catalog is read locally");
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "vendor/test-model");
    }

    #[test]
    fn from_env_config_without_a_key_is_an_auth_error_that_leaks_nothing() {
        let config = EnvLlmConfig {
            base_url: "https://router.test/v1".to_string(),
            api_key: None,
            model: "vendor/test-model".to_string(),
        };
        // `OpenAIProvider` carries live request headers, so it deliberately has no
        // `Debug`; the result is matched by hand instead of `expect_err`.
        let result = OpenAIProvider::from_env_config(
            "env-openai".to_string(),
            ProviderKind::OpenAI,
            &config,
        );
        match result {
            Ok(_) => panic!("a config without a key must not build a provider"),
            Err(error) => match error {
                ProviderError::Auth(message) => {
                    assert!(
                        !message.contains("sk-"),
                        "the error text names a key: {message}"
                    );
                }
                other => panic!("expected an auth error, got {other:?}"),
            },
        }
    }

    #[test]
    fn from_env_config_uses_the_env_defaults_when_the_lookup_is_empty() {
        // When no environment is set, `from_lookup` returns empty strings, but
        // `OpenAIProvider` construction fails if no key is provided.
        match OpenAIProvider::from_env_config(
            "env-openai".to_string(),
            ProviderKind::OpenAI,
            &EnvLlmConfig::from_lookup(|_| None).unwrap(),
        ) {
            Ok(_) => panic!("the default config has no key"),
            Err(ProviderError::Auth(_)) => {}
            Err(other) => panic!("expected an auth error, got {other:?}"),
        }

        let config = EnvLlmConfig {
            api_key: Some("sk-again-not-real".to_string()),
            base_url: "https://router.test/v1".to_string(),
            model: "some/model".to_string(),
        };
        let provider = OpenAIProvider::from_env_config(
            "env-openai".to_string(),
            ProviderKind::OpenAI,
            &config,
        )
        .expect("a key completes the config");
        assert_eq!(provider.api_base, "https://router.test/v1");
        assert_eq!(provider.models[0].id, "some/model");
    }

    /// Regression test for R5-M1: detached keyring calls must time out cleanly
    /// without hanging Tokio runtime drop (as `spawn_blocking` did when parked on D-Bus).
    #[tokio::test]
    async fn detached_keyring_timeout_does_not_hang_runtime_drop() {
        let start = std::time::Instant::now();
        let res = run_detached_keyring(
            || {
                std::thread::sleep(Duration::from_secs(60));
                Ok("password".to_string())
            },
            Duration::from_millis(50),
            "test_hang",
        )
        .await;
        assert!(res.is_err(), "hanging keyring call must time out");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn map_openai_error_auth_does_not_double_prefix() {
        let err_401 = map_openai_error(
            reqwest::StatusCode::UNAUTHORIZED,
            "bad key".to_string(),
            None,
        );
        assert_eq!(err_401.to_string(), "Authentication failed: 401");
        let err_403 = map_openai_error(
            reqwest::StatusCode::FORBIDDEN,
            "forbidden".to_string(),
            None,
        );
        assert_eq!(err_403.to_string(), "Authentication failed: 403");
    }
}
