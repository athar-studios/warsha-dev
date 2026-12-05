#![allow(
    clippy::expect_used,
    clippy::panic,
    clippy::unwrap_used,
    unused_crate_dependencies
)]

//! D-RN-E2E-CC-1: the JSON body the Anthropic and OpenAI-compatible adapters put on the
//! wire. A loopback mock plays the Messages API / a 9Router `cc/...` gateway: it records
//! every body and answers `400 messages: at least one message is required` when no
//! non-system message arrives, `200` otherwise. No real network, no real model API.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use warsha_core::ProviderKind;
use warsha_providers::{
    AnthropicProvider, ChatMessage, ChatProvider, ChatRequest, MessageRole, OpenAIProvider,
    ProviderError,
};

type Bodies = Arc<Mutex<Vec<Value>>>;

const EMPTY_MESSAGES: &str = "messages: at least one message is required";

async fn read_request(socket: &mut tokio::net::TcpStream) -> (String, Vec<u8>) {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
        let n = socket.read(&mut chunk).await.expect("read head");
        assert!(n > 0, "connection closed before the request head ended");
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).into_owned();
    let length: usize = head
        .lines()
        .find_map(|l| {
            l.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|v| v.trim().parse().unwrap_or(0))
        })
        .unwrap_or(0);
    while buf.len() < head_end + length {
        let n = socket.read(&mut chunk).await.expect("read body");
        assert!(n > 0, "connection closed before the body ended");
        buf.extend_from_slice(&chunk[..n]);
    }
    (head, buf[head_end..head_end + length].to_vec())
}

/// Loopback server: returns its base URL and the recorded bodies.
async fn start_mock() -> (String, Bodies) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let bodies: Bodies = Arc::new(Mutex::new(Vec::new()));
    let recorded = bodies.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            let recorded = recorded.clone();
            tokio::spawn(async move {
                let (head, body) = read_request(&mut socket).await;
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let is_chat = path.ends_with("/v1/messages") || path.ends_with("/chat/completions");
                let (status, reply) = if !is_chat {
                    ("404 Not Found", json!({"error": "not found"}))
                } else {
                    let value: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                    recorded.lock().expect("lock").push(value.clone());
                    let non_system = value["messages"]
                        .as_array()
                        .map(|m| m.iter().filter(|x| x["role"] != "system").count())
                        .unwrap_or(0);
                    if non_system == 0 {
                        (
                            "400 Bad Request",
                            json!({"type": "error", "error": {"type": "invalid_request_error", "message": EMPTY_MESSAGES}}),
                        )
                    } else if path.ends_with("/v1/messages") {
                        (
                            "200 OK",
                            json!({"id": "msg_1", "model": "cc/claude-sonnet-5-5", "content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn", "usage": {"input_tokens": 3, "output_tokens": 1}}),
                        )
                    } else {
                        (
                            "200 OK",
                            json!({"id": "c_1", "model": "cc/claude-sonnet-5-5", "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 3, "completion_tokens": 1}}),
                        )
                    }
                };
                let text = reply.to_string();
                let out = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                    text.len()
                );
                let _ = socket.write_all(out.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (format!("http://{addr}"), bodies)
}

fn msg(role: MessageRole, content: &str) -> ChatMessage {
    ChatMessage {
        role,
        content: content.to_string(),
    }
}

fn request(messages: Vec<ChatMessage>) -> ChatRequest {
    ChatRequest {
        model: "cc/claude-sonnet-5-5".to_string(),
        messages,
        temperature: Some(0.7),
        max_tokens: Some(100),
        stream: false,
        cache_system_messages: 0,
    }
}

async fn anthropic(base: &str) -> AnthropicProvider {
    AnthropicProvider::with_api_key("cc".into(), Some(base.to_string()), "k".into())
        .await
        .expect("anthropic provider")
}

async fn openai(base: &str) -> OpenAIProvider {
    OpenAIProvider::with_api_key(
        "cc".into(),
        ProviderKind::CustomOpenAICompatible,
        Some(base.to_string()),
        "k".into(),
    )
    .await
    .expect("openai provider")
}

fn last(bodies: &Bodies) -> Value {
    bodies
        .lock()
        .expect("lock")
        .last()
        .cloned()
        .expect("a body was sent")
}

#[tokio::test]
async fn anthropic_system_only_request_sends_one_user_message() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    let resp = p
        .chat(request(vec![msg(MessageRole::System, "stage prompt")]))
        .await
        .expect("a system-only stage request now succeeds");
    assert_eq!(resp.choices[0].message.content, "ok");
    let body = last(&bodies);
    assert_eq!(
        body["messages"],
        json!([{"role": "user", "content": "stage prompt"}])
    );
    assert!(
        body.get("system").is_none(),
        "system text moved into the user turn: {body}"
    );
}

#[tokio::test]
async fn anthropic_multiple_system_messages_are_all_kept() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    p.chat(request(vec![
        msg(MessageRole::System, "rules"),
        msg(MessageRole::System, "summary"),
        msg(MessageRole::User, "hello"),
    ]))
    .await
    .expect("chat succeeds");
    let body = last(&bodies);
    assert_eq!(body["system"], "rules\n\nsummary");
    assert_eq!(
        body["messages"],
        json!([{"role": "user", "content": "hello"}])
    );
}

#[tokio::test]
async fn anthropic_marks_the_stable_system_prefix_with_cache_control() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    let mut req = request(vec![
        msg(MessageRole::System, "stable project context"),
        msg(MessageRole::System, "volatile feedback"),
        msg(MessageRole::User, "hello"),
    ]);
    req.cache_system_messages = 1;
    p.chat(req).await.expect("chat succeeds");
    let body = last(&bodies);
    assert_eq!(
        body["system"],
        json!([
            {"type": "text", "text": "stable project context", "cache_control": {"type": "ephemeral"}},
            {"type": "text", "text": "volatile feedback"},
        ])
    );
    assert_eq!(
        body["messages"],
        json!([{"role": "user", "content": "hello"}])
    );
}

#[tokio::test]
async fn anthropic_system_only_request_keeps_cache_control_inside_the_user_message() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    let mut req = request(vec![msg(MessageRole::System, "stable only")]);
    req.cache_system_messages = 1;
    p.chat(req).await.expect("chat succeeds");
    let body = last(&bodies);
    assert!(body.get("system").is_none());
    assert_eq!(
        body["messages"],
        json!([{"role": "user", "content": [
            {"type": "text", "text": "stable only", "cache_control": {"type": "ephemeral"}}
        ]}])
    );
}

#[tokio::test]
async fn anthropic_without_a_cache_prefix_still_sends_a_plain_system_string() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    p.chat(request(vec![
        msg(MessageRole::System, "rules"),
        msg(MessageRole::User, "hello"),
    ]))
    .await
    .expect("chat succeeds");
    assert_eq!(last(&bodies)["system"], "rules");
}

#[tokio::test]
async fn anthropic_normal_chat_keeps_system_and_turn_order() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    p.chat(request(vec![
        msg(MessageRole::System, "be brief"),
        msg(MessageRole::User, "q1"),
        msg(MessageRole::Assistant, "a1"),
        msg(MessageRole::User, "q2"),
    ]))
    .await
    .expect("chat succeeds");
    let body = last(&bodies);
    assert_eq!(body["system"], "be brief");
    assert_eq!(
        body["messages"],
        json!([
            {"role": "user", "content": "q1"},
            {"role": "assistant", "content": "a1"},
            {"role": "user", "content": "q2"},
        ])
    );
}

#[tokio::test]
async fn anthropic_stream_system_only_request_is_accepted_too() {
    let (base, bodies) = start_mock().await;
    let p = anthropic(&base).await;
    let mut req = request(vec![msg(MessageRole::System, "stage prompt")]);
    req.stream = true;
    let _stream = p.chat_stream(req).await.expect("stream request accepted");
    let body = last(&bodies);
    assert_eq!(
        body["messages"],
        json!([{"role": "user", "content": "stage prompt"}])
    );
    assert_eq!(body["stream"], true);
}

#[tokio::test]
async fn openai_compatible_system_only_request_sends_a_user_message() {
    let (base, bodies) = start_mock().await;
    let p = openai(&base).await;
    p.chat(request(vec![msg(MessageRole::System, "stage prompt")]))
        .await
        .expect("a system-only stage request now succeeds");
    assert_eq!(
        last(&bodies)["messages"],
        json!([{"role": "user", "content": "stage prompt"}])
    );
}

#[tokio::test]
async fn openai_compatible_normal_chat_is_unchanged() {
    let (base, bodies) = start_mock().await;
    let p = openai(&base).await;
    p.chat(request(vec![
        msg(MessageRole::System, "be brief"),
        msg(MessageRole::System, "second"),
        msg(MessageRole::User, "hello"),
    ]))
    .await
    .expect("chat succeeds");
    assert_eq!(
        last(&bodies)["messages"],
        json!([
            {"role": "system", "content": "be brief"},
            {"role": "system", "content": "second"},
            {"role": "user", "content": "hello"},
        ])
    );
}

#[tokio::test]
async fn a_truly_empty_request_still_reports_the_providers_400() {
    // The guard never invents content: with no text at all the gateway's refusal
    // surfaces as an HTTP 400 rather than being papered over.
    let (base, _bodies) = start_mock().await;
    let err = anthropic(&base)
        .await
        .chat(request(Vec::new()))
        .await
        .expect_err("nothing to send");
    match err {
        ProviderError::Http(400, text) => assert!(text.contains(EMPTY_MESSAGES), "{text}"),
        other => panic!("expected HTTP 400, got {other:?}"),
    }
}
