use serde::Deserialize;
use std::fmt;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::codex::auth::{
    CLIENT_ID, REDIRECT_URI, SCOPE, TOKEN_URL, build_authorize_url, extract_callback_code,
    generate_pkce_pair,
};
use crate::codex::token::{CodexTokenSet, KeyringTokenStore, is_unrecoverable_refresh_error};
use crate::codex::usage::{CodexLimitSnapshot, parse_usage_snapshot};

const USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const CALLBACK_HOST: &str = "127.0.0.1:1455";
const LOGIN_TIMEOUT_SECONDS: u64 = 180;

#[derive(Debug, Clone)]
pub enum CodexClientEvent {
    OpenBrowser(String),
    Status(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodexClientError {
    ReconnectRequired(String),
    Storage(String),
    Network(String),
    OAuth(String),
    Parse(String),
    Callback(String),
    Unauthorized(String),
}

impl fmt::Display for CodexClientError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ReconnectRequired(message)
            | Self::Storage(message)
            | Self::Network(message)
            | Self::OAuth(message)
            | Self::Parse(message)
            | Self::Callback(message)
            | Self::Unauthorized(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for CodexClientError {}

#[derive(Debug, Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

pub fn login_and_fetch_usage<F>(mut emit: F) -> Result<CodexLimitSnapshot, CodexClientError>
where
    F: FnMut(CodexClientEvent),
{
    emit(CodexClientEvent::Status(
        "Waiting for Codex browser login".to_string(),
    ));

    let listener = TcpListener::bind(CALLBACK_HOST).map_err(|err| {
        CodexClientError::Callback(format!(
            "Could not listen on {CALLBACK_HOST} for Codex login: {err}"
        ))
    })?;
    listener.set_nonblocking(true).map_err(|err| {
        CodexClientError::Callback(format!("Could not prepare callback listener: {err}"))
    })?;

    let state = generate_oauth_state();
    let pkce = generate_pkce_pair();
    let authorize_url = build_authorize_url(&state, &pkce.challenge);

    emit(CodexClientEvent::OpenBrowser(authorize_url));

    let code = wait_for_callback(listener, &state)?;
    emit(CodexClientEvent::Status(
        "Exchanging Codex login code".to_string(),
    ));

    let tokens = exchange_code_for_tokens(&code, &pkce.verifier)?;
    KeyringTokenStore::save(&tokens).map_err(CodexClientError::Storage)?;

    emit(CodexClientEvent::Status("Fetching Codex limit".to_string()));
    request_usage(&tokens.access_token)
}

pub fn fetch_saved_usage() -> Result<CodexLimitSnapshot, CodexClientError> {
    let mut tokens = KeyringTokenStore::load()
        .map_err(CodexClientError::Storage)?
        .ok_or_else(|| CodexClientError::ReconnectRequired("Codex is not connected".to_string()))?;

    if tokens.is_expired_at(now_epoch_seconds()) {
        tokens = refresh_tokens(&tokens)?;
        KeyringTokenStore::save(&tokens).map_err(CodexClientError::Storage)?;
    }

    match request_usage(&tokens.access_token) {
        Ok(snapshot) => Ok(snapshot),
        Err(CodexClientError::Unauthorized(_)) => {
            let refreshed = refresh_tokens(&tokens)?;
            KeyringTokenStore::save(&refreshed).map_err(CodexClientError::Storage)?;
            request_usage(&refreshed.access_token)
        }
        Err(err) => Err(err),
    }
}

pub fn logout_codex() -> Result<(), CodexClientError> {
    KeyringTokenStore::delete().map_err(CodexClientError::Storage)
}

pub fn parse_token_response(
    json: &str,
    now_epoch_seconds: u64,
    previous_refresh_token: Option<&str>,
) -> Result<CodexTokenSet, String> {
    let response: OAuthTokenResponse = serde_json::from_str(json)
        .map_err(|err| format!("Failed to parse OAuth token JSON: {err}"))?;
    let refresh_token = response
        .refresh_token
        .or_else(|| previous_refresh_token.map(ToOwned::to_owned))
        .ok_or("OAuth response did not include a refresh token")?;

    Ok(CodexTokenSet {
        access_token: response.access_token,
        refresh_token,
        expires_at_epoch_seconds: now_epoch_seconds + response.expires_in.unwrap_or(3600),
        account_id: None,
        email: None,
        plan_type: None,
    })
}

fn exchange_code_for_tokens(
    code: &str,
    code_verifier: &str,
) -> Result<CodexTokenSet, CodexClientError> {
    let form = [
        ("grant_type", "authorization_code"),
        ("client_id", CLIENT_ID),
        ("code", code),
        ("redirect_uri", REDIRECT_URI),
        ("code_verifier", code_verifier),
    ];

    let body = post_token_form(&form)?;
    parse_token_response(&body, now_epoch_seconds(), None).map_err(CodexClientError::OAuth)
}

fn refresh_tokens(tokens: &CodexTokenSet) -> Result<CodexTokenSet, CodexClientError> {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", tokens.refresh_token.as_str()),
        ("client_id", CLIENT_ID),
        ("scope", SCOPE),
    ];

    match post_token_form(&form) {
        Ok(body) => parse_token_response(&body, now_epoch_seconds(), Some(&tokens.refresh_token))
            .map_err(CodexClientError::OAuth),
        Err(CodexClientError::OAuth(message)) if is_unrecoverable_refresh_error(&message) => {
            let _ = KeyringTokenStore::delete();
            Err(CodexClientError::ReconnectRequired(
                "Codex login expired. Reconnect Codex to refresh limits.".to_string(),
            ))
        }
        Err(err) => Err(err),
    }
}

fn post_token_form(form: &[(&str, &str)]) -> Result<String, CodexClientError> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|err| CodexClientError::Network(format!("Failed to build HTTP client: {err}")))?;
    let response = client
        .post(TOKEN_URL)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .map_err(|err| CodexClientError::Network(format!("Token request failed: {err}")))?;
    let status = response.status();
    let body = response.text().map_err(|err| {
        CodexClientError::Network(format!("Token response could not be read: {err}"))
    })?;

    if status.is_success() {
        Ok(body)
    } else {
        Err(CodexClientError::OAuth(format!(
            "Codex token request failed with status {status}: {body}"
        )))
    }
}

fn request_usage(access_token: &str) -> Result<CodexLimitSnapshot, CodexClientError> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|err| CodexClientError::Network(format!("Failed to build HTTP client: {err}")))?;
    let response = client
        .get(USAGE_URL)
        .bearer_auth(access_token)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .map_err(|err| CodexClientError::Network(format!("Codex usage request failed: {err}")))?;
    let status = response.status();
    let body = response.text().map_err(|err| {
        CodexClientError::Network(format!("Codex usage response could not be read: {err}"))
    })?;

    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(CodexClientError::Unauthorized(
            "Codex credentials were rejected".to_string(),
        ));
    }

    if !status.is_success() {
        return Err(CodexClientError::Network(format!(
            "Codex usage request failed with status {status}"
        )));
    }

    parse_usage_snapshot(&body).map_err(CodexClientError::Parse)
}

fn wait_for_callback(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String, CodexClientError> {
    let deadline = Instant::now() + Duration::from_secs(LOGIN_TIMEOUT_SECONDS);

    while Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0_u8; 4096];
                let bytes_read = stream.read(&mut buffer).map_err(|err| {
                    CodexClientError::Callback(format!("Could not read callback: {err}"))
                })?;
                let request = String::from_utf8_lossy(&buffer[..bytes_read]);
                let request_line = request.lines().next().unwrap_or_default();

                match extract_callback_code(request_line, expected_state) {
                    Ok(code) => {
                        let _ = write_callback_response(&mut stream, true);
                        return Ok(code);
                    }
                    Err(err) if err.contains("path is not supported") => {
                        let _ = write_callback_response(&mut stream, false);
                    }
                    Err(err) => {
                        let _ = write_callback_response(&mut stream, false);
                        return Err(CodexClientError::Callback(err));
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(err) => {
                return Err(CodexClientError::Callback(format!(
                    "Could not accept Codex login callback: {err}"
                )));
            }
        }
    }

    Err(CodexClientError::Callback(
        "Timed out waiting for Codex browser login".to_string(),
    ))
}

fn write_callback_response(stream: &mut impl Write, success: bool) -> std::io::Result<()> {
    let body = if success {
        "Codex login complete. You can return to Utamie."
    } else {
        "Codex login could not be completed. Return to Utamie and try again."
    };

    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    )
}

fn generate_oauth_state() -> String {
    generate_pkce_pair().verifier
}

fn now_epoch_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
