use utamie::codex::usage::parse_usage_snapshot;

#[test]
fn parses_wham_usage_snake_case_limits() {
    let json = r#"{
      "user_id": "user-redacted",
      "account_id": "user-redacted",
      "email": "user@example.com",
      "plan_type": "plus",
      "rate_limit": {
        "allowed": true,
        "limit_reached": false,
        "primary_window": {
          "used_percent": 15,
          "limit_window_seconds": 18000,
          "reset_after_seconds": 15752,
          "reset_at": 1779595829
        },
        "secondary_window": {
          "used_percent": 2,
          "limit_window_seconds": 604800,
          "reset_after_seconds": 602552,
          "reset_at": 1780182629
        }
      },
      "code_review_rate_limit": null,
      "additional_rate_limits": null,
      "credits": {
        "has_credits": false,
        "unlimited": false,
        "overage_limit_reached": false,
        "balance": "0",
        "approx_local_messages": [0, 0],
        "approx_cloud_messages": [0, 0]
      },
      "spend_control": {
        "reached": false,
        "individual_limit": null
      },
      "rate_limit_reached_type": null,
      "promo": null,
      "referral_beacon": null,
      "rate_limit_reset_credits": {
        "available_count": 0
      }
    }"#;

    let snapshot = parse_usage_snapshot(json).expect("usage snapshot should parse");

    assert_eq!(snapshot.email.as_deref(), Some("user@example.com"));
    assert_eq!(snapshot.plan.as_deref(), Some("plus"));
    assert!(!snapshot.limit_reached);

    let session = snapshot.session.expect("session quota should exist");
    assert_eq!(session.used_percent, 15);
    assert_eq!(session.remaining_percent, 85);
    assert_eq!(session.window_seconds, Some(18_000));
    assert_eq!(session.reset_after_seconds, Some(15_752));
    assert_eq!(session.reset_at, Some(1_779_595_829));

    let weekly = snapshot.weekly.expect("weekly quota should exist");
    assert_eq!(weekly.used_percent, 2);
    assert_eq!(weekly.remaining_percent, 98);
    assert_eq!(weekly.window_seconds, Some(604_800));
    assert_eq!(weekly.reset_after_seconds, Some(602_552));
    assert_eq!(weekly.reset_at, Some(1_780_182_629));
}

#[test]
fn parses_docs_style_rate_limits_by_limit_id() {
    let json = r#"{
      "result": {
        "rateLimitsByLimitId": {
          "codex": {
            "limitId": "codex",
            "limitName": null,
            "primary": {
              "usedPercent": 25,
              "windowDurationMins": 15,
              "resetsAt": 1730947200
            },
            "secondary": {
              "usedPercent": 40,
              "windowDurationMins": 10080,
              "resetsAt": 1731552000
            },
            "rateLimitReachedType": null
          }
        }
      }
    }"#;

    let snapshot = parse_usage_snapshot(json).expect("docs-style usage should parse");

    let session = snapshot.session.expect("session quota should exist");
    assert_eq!(session.used_percent, 25);
    assert_eq!(session.remaining_percent, 75);
    assert_eq!(session.window_seconds, Some(900));
    assert_eq!(session.reset_at, Some(1_730_947_200));

    let weekly = snapshot.weekly.expect("weekly quota should exist");
    assert_eq!(weekly.used_percent, 40);
    assert_eq!(weekly.remaining_percent, 60);
    assert_eq!(weekly.window_seconds, Some(604_800));
    assert_eq!(weekly.reset_at, Some(1_731_552_000));
}
