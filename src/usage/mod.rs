pub mod ccusage;

#[derive(Debug, Clone)]
pub struct ToolUsage {
    pub name: String,
    pub usage_percent: u8,
    pub tokens_today: u64,
    pub cost_today: f64,
    pub reset_in: String,
}

impl ToolUsage {
    pub fn usage_text(&self) -> String {
        if self.usage_percent == 0 {
            "Usage window: calculating...".to_string()
        } else {
            format!("Usage window: {}%", self.usage_percent)
        }
    }

    pub fn detail_text(&self) -> String {
        format!(
            "{} tokens · ${:.2} today · {}",
            format_tokens(self.tokens_today),
            self.cost_today,
            self.reset_in
        )
    }
}

pub fn get_usage() -> Vec<ToolUsage> {
    match ccusage::read_ccusage_json() {
        Ok(json) => match ccusage::parse_ccusage_daily_grouped(&json) {
            Ok(usages) => usages,
            Err(err) => {
                eprintln!("Failed to parse ccusage:");
                eprintln!("{}", err);

                mock_usage()
            }
        },
        Err(err) => {
            eprintln!("Failed to read ccusage:");
            eprintln!("{}", err);

            mock_usage()
        }
    }
}

pub fn without_codex_usage(usages: Vec<ToolUsage>) -> Vec<ToolUsage> {
    usages
        .into_iter()
        .filter(|usage| usage.name != "Codex")
        .collect()
}

pub fn format_tokens(tokens: u64) -> String {
    if tokens >= 1_000_000_000 {
        format!("{:.1}B", tokens as f64 / 1_000_000_000.0)
    } else if tokens >= 1_000_000 {
        format!("{:.1}M", tokens as f64 / 1_000_000.0)
    } else if tokens >= 1_000 {
        format!("{:.1}K", tokens as f64 / 1_000.0)
    } else {
        tokens.to_string()
    }
}

fn mock_usage() -> Vec<ToolUsage> {
    vec![
        ToolUsage {
            name: "Claude".to_string(),
            usage_percent: 73,
            tokens_today: 142_000,
            cost_today: 1.24,
            reset_in: "mock data".to_string(),
        },
        ToolUsage {
            name: "Codex".to_string(),
            usage_percent: 41,
            tokens_today: 82_000,
            cost_today: 0.63,
            reset_in: "mock data".to_string(),
        },
    ]
}
