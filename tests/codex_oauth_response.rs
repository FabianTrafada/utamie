use utamie::codex::client::parse_token_response;

#[test]
fn parses_oauth_token_response_with_expiry() {
    let json = r#"{
      "access_token": "access-new",
      "refresh_token": "refresh-new",
      "expires_in": 3600
    }"#;

    let tokens = parse_token_response(json, 1_000, None).expect("token response should parse");

    assert_eq!(tokens.access_token, "access-new");
    assert_eq!(tokens.refresh_token, "refresh-new");
    assert_eq!(tokens.expires_at_epoch_seconds, 4_600);
}

#[test]
fn keeps_existing_refresh_token_when_refresh_response_omits_rotation() {
    let json = r#"{
      "access_token": "access-new",
      "expires_in": 1800
    }"#;

    let tokens = parse_token_response(json, 1_000, Some("refresh-old"))
        .expect("token response should parse");

    assert_eq!(tokens.access_token, "access-new");
    assert_eq!(tokens.refresh_token, "refresh-old");
    assert_eq!(tokens.expires_at_epoch_seconds, 2_800);
}
