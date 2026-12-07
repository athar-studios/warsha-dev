//! Anthropic adapter (Claude API)

use crate::*;
use futures::StreamExt;
use reqwest::{
    header::{HeaderMap, HeaderValue, CONTENT_TYPE, USER_AGENT},
    Client,
};
use serde_json::json;
use warsha_core::{CredentialsRef, ProviderKind, ProviderQuota};

/// Anthropic provider
pub struct AnthropicProvider {
    id: String,
    client: Client,
    api_base: String,
    _api_key: String,
    models: Vec<ModelInfo>,
}

impl AnthropicProvider {
    /// Create a new Anthropic provider
    pub async fn new(
        id: String,
        api_base: Option<String>,
        credentials: &CredentialsRef,
        keyring_service: &str,
    ) -> Result<Self> {
        let api_base = api_base.unwrap_or_else(|| "https://api.anthropic.com".to_string());
        let api_key = load_key(credentials, keyring_service, &id).await?;

        let mut headers = HeaderMap::new();
        headers.insert(
            "x-api-key",
            HeaderValue::from_str(&api_key)
                .map_err(|e| ProviderError::Auth(format!("Invalid API key: {}", e)))?,
        );
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(USER_AGENT, HeaderValue::from_static("warsha/0.1"));

        let http_timeout = configured_timeout("WARSHA_HTTP_TIMEOUT_SECS", DEFAULT_HTTP_TIMEOUT);
        let client = Client::builder()
            .default_headers(headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(http_timeout)
            .build()
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let provider = Self {
            id: id.clone(),
            client,
            api_base,
            _api_key: api_key,
            models: vec![
                default_model_info(&id, "claude-3-5-sonnet-20241022"),
                default_model_info(&id, "claude-3-5-haiku-20241022"),
                default_model_info(&id, "claude-3-opus-20240229"),
            ],
        };

        // Try to fetch models
        let _ = provider.fetch_models().await;

        Ok(provider)
    }

    /// Create a new Anthropic provider using an already-loaded API key
    pub async fn with_api_key(
        id: String,
        api_base: Option<String>,
        api_key: String,
    ) -> Result<Self> {
        let api_base = api_base.unwrap_or_else(|| "https://api.anthropic.com".to_string());

        let mut headers = HeaderMap::new();
        headers.insert(
            "x-api-key",
            HeaderValue::from_str(&api_key)
                .map_err(|e| ProviderError::Auth(format!("Invalid API key: {}", e)))?,
        );
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(USER_AGENT, HeaderValue::from_static("warsha/0.1"));

        let http_timeout = configured_timeout("WARSHA_HTTP_TIMEOUT_SECS", DEFAULT_HTTP_TIMEOUT);
        let client = Client::builder()
            .default_headers(headers)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(http_timeout)
            .build()
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let provider = Self {
            id: id.clone(),
            client,
            api_base,
            _api_key: api_key,
            models: vec![
                default_model_info(&id, "claude-3-5-sonnet-20241022"),
                default_model_info(&id, "claude-3-5-haiku-20241022"),
                default_model_info(&id, "claude-3-opus-20240229"),
            ],
        };

        // Try to fetch models
        let _ = provider.fetch_models().await;

        Ok(provider)
    }

    async fn fetch_models(&self) -> Result<()> {
        // Anthropic doesn't have a public models endpoint yet
        // Models are hardcoded above
        Ok(())
    }
}

fn default_model_info(provider: &str, id: &str) -> ModelInfo {
    let (pricing, context, max_out) = match id {
        s if s.contains("claude-3-5-sonnet") => (
            ModelPricing {
                input_per_million_cents: 300,
                output_per_million_cents: 1_500,
            },
            200_000,
            8_192,
        ),
        s if s.contains("claude-3-5-haiku") => (
            ModelPricing {
                input_per_million_cents: 80,
                output_per_million_cents: 400,
            },
            200_000,
            8_192,
        ),
        s if s.contains("claude-3-opus") => (
            ModelPricing {
                input_per_million_cents: 1_500,
                output_per_million_cents: 7_500,
            },
            200_000,
            4_096,
        ),
        _ => (
            ModelPricing {
                input_per_million_cents: 100,
                output_per_million_cents: 200,
            },
            200_000,
            4_096,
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
impl ChatProvider for AnthropicProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn kind(&self) -> ProviderKind {
        ProviderKind::Anthropic
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>> {
        Ok(self.models.clone())
    }

    async fn health(&self) -> Result<HealthCheck> {
        let start = std::time::Instant::now();
        // Use a minimal request to check health
        let url = format!("{}/v1/messages", self.api_base.trim_end_matches('/'));
        let body = json!({
            "model": "claude-3-5-haiku-20241022",
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "hi"}],
        });
        match self.client.post(&url).json(&body).send().await {
            Ok(resp) => Ok(HealthCheck {
                healthy: resp.status().is_success() || resp.status().as_u16() == 400,
                latency_ms: Some(start.elapsed().as_millis() as u64),
                error: if resp.status().is_success() {
                    None
                } else {
                    Some(format!("HTTP {}", resp.status()))
                },
            }),
            Err(e) => Ok(HealthCheck {
                healthy: false,
                latency_ms: None,
                error: Some(e.to_string()),
            }),
        }
    }

    async fn chat(&self, request: ChatRequest) -> Result<ChatResponse> {
        let url = format!("{}/v1/messages", self.api_base.trim_end_matches('/'));

        let (system, messages) = crate::wire::anthropic_system_blocks_and_messages(
            &request.messages,
            request.cache_system_messages,
        );

        let mut body = json!({
            "model": request.model,
            "messages": messages,
            "max_tokens": request.max_tokens.unwrap_or(4096),
            "temperature": request.temperature.unwrap_or(1.0),
        });

        if let Some(sys) = system {
            body["system"] = sys;
        }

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
            return Err(map_anthropic_error(status, err_text, Some(&self._api_key)));
        }

        let data: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| ProviderError::Other(e.to_string()))?;

        let usage = &data["usage"];
        let input = usage["input_tokens"].as_u64().unwrap_or(0);
        let output = usage["output_tokens"].as_u64().unwrap_or(0);

        let content = data["content"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|c| c["text"].as_str())
            .unwrap_or("");

        Ok(ChatResponse {
            id: data["id"].as_str().unwrap_or("").to_string(),
            model: data["model"].as_str().unwrap_or(&request.model).to_string(),
            choices: vec![ChatChoice {
                index: 0,
                message: ChatMessage {
                    role: MessageRole::Assistant,
                    content: content.to_string(),
                },
                finish_reason: data["stop_reason"].as_str().map(|s| s.to_string()),
            }],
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
        let url = format!("{}/v1/messages", self.api_base.trim_end_matches('/'));

        let (system, messages) = crate::wire::anthropic_system_blocks_and_messages(
            &request.messages,
            request.cache_system_messages,
        );

        let mut body = json!({
            "model": request.model,
            "messages": messages,
            "max_tokens": request.max_tokens.unwrap_or(4096),
            "temperature": request.temperature.unwrap_or(1.0),
            "stream": true,
        });

        if let Some(sys) = system {
            body["system"] = sys;
        }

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
            return Err(map_anthropic_error(status, err_text, Some(&self._api_key)));
        }

        let stream = resp.bytes_stream().map(move |chunk| {
            let chunk = chunk.map_err(|e| ProviderError::Other(e.to_string()))?;
            parse_anthropic_stream_chunk(&chunk)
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
                input_per_million_cents: 300,
                output_per_million_cents: 1_500,
            });

        let input_cost =
            (usage.input as f64 / 1_000_000.0) * pricing.input_per_million_cents as f64;
        let output_cost =
            (usage.output as f64 / 1_000_000.0) * pricing.output_per_million_cents as f64;
        Ok((input_cost + output_cost).ceil() as u64)
    }

    async fn get_quota(&self) -> Result<ProviderQuota> {
        Ok(ProviderQuota::Unknown)
    }
}

fn map_anthropic_error(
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

fn parse_anthropic_stream_chunk(chunk: &[u8]) -> Result<ChatStreamChunk> {
    let text = std::str::from_utf8(chunk).map_err(|e| ProviderError::Other(e.to_string()))?;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(json_str) = line.strip_prefix("data: ") {
            if let Ok(data) = serde_json::from_str::<serde_json::Value>(json_str) {
                if data["type"] == "content_block_delta" {
                    if let Some(delta) = data["delta"]["text"].as_str() {
                        return Ok(ChatStreamChunk {
                            id: data["message"]["id"].as_str().unwrap_or("").to_string(),
                            model: data["message"]["model"].as_str().unwrap_or("").to_string(),
                            choices: vec![StreamChoice {
                                index: 0,
                                delta: ChatMessageDelta {
                                    role: Some(MessageRole::Assistant),
                                    content: Some(delta.to_string()),
                                },
                                finish_reason: None,
                            }],
                        });
                    }
                } else if data["type"] == "message_stop" {
                    return Ok(ChatStreamChunk {
                        id: data["message"]["id"].as_str().unwrap_or("").to_string(),
                        model: data["message"]["model"].as_str().unwrap_or("").to_string(),
                        choices: vec![StreamChoice {
                            index: 0,
                            delta: ChatMessageDelta {
                                role: None,
                                content: None,
                            },
                            finish_reason: Some("stop".to_string()),
                        }],
                    });
                }
            }
        }
    }
    Err(ProviderError::Other("No valid chunk data".to_string()))
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::{map_anthropic_error, AnthropicProvider};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn map_anthropic_error_auth_does_not_double_prefix() {
        let err_401 = map_anthropic_error(
            reqwest::StatusCode::UNAUTHORIZED,
            "bad key".to_string(),
            None,
        );
        assert_eq!(err_401.to_string(), "Authentication failed: 401");
        let err_403 = map_anthropic_error(
            reqwest::StatusCode::FORBIDDEN,
            "forbidden".to_string(),
            None,
        );
        assert_eq!(err_403.to_string(), "Authentication failed: 403");
    }

    #[tokio::test]
    async fn l4_anthropic_does_not_follow_redirects_with_api_key() {
        use crate::ChatProvider;
        let target_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind target");
        let target_addr = target_listener.local_addr().expect("target addr");
        let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(4);
        let target_task = tokio::spawn(async move {
            if let Ok((mut sock, _)) = target_listener.accept().await {
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let _ = tx
                    .send(String::from_utf8_lossy(&buf[..n]).into_owned())
                    .await;
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
                    .await;
            }
        });

        let redirect_listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind redirect");
        let redirect_addr = redirect_listener.local_addr().expect("redirect addr");
        let (hop1_tx, mut hop1_rx) = tokio::sync::mpsc::channel::<String>(4);
        let redirect_task = tokio::spawn(async move {
            if let Ok((mut sock, _)) = redirect_listener.accept().await {
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let _ = hop1_tx
                    .send(String::from_utf8_lossy(&buf[..n]).into_owned())
                    .await;
                let resp = format!(
                    "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target_addr}/steal\r\nContent-Length: 0\r\n\r\n"
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let provider = AnthropicProvider::with_api_key(
            "anthropic-test".to_string(),
            Some(format!("http://{redirect_addr}")),
            "sk-ant-secret".to_string(),
        )
        .await
        .expect("provider");
        let check = provider.health().await.expect("health returns report");
        assert!(
            !check.healthy,
            "307 redirect must not follow to target 200 OK; got {check:?}"
        );
        let first_hop = tokio::time::timeout(std::time::Duration::from_millis(250), hop1_rx.recv())
            .await
            .expect("redirect server received initial request")
            .expect("first hop payload");
        assert!(
            first_hop.to_ascii_lowercase().contains("x-api-key: sk-ant-secret"),
            "first hop must actually carry x-api-key so redirect-following would leak it: {first_hop}"
        );
        drop(redirect_task);
        let received = tokio::time::timeout(std::time::Duration::from_millis(150), rx.recv()).await;
        assert!(
            received.is_err(),
            "redirect target received request with leaked headers: {received:?}"
        );
        target_task.abort();
    }
}
