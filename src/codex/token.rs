use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const EXPIRY_SAFETY_MARGIN_SECONDS: u64 = 60;
const KEYRING_SERVICE: &str = "com.fabianperkasa.Utamie.Codex";
const KEYRING_USER: &str = "default";
const KEYRING_TARGET: &str = "default";
const KEYRING_APPLICATION: &str = "rust-keyring";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CodexTokenSet {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at_epoch_seconds: u64,
    pub account_id: Option<String>,
    pub email: Option<String>,
    pub plan_type: Option<String>,
}

impl CodexTokenSet {
    pub fn is_expired_at(&self, now_epoch_seconds: u64) -> bool {
        now_epoch_seconds + EXPIRY_SAFETY_MARGIN_SECONDS >= self.expires_at_epoch_seconds
    }
}

pub fn is_unrecoverable_refresh_error(message: &str) -> bool {
    [
        "refresh_token_reused",
        "invalid_grant",
        "token_expired",
        "invalid_token",
    ]
    .iter()
    .any(|needle| message.contains(needle))
}

pub struct KeyringTokenStore;

impl KeyringTokenStore {
    pub fn load() -> Result<Option<CodexTokenSet>, String> {
        #[cfg(target_os = "linux")]
        {
            return linux_load_tokens();
        }

        #[cfg(not(target_os = "linux"))]
        {
        let entry = token_entry()?;

        match entry.get_password() {
            Ok(raw) => {
                let tokens = parse_stored_tokens(&raw)?;
                Ok(Some(tokens))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(keyring::Error::Ambiguous(credentials)) => load_from_duplicate_credentials(credentials),
            Err(err) => Err(format_keyring_error("read", &err)),
        }
        }
    }

    pub fn save(tokens: &CodexTokenSet) -> Result<(), String> {
        #[cfg(target_os = "linux")]
        {
            let raw = serde_json::to_string(tokens)
                .map_err(|err| format!("Failed to serialize Codex tokens: {err}"))?;
            return linux_save_raw_tokens(&raw);
        }

        #[cfg(not(target_os = "linux"))]
        {
        let entry = token_entry()?;
        let raw = serde_json::to_string(tokens)
            .map_err(|err| format!("Failed to serialize Codex tokens: {err}"))?;

        match entry.set_password(&raw) {
            Ok(()) => Ok(()),
            Err(keyring::Error::Ambiguous(credentials)) => {
                save_to_duplicate_credentials(credentials, &raw)
            }
            Err(err) => Err(format_keyring_error("save", &err)),
        }
        }
    }

    pub fn delete() -> Result<(), String> {
        #[cfg(target_os = "linux")]
        {
            return linux_delete_tokens();
        }

        #[cfg(not(target_os = "linux"))]
        {
        let entry = token_entry()?;

        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(keyring::Error::Ambiguous(credentials)) => {
                delete_duplicate_credentials(&credentials).map(|_| ())
            }
            Err(err) => Err(format_keyring_error("delete", &err)),
        }
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn token_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
        .map_err(|err| format!("Failed to open OS keyring for Codex tokens: {err}"))
}

fn parse_stored_tokens(raw: &str) -> Result<CodexTokenSet, String> {
    serde_json::from_str(raw).map_err(|err| format!("Stored Codex token data is invalid: {err}"))
}

#[cfg(not(target_os = "linux"))]
fn load_from_duplicate_credentials(
    credentials: Vec<Box<keyring::Credential>>,
) -> Result<Option<CodexTokenSet>, String> {
    let raw_values = read_duplicate_credentials(&credentials);
    let (selected_index, tokens) = choose_latest_valid_token_with_index(
        raw_values
            .iter()
            .map(|(index, raw)| (*index, raw.as_str())),
    )?;

    let _ = delete_duplicate_credentials_except(&credentials, selected_index);
    Ok(Some(tokens))
}

#[cfg(not(target_os = "linux"))]
fn save_to_duplicate_credentials(
    credentials: Vec<Box<keyring::Credential>>,
    raw: &str,
) -> Result<(), String> {
    if credentials.is_empty() {
        return Err(duplicate_entries_message(0));
    }

    let raw_values = read_duplicate_credentials(&credentials);
    let selected_index = choose_latest_valid_token_with_index(
        raw_values
            .iter()
            .map(|(index, raw)| (*index, raw.as_str())),
    )
    .map(|(index, _)| index)
    .unwrap_or(0);

    credentials[selected_index]
        .set_password(raw)
        .map_err(|err| format_keyring_error("save", &err))?;
    delete_duplicate_credentials_except(&credentials, selected_index)
}

#[cfg(not(target_os = "linux"))]
fn read_duplicate_credentials(credentials: &[Box<keyring::Credential>]) -> Vec<(usize, String)> {
    credentials
        .iter()
        .enumerate()
        .filter_map(|(index, credential)| credential.get_password().ok().map(|raw| (index, raw)))
        .collect()
}

#[cfg(target_os = "linux")]
fn linux_load_tokens() -> Result<Option<CodexTokenSet>, String> {
    let raw_values = linux_read_matching_raw_tokens()?;
    if raw_values.is_empty() {
        return Ok(None);
    }

    let (_, tokens) = choose_latest_valid_token_with_index(
        raw_values
            .iter()
            .enumerate()
            .map(|(index, raw)| (index, raw.as_str())),
    )?;

    if raw_values.len() > 1 {
        let raw = serde_json::to_string(&tokens)
            .map_err(|err| format!("Failed to serialize Codex tokens: {err}"))?;
        linux_save_raw_tokens(&raw)?;
    }

    Ok(Some(tokens))
}

#[cfg(target_os = "linux")]
fn linux_read_matching_raw_tokens() -> Result<Vec<String>, String> {
    use dbus_secret_service::{EncryptionType, SecretService};

    let ss = SecretService::connect(EncryptionType::Dh)
        .map_err(|err| format!("Failed to read Codex tokens from keyring: {err}"))?;
    let search = ss
        .search_items(search_token_attributes())
        .map_err(|err| format!("Failed to read Codex tokens from keyring: {err}"))?;
    let mut raw_values = Vec::new();

    for item in search.unlocked {
        if let Ok(secret) = item.get_secret() {
            if let Ok(raw) = String::from_utf8(secret) {
                raw_values.push(raw);
            }
        }
    }

    for item in search.locked {
        item.unlock()
            .map_err(|err| format!("Failed to read Codex tokens from keyring: {err}"))?;
        if let Ok(secret) = item.get_secret() {
            if let Ok(raw) = String::from_utf8(secret) {
                raw_values.push(raw);
            }
        }
    }

    Ok(raw_values)
}

#[cfg(target_os = "linux")]
fn linux_save_raw_tokens(raw: &str) -> Result<(), String> {
    use dbus_secret_service::{EncryptionType, SecretService};

    let ss = SecretService::connect(EncryptionType::Dh)
        .map_err(|err| format!("Failed to save Codex tokens to keyring: {err}"))?;
    linux_delete_matching_items(&ss, "save")?;

    let collection = ss
        .get_default_collection()
        .map_err(|err| format!("Failed to save Codex tokens to keyring: {err}"))?;
    collection
        .ensure_unlocked()
        .map_err(|err| format!("Failed to save Codex tokens to keyring: {err}"))?;
    collection
        .create_item(
            &token_label(),
            canonical_token_attributes(),
            raw.as_bytes(),
            true,
            "text/plain",
        )
        .map_err(|err| format!("Failed to save Codex tokens to keyring: {err}"))?;

    Ok(())
}

#[cfg(target_os = "linux")]
fn linux_delete_tokens() -> Result<(), String> {
    use dbus_secret_service::{EncryptionType, SecretService};

    let ss = SecretService::connect(EncryptionType::Dh)
        .map_err(|err| format!("Failed to delete Codex tokens from keyring: {err}"))?;
    linux_delete_matching_items(&ss, "delete")
}

#[cfg(target_os = "linux")]
fn linux_delete_matching_items(
    ss: &dbus_secret_service::SecretService,
    action: &str,
) -> Result<(), String> {
    let search = ss
        .search_items(search_token_attributes())
        .map_err(|err| format!("Failed to {action} Codex tokens from keyring: {err}"))?;

    for item in search.unlocked {
        item.delete()
            .map_err(|err| format!("Failed to {action} Codex tokens from keyring: {err}"))?;
    }

    for item in search.locked {
        item.unlock()
            .map_err(|err| format!("Failed to {action} Codex tokens from keyring: {err}"))?;
        item.delete()
            .map_err(|err| format!("Failed to {action} Codex tokens from keyring: {err}"))?;
    }

    Ok(())
}

fn search_token_attributes() -> HashMap<&'static str, &'static str> {
    HashMap::from([
        ("service", KEYRING_SERVICE),
        ("username", KEYRING_USER),
        ("target", KEYRING_TARGET),
    ])
}

fn canonical_token_attributes() -> HashMap<&'static str, &'static str> {
    HashMap::from([
        ("service", KEYRING_SERVICE),
        ("username", KEYRING_USER),
        ("target", KEYRING_TARGET),
        ("application", KEYRING_APPLICATION),
        ("xdg:schema", KEYRING_SERVICE),
    ])
}

fn token_label() -> String {
    format!("{KEYRING_USER}@{KEYRING_SERVICE}:{KEYRING_TARGET} (keyring v3.6.3)")
}

fn choose_latest_valid_token_with_index<'a, I>(
    raw_values: I,
) -> Result<(usize, CodexTokenSet), String>
where
    I: IntoIterator<Item = (usize, &'a str)>,
{
    let mut selected = None;

    for (index, raw) in raw_values {
        let Ok(tokens) = parse_stored_tokens(raw) else {
            continue;
        };

        if selected
            .as_ref()
            .is_none_or(|(_, current): &(usize, CodexTokenSet)| {
                tokens.expires_at_epoch_seconds >= current.expires_at_epoch_seconds
            })
        {
            selected = Some((index, tokens));
        }
    }

    selected.ok_or_else(|| {
        "Found duplicate Codex token entries, but none contained valid token data. Log out and log in again.".to_string()
    })
}

#[cfg(not(target_os = "linux"))]
fn delete_duplicate_credentials_except(
    credentials: &[Box<keyring::Credential>],
    selected_index: usize,
) -> Result<(), String> {
    for (index, credential) in credentials.iter().enumerate() {
        if index == selected_index {
            continue;
        }

        delete_credential(credential)?;
    }

    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn delete_duplicate_credentials(credentials: &[Box<keyring::Credential>]) -> Result<(), String> {
    for credential in credentials {
        delete_credential(credential)?;
    }

    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn delete_credential(credential: &Box<keyring::Credential>) -> Result<(), String> {
    match credential.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(format_keyring_error("delete", &err)),
    }
}

#[cfg(any(test, not(target_os = "linux")))]
fn format_keyring_error(action: &str, err: &keyring::Error) -> String {
    match err {
        keyring::Error::Ambiguous(credentials) => {
            format!("Failed to {action} Codex tokens from keyring: {}", duplicate_entries_message(credentials.len()))
        }
        _ => format!("Failed to {action} Codex tokens from keyring: {err}"),
    }
}

#[cfg(any(test, not(target_os = "linux")))]
fn duplicate_entries_message(count: usize) -> String {
    format!(
        "found {count} duplicate Codex token entries. Utamie will keep the newest valid token and clean up the rest."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_latest_valid_token_from_duplicate_keyring_entries() {
        let older = r#"{
            "access_token": "old-access",
            "refresh_token": "old-refresh",
            "expires_at_epoch_seconds": 1000
        }"#;
        let newer = r#"{
            "access_token": "new-access",
            "refresh_token": "new-refresh",
            "expires_at_epoch_seconds": 2000
        }"#;

        let (_, token) = choose_latest_valid_token_with_index(
            [older, "not json", newer]
                .iter()
                .enumerate()
                .map(|(index, raw)| (index, *raw)),
        )
        .expect("one valid token should be selected");

        assert_eq!(token.access_token, "new-access");
        assert_eq!(token.refresh_token, "new-refresh");
        assert_eq!(token.expires_at_epoch_seconds, 2000);
    }

    #[test]
    fn duplicate_keyring_error_message_does_not_dump_credentials() {
        let message = format_keyring_error("read", &keyring::Error::Ambiguous(Vec::new()));

        assert!(message.contains("duplicate Codex token entries"));
        assert!(!message.contains("SsCredential"));
        assert!(!message.contains("attributes"));
        assert!(!message.contains("refresh_token"));
    }
}
