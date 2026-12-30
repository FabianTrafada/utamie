use utamie::codex::usage::{CodexLimitSnapshot, CodexQuotaWindow, format_snapshot_for_card};

#[test]
fn formats_snapshot_as_percent_remaining_card_text() {
    let snapshot = CodexLimitSnapshot {
        email: Some("user@example.com".to_string()),
        plan: Some("plus".to_string()),
        limit_reached: false,
        rate_limit_reached_type: None,
        session: Some(CodexQuotaWindow {
            used_percent: 15,
            remaining_percent: 85,
            window_seconds: Some(18_000),
            reset_after_seconds: Some(15_752),
            reset_at: Some(1_779_595_829),
        }),
        weekly: Some(CodexQuotaWindow {
            used_percent: 2,
            remaining_percent: 98,
            window_seconds: Some(604_800),
            reset_after_seconds: Some(602_552),
            reset_at: Some(1_780_182_629),
        }),
        review_session: None,
        review_weekly: None,
    };

    let display = format_snapshot_for_card(&snapshot);

    assert_eq!(display.title, "Codex Plus");
    assert!(display.connected);
    assert_eq!(display.account.as_deref(), Some("user@example.com"));

    let session = display.session.expect("session row should exist");
    assert_eq!(session.name, "5-Hour Session");
    assert_eq!(session.used_percent, 15);
    assert_eq!(session.remaining_percent, 85);
    assert_eq!(session.remaining_label, "85% left");
    assert_eq!(session.used_label, "15% used");
    assert_eq!(session.reset_label, "Resets in 4h 22m");

    let weekly = display.weekly.expect("weekly row should exist");
    assert_eq!(weekly.name, "Weekly Limit");
    assert_eq!(weekly.used_percent, 2);
    assert_eq!(weekly.remaining_percent, 98);
    assert_eq!(weekly.remaining_label, "98% left");
    assert_eq!(weekly.used_label, "2% used");
    assert_eq!(weekly.reset_label, "Resets in 6d 23h");
}

#[test]
fn formats_disconnected_card_text() {
    let display = format_snapshot_for_card(&CodexLimitSnapshot {
        email: None,
        plan: None,
        limit_reached: false,
        rate_limit_reached_type: None,
        session: None,
        weekly: None,
        review_session: None,
        review_weekly: None,
    });

    assert_eq!(display.title, "Codex");
    assert_eq!(display.status, "Connect Codex to view limits");
    assert!(!display.connected);
    assert!(display.session.is_none());
    assert!(display.weekly.is_none());
}
