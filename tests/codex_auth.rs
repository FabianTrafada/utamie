use utamie::codex::auth::{
    build_authorize_url, code_challenge_for_verifier, extract_callback_code,
};

#[test]
fn builds_codex_oauth_authorize_url_with_required_params() {
    let url = build_authorize_url("state-123", "challenge-456");

    assert!(url.starts_with("https://auth.openai.com/oauth/authorize?"));
    assert!(url.contains("client_id=app_EMoamEEZ73f0CkXaXp7hrann"));
    assert!(url.contains("redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback"));
    assert!(url.contains("response_type=code"));
    assert!(url.contains("scope=openid+profile+email+offline_access"));
    assert!(url.contains("code_challenge=challenge-456"));
    assert!(url.contains("code_challenge_method=S256"));
    assert!(url.contains("state=state-123"));
    assert!(url.contains("id_token_add_organizations=true"));
    assert!(url.contains("codex_cli_simplified_flow=true"));
    assert!(url.contains("originator=codex_cli_rs"));
}

#[test]
fn derives_pkce_s256_code_challenge() {
    let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

    let challenge = code_challenge_for_verifier(verifier);

    assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
}

#[test]
fn extracts_callback_code_only_when_state_matches() {
    let request_line = "GET /auth/callback?code=abc123&state=state-123 HTTP/1.1";

    let code = extract_callback_code(request_line, "state-123").expect("state should match");

    assert_eq!(code, "abc123");
    assert!(extract_callback_code(request_line, "wrong-state").is_err());
}
