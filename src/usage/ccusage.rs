use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::process::Command;

use crate::usage::ToolUsage;

#[derive(Debug, Deserialize)]
struct CcusageResponse {
    daily: Vec<CcusageDailyEntry>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CcusageDailyEntry {
    period: String,
    total_tokens: u64,
    total_cost: f64,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
    model_breakdowns: Vec<CcusageModelBreakdown>,
}

#[allow(dead_code)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CcusageModelBreakdown {
    model_name: String,
    cost: f64,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
}

#[derive(Debug, Default)]
struct ToolAccumulator {
    tokens: u64,
    cost: f64,
}

#[derive(Debug, Default)]
struct ModelAccumulator {
    tokens: u64,
    cost: f64,
    days_used: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CodexLocalUsage {
    pub days: Vec<CodexDailyUsage>,
    pub tokens_today: u64,
    pub cost_today: f64,
    pub model_history: Vec<CodexModelUsage>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CodexDailyUsage {
    pub period: String,
    pub tokens: u64,
    pub cost: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CodexModelUsage {
    pub model_name: String,
    pub tokens: u64,
    pub cost: f64,
    pub usage_percent: u8,
    pub days_used: u8,
}

pub fn read_ccusage_json() -> Result<String, String> {
    let output = Command::new("bunx")
        .args(["ccusage", "daily", "--json"])
        .output()
        .map_err(|err| format!("Failed to run ccusage: {}", err))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ccusage failed: {}", stderr));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub fn read_codex_local_usage() -> Result<CodexLocalUsage, String> {
    let json = read_ccusage_json()?;
    parse_codex_local_usage(&json)
}

pub fn parse_codex_local_usage(json: &str) -> Result<CodexLocalUsage, String> {
    let response: CcusageResponse = serde_json::from_str(json)
        .map_err(|err| format!("Failed to parse ccusage JSON: {}", err))?;

    let mut entries = response.daily.iter().collect::<Vec<_>>();
    entries.sort_by(|left, right| left.period.cmp(&right.period));

    if entries.len() > 7 {
        entries = entries.split_off(entries.len() - 7);
    }

    let days = entries
        .iter()
        .map(|entry| codex_daily_usage(entry))
        .collect::<Vec<_>>();

    let latest = days.last().cloned().unwrap_or(CodexDailyUsage {
        period: "Today".to_string(),
        tokens: 0,
        cost: 0.0,
    });
    let model_history = codex_model_history(&entries);

    Ok(CodexLocalUsage {
        days,
        tokens_today: latest.tokens,
        cost_today: latest.cost,
        model_history,
    })
}

pub fn parse_ccusage_daily_grouped(json: &str) -> Result<Vec<ToolUsage>, String> {
    let response: CcusageResponse = serde_json::from_str(json)
        .map_err(|err| format!("Failed to parse ccusage JSON: {}", err))?;

    let latest = response
        .daily
        .iter()
        .max_by_key(|entry| &entry.period)
        .ok_or("No daily usage entries found")?;

    let mut grouped: HashMap<String, ToolAccumulator> = HashMap::new();

    for model in &latest.model_breakdowns {
        let tool_name = classify_model(&model.model_name);

        let model_tokens = model.input_tokens + model.output_tokens + model.cache_read_tokens;

        let entry = grouped.entry(tool_name).or_default();
        entry.tokens += model_tokens;
        entry.cost += model.cost;
    }

    let preferred_order = ["Claude", "Codex", "Gemini", "Other"];

    let mut usages = Vec::new();

    for tool_name in preferred_order {
        if let Some(acc) = grouped.remove(tool_name) {
            if acc.tokens == 0 && acc.cost == 0.0 {
                continue;
            }

            usages.push(ToolUsage {
                name: tool_name.to_string(),
                usage_percent: 0,
                tokens_today: acc.tokens,
                cost_today: acc.cost,
                reset_in: latest.period.clone(),
            });
        }
    }

    for (tool_name, acc) in grouped {
        usages.push(ToolUsage {
            name: tool_name,
            usage_percent: 0,
            tokens_today: acc.tokens,
            cost_today: acc.cost,
            reset_in: latest.period.clone(),
        });
    }

    if usages.is_empty() {
        usages.push(ToolUsage {
            name: "Today".to_string(),
            usage_percent: 0,
            tokens_today: latest.total_tokens,
            cost_today: latest.total_cost,
            reset_in: latest.period.clone(),
        });
    }

    Ok(usages)
}

fn codex_daily_usage(entry: &CcusageDailyEntry) -> CodexDailyUsage {
    let mut tokens = 0;
    let mut cost = 0.0;

    for model in &entry.model_breakdowns {
        if classify_model(&model.model_name) == "Codex" {
            tokens += model.input_tokens + model.output_tokens + model.cache_read_tokens;
            cost += model.cost;
        }
    }

    CodexDailyUsage {
        period: entry.period.clone(),
        tokens,
        cost,
    }
}

fn codex_model_history(entries: &[&CcusageDailyEntry]) -> Vec<CodexModelUsage> {
    let mut grouped: HashMap<String, ModelAccumulator> = HashMap::new();

    for entry in entries {
        let mut seen_models = HashSet::new();

        for model in &entry.model_breakdowns {
            if classify_model(&model.model_name) != "Codex" {
                continue;
            }

            let tokens = model.input_tokens + model.output_tokens + model.cache_read_tokens;
            if tokens == 0 && model.cost == 0.0 {
                continue;
            }

            let model_name = codex_model_label(&model.model_name);
            let acc = grouped.entry(model_name.clone()).or_default();
            acc.tokens += tokens;
            acc.cost += model.cost;
            seen_models.insert(model_name);
        }

        for model_name in seen_models {
            let acc = grouped.entry(model_name).or_default();
            acc.days_used = acc.days_used.saturating_add(1);
        }
    }

    let total_tokens = grouped.values().map(|acc| acc.tokens).sum::<u64>();
    let mut history = grouped
        .into_iter()
        .filter(|(_, acc)| acc.tokens > 0 || acc.cost > 0.0)
        .map(|(model_name, acc)| CodexModelUsage {
            model_name,
            tokens: acc.tokens,
            cost: acc.cost,
            usage_percent: percent_of(acc.tokens, total_tokens),
            days_used: acc.days_used,
        })
        .collect::<Vec<_>>();

    history.sort_by(|left, right| {
        right
            .tokens
            .cmp(&left.tokens)
            .then_with(|| left.model_name.cmp(&right.model_name))
    });
    history
}

fn codex_model_label(model_name: &str) -> String {
    model_name
        .strip_prefix("cx/")
        .or_else(|| model_name.strip_prefix("CX/"))
        .unwrap_or(model_name)
        .to_string()
}

fn percent_of(tokens: u64, total_tokens: u64) -> u8 {
    if total_tokens == 0 {
        return 0;
    }

    ((tokens as f64 / total_tokens as f64) * 100.0).round() as u8
}

fn classify_model(model_name: &str) -> String {
    let name = model_name.to_lowercase();

    if name.contains("claude") {
        "Claude".to_string()
    } else if name.contains("codex") || name.contains("gpt") || name.contains("cx/") {
        "Codex".to_string()
    } else if name.contains("gemini") {
        "Gemini".to_string()
    } else {
        "Other".to_string()
    }
}
