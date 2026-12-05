//! Stage-prompt context discipline for long runs: deterministic compaction of
//! oversized run artifacts (item E3) and the stable-prefix/volatile-suffix split
//! that keeps prompt caches warm (item E4).
//!
//! Everything here is pure: the same artifacts always produce the same prompt, so
//! a retried, resumed, or change-request re-run sends a byte-identical stable
//! prefix to the provider.

use serde_json::{Map, Value};

use crate::agent_workflow::ContextCompactor;

/// Default token budget for the run-artifact part of one stage prompt.
pub const DEFAULT_STAGE_CONTEXT_BUDGET_TOKENS: usize = 48_000;

/// Artifacts that carry the owner's intent and the approved plan. They are the last
/// to be shortened: bulky generated output (code, research, reviews) goes first.
const PROTECTED: &[&str] = &[
    "idea",
    "brief",
    "prd_spec",
    "plan_tasks",
    "plan",
    "change_request_notes",
    "gate_states",
];

/// Smallest an artifact is ever cut to, so a compacted artifact stays readable.
const MIN_KEPT_CHARS: usize = 2_000;

/// One artifact that compaction shortened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompactedArtifact {
    pub name: String,
    pub chars_before: usize,
    pub chars_after: usize,
}

/// Outcome of one compaction pass.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CompactionReport {
    pub tokens_before: usize,
    pub tokens_after: usize,
    pub artifacts: Vec<CompactedArtifact>,
}

impl CompactionReport {
    #[must_use]
    pub fn changed(&self) -> bool {
        !self.artifacts.is_empty()
    }
}

fn content_of(value: &Value) -> Option<&str> {
    value.get("content").and_then(Value::as_str)
}

fn total_tokens(context: &Map<String, Value>) -> usize {
    context
        .iter()
        .filter_map(|(name, value)| (name != "gate_states").then(|| content_of(value)).flatten())
        .map(ContextCompactor::estimate_tokens)
        .sum()
}

/// Keep the head and tail of `text` within `keep_chars`, marking the cut. Cuts on
/// char boundaries; deterministic.
fn middle_cut(text: &str, keep_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= keep_chars {
        return text.to_string();
    }
    let marker = "\n\n[... omitted by Warsha context compaction; the full artifact is stored with the run ...]\n\n";
    let retained = keep_chars.saturating_sub(marker.chars().count());
    let head_len = retained * 2 / 3;
    let tail_len = retained - head_len;
    let head: String = chars[..head_len].iter().collect();
    let tail: String = chars[chars.len() - tail_len..].iter().collect();
    format!("{head}{marker}{tail}")
}

/// Shrink the biggest non-protected artifacts (then, only if still over budget, the
/// protected ones) until the artifact text fits `budget_tokens`.
///
/// Each round halves the largest remaining artifact (never below
/// [`MIN_KEPT_CHARS`]), so the result is deterministic and converges.
pub fn compact_context(context: &mut Value, budget_tokens: usize) -> CompactionReport {
    let Some(map) = context.as_object_mut() else {
        return CompactionReport::default();
    };
    let tokens_before = total_tokens(map);
    let mut report = CompactionReport {
        tokens_before,
        tokens_after: tokens_before,
        artifacts: Vec::new(),
    };
    if tokens_before <= budget_tokens {
        return report;
    }
    let originals: std::collections::BTreeMap<String, usize> = map
        .iter()
        .filter_map(|(name, value)| content_of(value).map(|c| (name.clone(), c.chars().count())))
        .collect();

    for allow_protected in [false, true] {
        loop {
            if total_tokens(map) <= budget_tokens {
                break;
            }
            // Largest shrinkable artifact; ties broken by name for determinism.
            let candidate = map
                .iter()
                .filter(|(name, _)| name.as_str() != "gate_states")
                .filter(|(name, _)| allow_protected || !PROTECTED.contains(&name.as_str()))
                .filter_map(|(name, value)| {
                    content_of(value).map(|c| (name.clone(), c.chars().count()))
                })
                .filter(|(_, len)| *len > MIN_KEPT_CHARS)
                .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)));
            let Some((name, len)) = candidate else {
                break;
            };
            let keep = (len / 2).max(MIN_KEPT_CHARS);
            if let Some(entry) = map.get_mut(&name) {
                if let Some(text) = content_of(entry).map(str::to_string) {
                    entry["content"] = Value::String(middle_cut(&text, keep));
                }
            }
        }
        if total_tokens(map) <= budget_tokens {
            break;
        }
    }

    for (name, before) in originals {
        if let Some(after) = map
            .get(&name)
            .and_then(content_of)
            .map(|c| c.chars().count())
        {
            if after != before {
                report.artifacts.push(CompactedArtifact {
                    name,
                    chars_before: before,
                    chars_after: after,
                });
            }
        }
    }
    report.tokens_after = total_tokens(map);
    report
}

/// Split a stage prompt into `(stable_prefix, volatile_suffix)`.
///
/// `stable` is the prompt rendered without change-request feedback; `full` is the
/// prompt rendered with it. Feedback is appended after every artifact, so when
/// `full` extends `stable` the extension is the volatile suffix and the prefix can
/// be cached across re-runs. When it does not (a template that inlines
/// `{{feedback}}`), the whole prompt is the prefix and there is no suffix.
#[must_use]
pub fn split_prompt(stable: &str, full: &str) -> (String, Option<String>) {
    match full.strip_prefix(stable) {
        Some(rest) if !rest.trim().is_empty() => (stable.to_string(), Some(rest.to_string())),
        Some(_) => (stable.to_string(), None),
        None => (full.to_string(), None),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use serde_json::json;

    fn artifact(text: &str) -> Value {
        json!({ "content": text, "stage": "x", "role": "coder" })
    }

    #[test]
    fn under_budget_context_is_left_untouched() {
        let mut ctx = json!({ "idea": artifact("small"), "code": artifact("fn main() {}") });
        let before = ctx.clone();
        let report = compact_context(&mut ctx, 10_000);
        assert!(!report.changed());
        assert_eq!(ctx, before);
    }

    #[test]
    fn oversized_generated_artifacts_shrink_first_and_the_idea_survives() {
        let big = "x".repeat(200_000);
        let mut ctx = json!({
            "idea": artifact("Build a pomodoro page"),
            "research": artifact(&big),
            "code": artifact(&"y".repeat(100_000)),
        });
        let report = compact_context(&mut ctx, 20_000);
        assert!(report.changed());
        assert!(report.tokens_after <= 20_000, "{report:?}");
        assert_eq!(content_of(&ctx["idea"]), Some("Build a pomodoro page"));
        assert!(content_of(&ctx["research"])
            .unwrap()
            .contains("omitted by Warsha context compaction"));
        assert!(report.artifacts.iter().all(|a| a.name != "idea"));
    }

    #[test]
    fn compaction_is_deterministic() {
        let make = || {
            json!({
                "idea": artifact("idea"),
                "a": artifact(&"a".repeat(150_000)),
                "b": artifact(&"b".repeat(150_000)),
            })
        };
        let (mut one, mut two) = (make(), make());
        let r1 = compact_context(&mut one, 15_000);
        let r2 = compact_context(&mut two, 15_000);
        assert_eq!(one, two);
        assert_eq!(r1, r2);
    }

    #[test]
    fn protected_artifacts_are_only_cut_when_nothing_else_remains() {
        let mut ctx = json!({
            "prd_spec": artifact(&"p".repeat(120_000)),
            "code": artifact(&"c".repeat(10_000)),
        });
        let report = compact_context(&mut ctx, 12_000);
        assert!(report.tokens_after <= 12_000, "{report:?}");
        let names: Vec<_> = report.artifacts.iter().map(|a| a.name.as_str()).collect();
        assert!(
            names.contains(&"code"),
            "generated output is cut first: {names:?}"
        );
        assert!(
            names.contains(&"prd_spec"),
            "prd cut only because code alone was not enough"
        );
    }

    #[test]
    fn tiny_budget_terminates_at_the_artifact_floor() {
        let mut ctx = json!({ "code": artifact(&"x".repeat(10_000)) });
        let report = compact_context(&mut ctx, 1);
        assert!(report.changed());
        assert_eq!(
            content_of(&ctx["code"]).unwrap().chars().count(),
            MIN_KEPT_CHARS
        );
        // The budget is best-effort: never silently discard the entire artifact.
        assert!(report.tokens_after > 1);
    }

    #[test]
    fn multibyte_text_is_cut_on_char_boundaries() {
        let arabic = "مؤقت بومودورو ".repeat(10_000);
        let mut ctx = json!({ "research": artifact(&arabic) });
        let report = compact_context(&mut ctx, 5_000);
        assert!(report.changed());
        assert!(content_of(&ctx["research"]).unwrap().contains("مؤقت"));
    }

    #[test]
    fn split_prompt_isolates_the_feedback_suffix() {
        let (prefix, suffix) = split_prompt("STABLE", "STABLE\n\n## Feedback\n\nfix it");
        assert_eq!(prefix, "STABLE");
        assert_eq!(suffix.as_deref(), Some("\n\n## Feedback\n\nfix it"));
        let (p2, s2) = split_prompt("STABLE", "STABLE");
        assert_eq!((p2.as_str(), s2), ("STABLE", None));
        let (p3, s3) = split_prompt("STABLE", "OTHER with fix it inline");
        assert_eq!((p3.as_str(), s3), ("OTHER with fix it inline", None));
    }
}
