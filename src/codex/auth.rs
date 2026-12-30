use base64::Engine;
use rand::{Rng, distributions::Alphanumeric};
use sha2::{Digest, Sha256};
use url::Url;

pub const CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
pub const AUTHORIZE_URL: &str = "https://auth.openai.com/oauth/authorize";
pub const TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
pub const REDIRECT_URI: &str = "http://localhost:1455/auth/callback";
pub const SCOPE: &str = "openid profile email offline_access";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

pub fn generate_pkce_pair() -> PkcePair {
    let verifier: String = rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(64)
        .map(char::from)
        .collect();
    let challenge = code_challenge_for_verifier(&verifier);

    PkcePair {
        verifier,
        challenge,
    }
}

pub fn code_challenge_for_verifier(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

pub fn build_authorize_url(state: &str, code_challenge: &str) -> String {
    let mut url = Url::parse(AUTHORIZE_URL).expect("Codex authorize URL is valid");

    url.query_pairs_mut()
        .append_pair("client_id", CLIENT_ID)
        .append_pair("redirect_uri", REDIRECT_URI)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPE)
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state)
        .append_pair("id_token_add_organizations", "true")
        .append_pair("codex_cli_simplified_flow", "true")
        .append_pair("originator", "codex_cli_rs");

    url.into()
}

pub fn extract_callback_code(request_line: &str, expected_state: &str) -> Result<String, String> {
    let path = request_line
        .split_whitespace()
        .nth(1)
        .ok_or("OAuth callback request did not contain a path")?;
    let callback_url = Url::parse(&format!("http://localhost{path}"))
        .map_err(|err| format!("OAuth callback URL was invalid: {err}"))?;

    match callback_url.path() {
        "/auth/callback" | "/callback" => {}
        _ => return Err("OAuth callback path is not supported".to_string()),
    }

    let mut code = None;
    let mut state = None;

    for (key, value) in callback_url.query_pairs() {
        match key.as_ref() {
            "code" => code = Some(value.into_owned()),
            "state" => state = Some(value.into_owned()),
            _ => {}
        }
    }

    if state.as_deref() != Some(expected_state) {
        return Err("OAuth callback state did not match".to_string());
    }

    code.ok_or_else(|| "OAuth callback did not include a code".to_string())
}
