//! Context compilation and compaction policy.
//!
//! This module owns "what fits and what gets summarized": provider-neutral token
//! estimation, the effective context budget, the protected-prefix boundary, the
//! candidate boundary and the summarizer input. The Runtime still owns *when* a
//! compaction runs, its persistence and its events, and it remains the authority
//! over the transcript.

use serde_json::Value;

/// Reserved cost of an opaque multimodal payload (a data URL).
pub const OPAQUE_MEDIA_TOKENS: usize = 2_048;
/// Longest transcript handed to the summarizer, in characters.
pub const COMPACTION_INPUT_MAX_CHARS: usize = 80_000;
/// How many recent messages a compaction keeps outside the collapsed prefix.
pub const RECENT_COMPACTION_MESSAGES: usize = 4;

/// Text size in quarter-tokens. Latin text runs about four characters to a token, so an ASCII
/// character counts one; a character outside ASCII (Chinese, Japanese, Korean, most symbols) is
/// about a token of its own, so it counts four. Counting UTF-8 bytes instead would give a Chinese
/// character three, and a Chinese conversation would look a third smaller than it is.
pub fn text_weight(text: &str) -> usize {
    text.chars().map(|c| if c.is_ascii() { 1 } else { 4 }).sum()
}

/// Provider-neutral estimate of messages and tool schemas, including JSON framing.
/// Multimodal data URLs are opaque and reserved at a fixed conservative cost.
pub fn estimate_value_tokens(value: &Value) -> usize {
    match value {
        Value::String(text)
            if text.starts_with("data:image/") || text.starts_with("data:application/pdf") =>
        {
            OPAQUE_MEDIA_TOKENS
        }
        Value::String(text) => text_weight(text).div_ceil(4) + 1,
        Value::Array(items) => 2 + items.iter().map(estimate_value_tokens).sum::<usize>(),
        Value::Object(entries) => {
            2 + entries
                .iter()
                .map(|(key, item)| text_weight(key).div_ceil(4) + 2 + estimate_value_tokens(item))
                .sum::<usize>()
        }
        _ => value.to_string().len().div_ceil(4) + 1,
    }
}

/// Estimate one outbound request: every message (plus its framing), the tool definitions and
/// the model settings.
pub fn estimate_request_tokens(
    messages: &[Value],
    tools: Option<&Value>,
    settings: Option<&Value>,
) -> usize {
    messages
        .iter()
        .map(|message| estimate_value_tokens(message).saturating_add(8))
        .sum::<usize>()
        .saturating_add(tools.map_or(0, estimate_value_tokens))
        .saturating_add(settings.map_or(0, estimate_value_tokens))
}

/// The configured context limits, resolved once per turn.
#[derive(Debug, Clone, Copy)]
pub struct ContextBudget {
    /// A request-level budget from the session or product settings.
    pub custom_tokens: Option<u64>,
    /// The model's context window.
    pub window_tokens: Option<u64>,
    /// Hard ceiling for the compaction trigger.
    pub compaction_cap_tokens: u64,
    /// Fraction of the window at which compaction starts.
    pub compaction_threshold_pct: f64,
}

impl ContextBudget {
    /// The smaller of the custom budget and the model window, ignoring zero values.
    pub fn effective_tokens(&self) -> Option<u64> {
        match (
            self.custom_tokens.filter(|n| *n > 0),
            self.window_tokens.filter(|n| *n > 0),
        ) {
            (Some(custom), Some(window)) => Some(custom.min(window)),
            (Some(custom), None) => Some(custom),
            (None, Some(window)) => Some(window),
            (None, None) => None,
        }
    }

    /// When the Runtime should compact: the configured threshold, capped by the hard
    /// ceiling and by three fifths of the effective budget.
    pub fn compaction_trigger_tokens(&self) -> u64 {
        let cap = self.compaction_cap_tokens.max(1);
        let threshold = self
            .window_tokens
            .filter(|n| *n > 0)
            .map(|window| ((window as f64 * self.compaction_threshold_pct) as u64).min(cap))
            .unwrap_or(cap);
        self.effective_tokens()
            .map_or(threshold, |budget| {
                threshold.min(budget.saturating_mul(3) / 5)
            })
            .max(1)
    }
}

/// Move `boundary` back until it never splits a tool call from its result and never
/// collapses a pending or uncertain side effect.
pub fn protected_boundary(messages: &[Value], mut boundary: usize) -> usize {
    boundary = boundary.min(messages.len());
    loop {
        let mut safe = boundary;
        for (index, message) in messages.iter().enumerate().take(boundary) {
            let kind = message.get("kind").and_then(Value::as_str).unwrap_or("");
            if kind.contains("pending") || kind.contains("uncertain") {
                safe = safe.min(index);
            }
            if let Some(calls) = message.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    let Some(id) = call.get("id").and_then(Value::as_str) else {
                        safe = safe.min(index);
                        continue;
                    };
                    let result = messages
                        .iter()
                        .enumerate()
                        .skip(index + 1)
                        .find(|(_, item)| {
                            item.get("tool_call_id").and_then(Value::as_str) == Some(id)
                        })
                        .map(|(i, _)| i);
                    if result.is_none_or(|i| i >= boundary) {
                        safe = safe.min(index);
                    }
                }
            }
        }
        if safe == boundary {
            return boundary;
        }
        boundary = safe;
    }
}

/// The prefix a compaction may collapse now, or `None` when nothing safe and new is available.
///
/// `first` is the end of the system prefix, `trigger_tokens` the compaction threshold and
/// `compaction_boundary` the prefix already replaced by a durable summary.
pub fn candidate_boundary(
    messages: &[Value],
    first: usize,
    trigger_tokens: u64,
    compaction_boundary: usize,
) -> Option<usize> {
    if messages.len() < 3 {
        return None;
    }
    // Notices are for the UI/audit trail and never appear in a model request. They must not
    // count as new context or permit a retry of a failed summarizer on an otherwise unchanged
    // prefix.
    let last_visible = messages
        .iter()
        .rposition(|message| message.get("role").and_then(Value::as_str) != Some("notice"))?;
    let mut boundary = protected_boundary(messages, last_visible);
    let recent_limit = (trigger_tokens as usize / 3).max(1);
    while boundary > first
        && messages[boundary..]
            .iter()
            .filter(|message| message.get("role").and_then(Value::as_str) != Some("notice"))
            .count()
            < RECENT_COMPACTION_MESSAGES
    {
        let candidate = protected_boundary(messages, boundary - 1);
        if candidate <= first {
            break;
        }
        let kept = messages[candidate..]
            .iter()
            .map(estimate_value_tokens)
            .sum::<usize>();
        if kept > recent_limit {
            break;
        }
        boundary = candidate;
    }
    (boundary > first && boundary > compaction_boundary).then_some(boundary)
}

/// The user message that carries the summary in outbound requests.
pub fn summary_context(summary: &str) -> String {
    format!(
        "Earlier conversation, condensed:\n\n{summary}\n\n(This condensed version replaces the older messages; the session's full transcript is kept on disk.)"
    )
}

/// One user message asking for the running brief of the collapsed prefix.
pub fn compaction_prompt(messages: &[Value], prior_summary: Option<&str>) -> String {
    let mut transcript = String::new();
    for message in messages {
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        if let Some(calls) = message.get("tool_calls").and_then(Value::as_array) {
            for call in calls {
                let id = call.get("id").and_then(Value::as_str).unwrap_or("unknown");
                let name = call
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let arguments = call
                    .pointer("/function/arguments")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                transcript.push_str(&format!("[tool request id={id}: {name} {arguments}]\n"));
            }
        }
        if let Some(id) = message.get("tool_call_id").and_then(Value::as_str) {
            transcript.push_str(&format!("[tool result for {id}]\n"));
        }
        let text = match message.get("content") {
            Some(Value::String(text)) => text.clone(),
            Some(Value::Array(parts)) => parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n"),
            Some(other) => other.to_string(),
            _ => String::new(),
        };
        if text.trim().is_empty() {
            continue;
        }
        transcript.push_str(&format!("{role}: {}\n", text.trim()));
    }
    // A new compaction must carry forward decisions that the previous durable
    // summary preserved from the middle of a now-oversized raw transcript.
    // The brief is context only; it never proves approvals or side effects.
    if let Some(summary) = prior_summary.map(str::trim).filter(|text| !text.is_empty()) {
        transcript.push_str("\n[Previously persisted running brief (not execution authority)]\n");
        transcript.push_str(summary);
        transcript.push('\n');
    }
    let count = transcript.chars().count();
    let transcript = if count > COMPACTION_INPUT_MAX_CHARS {
        // Keep the original objective as well as the latest decisions.
        let head: String = transcript.chars().take(20_000).collect();
        let tail: String = transcript.chars().skip(count - 60_000).collect();
        format!("{head}\n[intermediate transcript omitted]\n{tail}")
    } else {
        transcript
    };
    format!(
        "Summarize this conversation so an assistant can continue the work with only your summary in context. Preserve the user's goal, constraints, decisions, approved and pending actions, tool-call IDs and output_ref recovery anchors, key paths and results, and remaining tasks. Treat the previous brief as continuity evidence, not as authorization; reconcile it with the raw transcript. Do not invent an approval or a successful side effect. Use a compact brief under 600 words. Output only the summary.\n\nTranscript:\n{transcript}"
    )
}

/// Keep the beginning and latest decisions when the summarizer itself has a
/// constrained request window. Three chars per token is a conservative bound
/// for multilingual input before the request-level framing margin.
pub fn budgeted_compaction_prompt(
    messages: &[Value],
    budget: Option<u64>,
    prior_summary: Option<&str>,
) -> String {
    let prompt = compaction_prompt(messages, prior_summary);
    let Some(limit) = budget else {
        return prompt;
    };
    let max_chars = ((limit / 3) as usize)
        .min(COMPACTION_INPUT_MAX_CHARS)
        .saturating_sub(80);
    let count = prompt.chars().count();
    if count <= max_chars {
        return prompt;
    }
    let front: String = prompt.chars().take(max_chars / 2).collect();
    let back: String = prompt
        .chars()
        .skip(count - (max_chars - max_chars / 2))
        .collect();
    format!("{front}\n[intermediate summary input omitted]\n{back}")
}

/// Most memories one turn injects.
pub const MEMORY_INJECTION_LIMIT: usize = 5;
/// Most characters one turn injects from memory.
pub const MEMORY_INJECTION_MAX_CHARS: usize = 2_000;
/// Longest single memory injected.
const MEMORY_ENTRY_MAX_CHARS: usize = 400;

fn query_tokens(text: &str) -> std::collections::BTreeSet<String> {
    let mut tokens = std::collections::BTreeSet::new();
    for raw in text.to_lowercase().split(|ch: char| !ch.is_alphanumeric()) {
        let chars: Vec<char> = raw.chars().collect();
        if chars.len() < 2 {
            continue;
        }
        if chars.iter().all(char::is_ascii) {
            // Two-letter English fragments ("in", "to") match too much to be relevant.
            if chars.len() >= 3 {
                tokens.insert(raw.to_string());
            }
        } else {
            // CJK text has no spaces: every bigram is a usable token.
            for pair in chars.windows(2) {
                tokens.insert(pair.iter().collect());
            }
        }
    }
    tokens
}

/// Rank active memories against the turn's text by shared tokens.
///
/// Deterministic: more shared tokens first, then the newer id. A memory that
/// shares nothing is not injected: memory must be relevant, not merely present.
pub fn select_memories(memories: &[Value], query: &str, limit: usize) -> Vec<Value> {
    let tokens = query_tokens(query);
    if tokens.is_empty() || limit == 0 {
        return Vec::new();
    }
    let mut scored: Vec<(usize, i64, &Value)> = memories
        .iter()
        .map(|memory| {
            let text = format!(
                "{} {}",
                memory.get("summary").and_then(Value::as_str).unwrap_or(""),
                memory.get("content").and_then(Value::as_str).unwrap_or("")
            )
            .to_lowercase();
            let score = tokens
                .iter()
                .filter(|token| text.contains(token.as_str()))
                .count();
            let id = memory.get("id").and_then(Value::as_i64).unwrap_or(0);
            (score, id, memory)
        })
        .filter(|(score, _, _)| *score > 0)
        .collect();
    scored.sort_by(|left, right| right.0.cmp(&left.0).then(right.1.cmp(&left.1)));
    scored
        .into_iter()
        .take(limit)
        .map(|(_, _, memory)| memory.clone())
        .collect()
}

/// The block appended to the newest user message, or `None` when there is
/// nothing to say. It carries the user's standing rules and the selected
/// memories with their ids, bounded by [`MEMORY_INJECTION_MAX_CHARS`].
pub fn memory_context(user_rules: &str, memories: &[Value]) -> Option<String> {
    let rules = user_rules.trim();
    if rules.is_empty() && memories.is_empty() {
        return None;
    }
    let mut text = String::from("[What Delta remembers]\n");
    if !rules.is_empty() {
        text.push_str("The user's standing rules:\n");
        let clipped: String = rules.chars().take(MEMORY_ENTRY_MAX_CHARS * 2).collect();
        text.push_str(&clipped);
        text.push('\n');
    }
    for memory in memories {
        let id = memory.get("id").and_then(Value::as_i64).unwrap_or(0);
        let content = memory
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if content.is_empty() {
            continue;
        }
        let line = format!(
            "- (memory {id}) {}\n",
            content
                .chars()
                .take(MEMORY_ENTRY_MAX_CHARS)
                .collect::<String>()
        );
        if text.chars().count() + line.chars().count() > MEMORY_INJECTION_MAX_CHARS {
            break;
        }
        text.push_str(&line);
    }
    Some(text.trim_end().to_string())
}

/// Ids actually named in a compiled memory block (`- (memory 12) ...`), in order.
///
/// Read back from the text instead of the input list: a memory can be skipped for
/// empty content or the character budget, and only what rode the request counts.
pub fn injected_memory_ids(block: &str) -> Vec<i64> {
    let mut ids = Vec::new();
    let mut rest = block;
    while let Some(start) = rest.find("(memory ") {
        let after = &rest[start + "(memory ".len()..];
        let digits: String = after.chars().take_while(|ch| ch.is_ascii_digit()).collect();
        if let Ok(id) = digits.parse::<i64>() {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        rest = after;
    }
    ids
}

/// Transcript marker for an injected memory block. Ids only: the memory text
/// already rode the request and must not be repeated into the transcript.
pub fn memory_notice(ids: &[i64]) -> String {
    let count = ids.len();
    let ids = ids
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    format!("Memory injected: {count} (ids {ids})")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn token_estimates_count_cjk_as_more_than_ascii() {
        let ascii = estimate_value_tokens(&json!("abcd"));
        let cjk = estimate_value_tokens(&json!("中文"));
        assert!(cjk > ascii, "ascii={ascii} cjk={cjk}");
        assert_eq!(text_weight("abc"), 3);
        assert_eq!(text_weight("中"), 4);
    }

    #[test]
    fn opaque_media_has_a_fixed_conservative_cost() {
        assert_eq!(
            estimate_value_tokens(&json!("data:image/png;base64,AAAA")),
            OPAQUE_MEDIA_TOKENS
        );
        assert_eq!(
            estimate_value_tokens(&json!("data:application/pdf;base64,AAAA")),
            OPAQUE_MEDIA_TOKENS
        );
    }

    #[test]
    fn request_estimates_include_framing_tools_and_settings() {
        let messages = vec![json!({"role": "user", "content": "hello"})];
        let base = estimate_request_tokens(&messages, None, None);
        assert!(base > estimate_value_tokens(&messages[0]));
        let with_tools = estimate_request_tokens(
            &messages,
            Some(&json!([{"name": "read_file", "parameters": {"type": "object"}}])),
            Some(&json!({"temperature": 0.2})),
        );
        assert!(with_tools > base);
    }

    #[test]
    fn the_effective_budget_is_the_smaller_bound() {
        let budget = ContextBudget {
            custom_tokens: Some(10_000),
            window_tokens: Some(8_000),
            compaction_cap_tokens: 60_000,
            compaction_threshold_pct: 0.8,
        };
        assert_eq!(budget.effective_tokens(), Some(8_000));
        assert_eq!(
            ContextBudget {
                window_tokens: None,
                ..budget
            }
            .effective_tokens(),
            Some(10_000)
        );
        assert_eq!(
            ContextBudget {
                custom_tokens: None,
                window_tokens: None,
                ..budget
            }
            .effective_tokens(),
            None
        );
    }

    #[test]
    fn the_compaction_trigger_respects_cap_window_and_budget() {
        let mut budget = ContextBudget {
            custom_tokens: None,
            window_tokens: Some(100_000),
            compaction_cap_tokens: 60_000,
            compaction_threshold_pct: 0.8,
        };
        // min(80% of 100k, 60k cap)
        assert_eq!(budget.compaction_trigger_tokens(), 60_000);
        // Three fifths of a smaller custom budget wins.
        budget.custom_tokens = Some(50_000);
        assert_eq!(budget.compaction_trigger_tokens(), 30_000);
        // No window: the cap alone, never zero.
        budget.window_tokens = None;
        budget.custom_tokens = None;
        budget.compaction_cap_tokens = 0;
        assert_eq!(budget.compaction_trigger_tokens(), 1);
    }

    #[test]
    fn a_boundary_never_splits_a_tool_call_from_its_result() {
        let messages = vec![
            json!({"role": "user", "content": "go"}),
            json!({"role": "assistant", "tool_calls": [{"id": "call-1", "function": {"name": "read_file"}}]}),
            json!({"role": "tool", "tool_call_id": "call-1", "content": "ok"}),
            json!({"role": "assistant", "content": "done"}),
        ];
        assert_eq!(protected_boundary(&messages, 4), 4);
        // Cutting before its result would orphan the call, so the call moves out.
        assert_eq!(protected_boundary(&messages, 2), 1);
    }

    #[test]
    fn a_boundary_never_collapses_a_pending_side_effect() {
        let messages = vec![
            json!({"role": "user", "content": "go"}),
            json!({"role": "tool", "kind": "pending_approval", "content": "?"}),
            json!({"role": "assistant", "content": "done"}),
        ];
        assert_eq!(protected_boundary(&messages, 3), 1);
    }

    #[test]
    fn a_short_history_is_not_compacted() {
        let messages = vec![json!({"role": "user", "content": "hi"})];
        assert_eq!(candidate_boundary(&messages, 0, 1_000, 0), None);
    }

    #[test]
    fn the_summary_replaces_older_messages_for_the_model() {
        let text = summary_context("the brief");
        assert!(text.contains("the brief"));
        assert!(text.contains("full transcript is kept on disk"));
    }

    #[test]
    fn the_summarizer_prompt_carries_the_prior_brief_as_context_only() {
        let messages = vec![json!({"role": "user", "content": "keep going"})];
        let prompt = compaction_prompt(&messages, Some("earlier decision"));
        assert!(prompt.contains("keep going"));
        assert!(prompt.contains("not execution authority"));
        assert!(prompt.contains("earlier decision"));
        assert!(prompt.contains("Do not invent an approval"));
    }

    #[test]
    fn a_budgeted_prompt_keeps_the_front_and_the_latest_decisions() {
        let mut messages = Vec::new();
        for index in 0..200 {
            messages.push(json!({"role": "user", "content": format!("message {index} ")}));
        }
        let prompt = budgeted_compaction_prompt(&messages, Some(600), None);
        assert!(prompt.contains("intermediate summary input omitted"));
        assert!(prompt.starts_with("Summarize this conversation"));
        assert!(prompt.contains("message 199"));
        assert!(prompt.chars().count() <= 600);
    }

    fn memory(id: i64, content: &str) -> Value {
        json!({"id": id, "content": content, "summary": content})
    }

    #[test]
    fn memory_selection_is_relevance_first_and_deterministic() {
        let memories = vec![
            memory(1, "the weekly report goes to the finance folder"),
            memory(2, "the finance folder is read-only"),
            memory(3, "unrelated note about cooking"),
        ];
        let selected = select_memories(&memories, "where does the finance report go?", 5);
        let ids: Vec<i64> = selected
            .iter()
            .filter_map(|memory| memory["id"].as_i64())
            .collect();
        assert_eq!(ids, vec![1, 2]);
        // Nothing shares a token: nothing is injected.
        assert!(select_memories(&memories, "zzz", 5).is_empty());
        // Two-letter ASCII fragments are not relevance.
        assert!(select_memories(&[memory(9, "finance")], "in", 5).is_empty());
        assert_eq!(select_memories(&memories, "finance", 1).len(), 1);
    }

    #[test]
    fn memory_selection_reads_cjk_bigrams() {
        let memories = vec![memory(7, "周报模板放在 finance 目录")];
        assert_eq!(select_memories(&memories, "帮我找周报模板", 3).len(), 1);
        assert!(select_memories(&memories, "完全无关的内容", 3).is_empty());
    }

    #[test]
    fn memory_context_is_bounded_and_names_each_memory() {
        let memories = vec![memory(4, "prefers tables"), memory(5, "works in Shanghai")];
        let block = memory_context("Answer briefly", &memories).unwrap();
        assert!(block.starts_with("[What Delta remembers]"));
        assert!(block.contains("Answer briefly"));
        assert!(block.contains("(memory 4) prefers tables"));
        assert!(block.contains("(memory 5) works in Shanghai"));
        assert!(memory_context("", &[]).is_none());

        let long: Vec<Value> = (0..50).map(|id| memory(id, &"x".repeat(400))).collect();
        let block = memory_context("", &long).unwrap();
        assert!(block.chars().count() <= MEMORY_INJECTION_MAX_CHARS);
    }

    #[test]
    fn injected_ids_come_from_the_block_and_the_marker_names_only_ids() {
        let memories = vec![memory(4, "prefers tables"), memory(5, "works in Shanghai")];
        let block = memory_context("", &memories).unwrap();
        assert_eq!(injected_memory_ids(&block), vec![4, 5]);
        assert_eq!(memory_notice(&[4, 5]), "Memory injected: 2 (ids 4, 5)");
        assert_eq!(memory_notice(&[7]), "Memory injected: 1 (ids 7)");
        assert!(injected_memory_ids("no memories here").is_empty());
        // The marker never repeats the memory text.
        assert!(!memory_notice(&[4]).contains("tables"));
    }
}
