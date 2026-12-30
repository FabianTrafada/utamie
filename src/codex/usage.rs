use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexLimitSnapshot {
    pub email: Option<String>,
    pub plan: Option<String>,
    pub limit_reached: bool,
    pub rate_limit_reached_type: Option<String>,
    pub session: Option<CodexQuotaWindow>,
    pub weekly: Option<CodexQuotaWindow>,
    pub review_session: Option<CodexQuotaWindow>,
    pub review_weekly: Option<CodexQuotaWindow>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexQuotaWindow {
    pub used_percent: u8,
    pub remaining_percent: u8,
    pub window_seconds: Option<u64>,
    pub reset_after_seconds: Option<u64>,
    pub reset_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexCardDisplay {
    pub title: String,
    pub status: String,
    pub connected: bool,
    pub account: Option<String>,
    pub session: Option<CodexLimitDisplay>,
    pub weekly: Option<CodexLimitDisplay>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexLimitDisplay {
    pub name: String,
    pub used_percent: u8,
    pub remaining_percent: u8,
    pub remaining_label: String,
    pub used_label: String,
    pub reset_label: String,
}

pub fn format_snapshot_for_card(snapshot: &CodexLimitSnapshot) -> CodexCardDisplay {
    let title = snapshot.plan.as_deref().map_or_else(
        || "Codex".to_string(),
        |plan| format!("Codex {}", title_case_ascii(plan)),
    );

    let status = if snapshot.session.is_some() {
        if snapshot.limit_reached {
            "Codex limit reached".to_string()
        } else {
            "Live Codex limits".to_string()
        }
    } else {
        "Connect Codex to view limits".to_string()
    };

    CodexCardDisplay {
        title,
        status,
        connected: snapshot.session.is_some() || snapshot.weekly.is_some(),
        account: snapshot.email.clone(),
        session: snapshot
            .session
            .as_ref()
            .map(|quota| format_limit_row("5-Hour Session", quota)),
        weekly: snapshot
            .weekly
            .as_ref()
            .map(|quota| format_limit_row("Weekly Limit", quota)),
    }
}

fn format_limit_row(name: &str, quota: &CodexQuotaWindow) -> CodexLimitDisplay {
    CodexLimitDisplay {
        name: name.to_string(),
        used_percent: quota.used_percent,
        remaining_percent: quota.remaining_percent,
        remaining_label: format!("{}% left", quota.remaining_percent),
        used_label: format!("{}% used", quota.used_percent),
        reset_label: quota.reset_after_seconds.map_or_else(
            || "Reset time unavailable".to_string(),
            |seconds| format!("Resets in {}", format_duration(seconds)),
        ),
    }
}

pub fn parse_usage_snapshot(json: &str) -> Result<CodexLimitSnapshot, String> {
    let data: Value = serde_json::from_str(json)
        .map_err(|err| format!("Failed to parse Codex usage JSON: {err}"))?;

    parse_usage_value(&data)
}

fn parse_usage_value(data: &Value) -> Result<CodexLimitSnapshot, String> {
    let root = data
        .get("result")
        .and_then(Value::as_object)
        .map_or(data, |_| data.get("result").expect("result checked above"));

    let by_limit_id = root
        .get("rateLimitsByLimitId")
        .or_else(|| root.get("rate_limits_by_limit_id"));

    let normal_rate_limit = root
        .get("rate_limit")
        .or_else(|| root.get("rate_limits"))
        .or_else(|| by_limit_id.and_then(|limits| limits.get("codex")))
        .or_else(|| root.get("rateLimits"));

    let review_rate_limit = root
        .get("code_review_rate_limit")
        .or_else(|| root.get("review_rate_limit"))
        .or_else(|| {
            by_limit_id.and_then(|limits| {
                limits
                    .get("code_review")
                    .or_else(|| limits.get("codex_review"))
                    .or_else(|| limits.get("review"))
                    .or_else(|| limits.get("codeReview"))
                    .or_else(|| limits.get("codexReview"))
            })
        });

    let session = normal_rate_limit.and_then(primary_window);
    let weekly = normal_rate_limit.and_then(secondary_window);
    let review_session = review_rate_limit.and_then(primary_window);
    let review_weekly = review_rate_limit.and_then(secondary_window);

    Ok(CodexLimitSnapshot {
        email: string_field(root, &["email"]),
        plan: string_field(root, &["plan_type", "planType"]).or_else(|| {
            root.get("summary")
                .and_then(|summary| string_field(summary, &["plan", "plan_type", "planType"]))
        }),
        limit_reached: normal_rate_limit
            .and_then(|limit| bool_field(limit, &["limit_reached", "limitReached"]))
            .unwrap_or(false),
        rate_limit_reached_type: string_field(
            root,
            &["rate_limit_reached_type", "rateLimitReachedType"],
        )
        .or_else(|| {
            normal_rate_limit.and_then(|limit| {
                string_field(limit, &["rate_limit_reached_type", "rateLimitReachedType"])
            })
        }),
        session,
        weekly,
        review_session,
        review_weekly,
    })
}

fn primary_window(rate_limit: &Value) -> Option<CodexQuotaWindow> {
    rate_limit
        .get("primary_window")
        .or_else(|| rate_limit.get("primary"))
        .and_then(parse_window)
}

fn secondary_window(rate_limit: &Value) -> Option<CodexQuotaWindow> {
    rate_limit
        .get("secondary_window")
        .or_else(|| rate_limit.get("secondary"))
        .and_then(parse_window)
}

fn parse_window(window: &Value) -> Option<CodexQuotaWindow> {
    if window.is_null() {
        return None;
    }

    let used_percent = number_field(window, &["used_percent", "percent_used", "usedPercent"])?;
    let used_percent = used_percent.min(100) as u8;

    let window_seconds = number_field(window, &["limit_window_seconds", "window_seconds"])
        .or_else(|| number_field(window, &["windowDurationMins"]).map(|minutes| minutes * 60));

    Some(CodexQuotaWindow {
        used_percent,
        remaining_percent: 100_u8.saturating_sub(used_percent),
        window_seconds,
        reset_after_seconds: number_field(window, &["reset_after_seconds", "resets_in_seconds"]),
        reset_at: number_field(window, &["reset_at", "resets_at", "resetAt", "resetsAt"]),
    })
}

fn string_field(value: &Value, names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| value.get(*name).and_then(Value::as_str))
        .map(ToOwned::to_owned)
}

fn bool_field(value: &Value, names: &[&str]) -> Option<bool> {
    names
        .iter()
        .find_map(|name| value.get(*name).and_then(Value::as_bool))
}

fn number_field(value: &Value, names: &[&str]) -> Option<u64> {
    names
        .iter()
        .find_map(|name| value.get(*name).and_then(Value::as_u64))
}

fn title_case_ascii(value: &str) -> String {
    let mut chars = value.chars();

    match chars.next() {
        Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
        None => String::new(),
    }
}

fn format_duration(seconds: u64) -> String {
    let days = seconds / 86_400;
    let hours = (seconds % 86_400) / 3600;
    let minutes = (seconds % 3600) / 60;

    if days > 0 {
        format!("{days}d {hours}h")
    } else if hours > 0 {
        format!("{hours}h {minutes}m")
    } else if minutes > 0 {
        format!("{minutes}m")
    } else {
        "<1m".to_string()
    }
}
