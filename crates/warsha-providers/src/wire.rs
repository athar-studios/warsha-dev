//! Wire-shape helpers shared by the chat adapters.
//!
//! The pipeline stages send their whole prompt as a single `System` message (there is
//! no separate user turn). OpenAI proper accepts that, but Anthropic's Messages API —
//! and every OpenAI-compatible gateway that translates to it (9Router `cc/...` models)
//! — keeps system text out of `messages` and answers `400 messages: at least one
//! message is required` when nothing else is left. These helpers guarantee a request
//! never leaves the process with zero non-system messages, without touching a chat
//! that already carries a user/assistant turn.

use crate::{ChatMessage, MessageRole};
use serde_json::{json, Value};

const SYSTEM_SEPARATOR: &str = "\n\n";

/// All `System` messages joined in order, or `None` when there is no non-empty one.
fn joined_system(messages: &[ChatMessage]) -> Option<String> {
    let parts: Vec<&str> = messages
        .iter()
        .filter(|m| m.role == MessageRole::System && !m.content.is_empty())
        .map(|m| m.content.as_str())
        .collect();
    (!parts.is_empty()).then(|| parts.join(SYSTEM_SEPARATOR))
}

fn has_non_system(messages: &[ChatMessage]) -> bool {
    messages.iter().any(|m| m.role != MessageRole::System)
}

/// The `system` string and `messages` array of an Anthropic Messages request.
///
/// Every system message is joined into `system` (none is dropped). When no
/// non-system message remains, the system text moves into a single user message
/// instead and `system` is omitted, so `messages` is never empty for a request that
/// carried any text.
pub(crate) fn anthropic_system_and_messages(
    messages: &[ChatMessage],
) -> (Option<String>, Vec<Value>) {
    let system = joined_system(messages);
    if !has_non_system(messages) {
        return match system {
            Some(text) => (
                None,
                vec![json!({ "role": MessageRole::User, "content": text })],
            ),
            None => (None, Vec::new()),
        };
    }
    let wire = messages
        .iter()
        .filter(|m| m.role != MessageRole::System)
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();
    (system, wire)
}

/// Like [`anthropic_system_and_messages`], but honours a stable cacheable prefix.
///
/// With `cache_system_messages == 0` the output is identical to the plain
/// builder. Otherwise the first `cache_system_messages` non-empty system messages
/// are joined into one text block that carries `cache_control: ephemeral` (the
/// Anthropic prompt-cache breakpoint) and the remaining system messages follow as a
/// second, uncached block. The blocks go in `system`, or, for a system-only request,
/// in the single user message's `content` array.
pub(crate) fn anthropic_system_blocks_and_messages(
    messages: &[ChatMessage],
    cache_system_messages: usize,
) -> (Option<Value>, Vec<Value>) {
    if cache_system_messages == 0 {
        let (system, wire) = anthropic_system_and_messages(messages);
        return (system.map(Value::String), wire);
    }
    let texts: Vec<&str> = messages
        .iter()
        .filter(|m| m.role == MessageRole::System && !m.content.is_empty())
        .map(|m| m.content.as_str())
        .collect();
    if texts.is_empty() {
        return (None, anthropic_system_and_messages(messages).1);
    }
    let split = cache_system_messages.min(texts.len());
    let mut blocks = vec![json!({
        "type": "text",
        "text": texts[..split].join(SYSTEM_SEPARATOR),
        "cache_control": { "type": "ephemeral" },
    })];
    if split < texts.len() {
        blocks.push(json!({
            "type": "text",
            "text": texts[split..].join(SYSTEM_SEPARATOR),
        }));
    }
    if !has_non_system(messages) {
        return (
            None,
            vec![json!({ "role": MessageRole::User, "content": blocks })],
        );
    }
    let wire = messages
        .iter()
        .filter(|m| m.role != MessageRole::System)
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect();
    (Some(Value::Array(blocks)), wire)
}

/// The `messages` array of an OpenAI-compatible request.
///
/// A conversation with any non-system turn is sent unchanged. A system-only request
/// is sent as one user message carrying the joined system text, because gateways that
/// translate to Anthropic would otherwise forward an empty `messages` list.
pub(crate) fn openai_messages(messages: &[ChatMessage]) -> Vec<Value> {
    if !has_non_system(messages) {
        if let Some(text) = joined_system(messages) {
            return vec![json!({ "role": MessageRole::User, "content": text })];
        }
    }
    messages
        .iter()
        .map(|m| json!({ "role": m.role, "content": m.content }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: MessageRole, content: &str) -> ChatMessage {
        ChatMessage {
            role,
            content: content.to_string(),
        }
    }

    #[test]
    fn anthropic_system_only_becomes_one_user_message() {
        let (system, wire) =
            anthropic_system_and_messages(&[msg(MessageRole::System, "stage prompt")]);
        assert_eq!(system, None);
        assert_eq!(
            wire,
            vec![json!({"role": "user", "content": "stage prompt"})]
        );
    }

    #[test]
    fn anthropic_multiple_system_messages_are_joined_not_dropped() {
        let (system, wire) = anthropic_system_and_messages(&[
            msg(MessageRole::System, "one"),
            msg(MessageRole::System, "two"),
            msg(MessageRole::User, "hi"),
        ]);
        assert_eq!(system.as_deref(), Some("one\n\ntwo"));
        assert_eq!(wire, vec![json!({"role": "user", "content": "hi"})]);
    }

    #[test]
    fn anthropic_multiple_system_only_messages_join_into_the_user_turn() {
        let (system, wire) = anthropic_system_and_messages(&[
            msg(MessageRole::System, "one"),
            msg(MessageRole::System, "two"),
        ]);
        assert_eq!(system, None);
        assert_eq!(wire, vec![json!({"role": "user", "content": "one\n\ntwo"})]);
    }

    #[test]
    fn openai_chat_is_unchanged_and_system_only_becomes_user() {
        let chat = [
            msg(MessageRole::System, "sys"),
            msg(MessageRole::User, "hi"),
        ];
        assert_eq!(
            openai_messages(&chat),
            vec![
                json!({"role": "system", "content": "sys"}),
                json!({"role": "user", "content": "hi"}),
            ]
        );
        assert_eq!(
            openai_messages(&[msg(MessageRole::System, "sys")]),
            vec![json!({"role": "user", "content": "sys"})]
        );
    }

    #[test]
    fn empty_request_stays_empty() {
        assert!(openai_messages(&[]).is_empty());
        assert_eq!(anthropic_system_and_messages(&[]), (None, Vec::new()));
    }
}
