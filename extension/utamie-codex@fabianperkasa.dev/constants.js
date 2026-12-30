export const UUID = 'utamie-codex@fabianperkasa.dev';
export const EXTENSION_NAME = 'Utamie Codex';

export const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const AUTH_ISSUER = 'https://auth.openai.com';
export const AUTHORIZE_URL = `${AUTH_ISSUER}/oauth/authorize`;
export const TOKEN_URL = `${AUTH_ISSUER}/oauth/token`;
export const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
export const REDIRECT_URI = 'http://localhost:1455/auth/callback';
export const SCOPE = 'openid profile email offline_access';
// What Codex asks for when it logs in by itself.
export const CODEX_SCOPE = `${SCOPE} api.connectors.read api.connectors.invoke`;
export const CALLBACK_PORT = 1455;
export const REFRESH_INTERVAL_SECONDS = 60;

export const KEYRING_SERVICE = 'com.fabianperkasa.Utamie.Codex';
export const KEYRING_USER = 'default';
export const KEYRING_TARGET = 'default';
export const KEYRING_APPLICATION = 'rust-keyring';
export const EXTRA_ACCOUNT_APPLICATION = 'utamie-extension';
export const CODEX_LOGIN_APPLICATION = 'utamie-codex-login';
