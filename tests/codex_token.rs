use utamie::codex::token::{CodexTokenSet, is_unrecoverable_refresh_error};

#[test]
fn marks_token_expired_before_safety_margin() {
    let token = CodexTokenSet {
        access_token: "access".to_string(),
        refresh_token: "refresh".to_string(),
        expires_at_epoch_seconds: 1_000,
        account_id: None,
        email: None,
        plan_type: None,
    };

    assert!(token.is_expired_at(950));
    assert!(!token.is_expired_at(900));
}

#[test]
fn classifies_unrecoverable_refresh_errors() {
    assert!(is_unrecoverable_refresh_error(
        r#"{"error":"invalid_grant","error_description":"expired"}"#
    ));
    assert!(is_unrecoverable_refresh_error(
        r#"{"error":{"code":"refresh_token_reused"}}"#
    ));
    assert!(is_unrecoverable_refresh_error("token_expired"));
    assert!(is_unrecoverable_refresh_error("invalid_token"));
    assert!(!is_unrecoverable_refresh_error(
        "temporary upstream failure"
    ));
}
