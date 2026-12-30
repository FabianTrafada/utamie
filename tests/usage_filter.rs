use utamie::usage::{ToolUsage, without_codex_usage};

#[test]
fn removes_generic_codex_usage_card() {
    let usages = vec![
        ToolUsage {
            name: "Claude".to_string(),
            usage_percent: 0,
            tokens_today: 10,
            cost_today: 0.1,
            reset_in: "today".to_string(),
        },
        ToolUsage {
            name: "Codex".to_string(),
            usage_percent: 0,
            tokens_today: 20,
            cost_today: 0.2,
            reset_in: "today".to_string(),
        },
    ];

    let filtered = without_codex_usage(usages);

    assert_eq!(filtered.len(), 1);
    assert_eq!(filtered[0].name, "Claude");
}
