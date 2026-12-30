use utamie::usage::ccusage::parse_codex_local_usage;

#[test]
fn parses_last_seven_days_of_codex_usage_from_ccusage() {
    let json = r#"{
      "daily": [
        {
          "period": "2026-05-17",
          "totalTokens": 10,
          "totalCost": 0.10,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "gpt-5", "cost": 0.10, "inputTokens": 5, "outputTokens": 5, "cacheReadTokens": 0 }
          ]
        },
        {
          "period": "2026-05-18",
          "totalTokens": 100,
          "totalCost": 1.00,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "claude-sonnet", "cost": 0.75, "inputTokens": 50, "outputTokens": 25, "cacheReadTokens": 0 },
            { "modelName": "gpt-5", "cost": 0.25, "inputTokens": 10, "outputTokens": 15, "cacheReadTokens": 0 }
          ]
        },
        {
          "period": "2026-05-19",
          "totalTokens": 200,
          "totalCost": 2.00,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "cx/mini", "cost": 1.50, "inputTokens": 100, "outputTokens": 40, "cacheReadTokens": 10 }
          ]
        },
        {
          "period": "2026-05-20",
          "totalTokens": 0,
          "totalCost": 0.00,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": []
        },
        {
          "period": "2026-05-21",
          "totalTokens": 80,
          "totalCost": 0.80,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "codex", "cost": 0.80, "inputTokens": 20, "outputTokens": 30, "cacheReadTokens": 30 }
          ]
        },
        {
          "period": "2026-05-22",
          "totalTokens": 60,
          "totalCost": 0.60,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "gemini", "cost": 0.60, "inputTokens": 20, "outputTokens": 40, "cacheReadTokens": 0 }
          ]
        },
        {
          "period": "2026-05-23",
          "totalTokens": 40,
          "totalCost": 0.40,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "gpt-5", "cost": 0.40, "inputTokens": 10, "outputTokens": 20, "cacheReadTokens": 10 }
          ]
        },
        {
          "period": "2026-05-24",
          "totalTokens": 125,
          "totalCost": 1.25,
          "inputTokens": 0,
          "outputTokens": 0,
          "cacheReadTokens": 0,
          "modelBreakdowns": [
            { "modelName": "gpt-5", "cost": 1.25, "inputTokens": 50, "outputTokens": 50, "cacheReadTokens": 25 }
          ]
        }
      ]
    }"#;

    let usage = parse_codex_local_usage(json).expect("codex local usage should parse");

    assert_eq!(usage.days.len(), 7);
    assert_eq!(usage.days[0].period, "2026-05-18");
    assert_eq!(usage.days[0].tokens, 25);
    assert_eq!(usage.days[1].tokens, 150);
    assert_eq!(usage.days[4].tokens, 0);
    assert_eq!(usage.tokens_today, 125);
    assert_eq!(usage.cost_today, 1.25);

    assert_eq!(usage.model_history.len(), 3);

    assert_eq!(usage.model_history[0].model_name, "gpt-5");
    assert_eq!(usage.model_history[0].tokens, 190);
    assert_eq!(usage.model_history[0].usage_percent, 45);
    assert_eq!(usage.model_history[0].days_used, 3);

    assert_eq!(usage.model_history[1].model_name, "mini");
    assert_eq!(usage.model_history[1].tokens, 150);
    assert_eq!(usage.model_history[1].usage_percent, 36);
    assert_eq!(usage.model_history[1].days_used, 1);

    assert_eq!(usage.model_history[2].model_name, "codex");
    assert_eq!(usage.model_history[2].tokens, 80);
    assert_eq!(usage.model_history[2].usage_percent, 19);
    assert_eq!(usage.model_history[2].days_used, 1);
}
