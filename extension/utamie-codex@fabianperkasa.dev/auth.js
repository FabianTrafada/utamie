import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    AUTHORIZE_URL,
    CLIENT_ID,
    CALLBACK_PORT,
    REDIRECT_URI,
    SCOPE,
} from './constants.js';

const EXPIRY_SAFETY_MARGIN_SECONDS = 60;
const PKCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

export function parseTokenResponse(json, nowEpochSeconds, previousRefreshToken = null) {
    const response = typeof json === 'string' ? JSON.parse(json) : json;
    const refreshToken = response.refresh_token ?? previousRefreshToken;

    if (!response.access_token)
        throw new Error('OAuth response did not include an access token');
    if (!refreshToken)
        throw new Error('OAuth response did not include a refresh token');

    return {
        accessToken: response.access_token,
        refreshToken,
        idToken: response.id_token ?? null,
        expiresAtEpochSeconds: nowEpochSeconds + (response.expires_in ?? 3600),
        accountId: null,
        email: null,
        planType: null,
    };
}

// Reads who a token belongs to. The token is only decoded, not verified, so use
// this for labels and for telling accounts apart, never for trust decisions.
export function identityFromAccessToken(accessToken) {
    let claims = null;
    try {
        const payload = accessToken.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
        const padded = payload.padEnd(Math.ceil(payload.length / 4) * 4, '=');
        claims = JSON.parse(new TextDecoder('utf-8').decode(GLib.base64_decode(padded)));
    } catch (_error) {
        return {key: null, email: null, accountId: null, expiresAt: null};
    }

    const auth = claims?.['https://api.openai.com/auth'] ?? {};
    const email = claims?.['https://api.openai.com/profile']?.email ?? claims?.email ?? null;
    const accountId = auth.chatgpt_account_id ?? null;
    const user = auth.chatgpt_user_id ?? auth.user_id ?? email ?? claims?.sub ?? null;

    return {
        // One person can have several workspaces, each with its own limits.
        key: user || accountId ? `${user ?? ''}|${accountId ?? ''}` : null,
        email,
        accountId,
        expiresAt: claims?.exp ?? null,
    };
}

export function isTokenExpired(tokens, nowEpochSeconds = nowEpoch()) {
    return nowEpochSeconds + EXPIRY_SAFETY_MARGIN_SECONDS >= tokens.expiresAtEpochSeconds;
}

export function isUnrecoverableRefreshError(message) {
    return [
        'refresh_token_reused',
        'invalid_grant',
        'token_expired',
        'invalid_token',
    ].some(needle => String(message).includes(needle));
}

export function generatePkcePair() {
    const verifier = Array.from({length: 64}, () => {
        const index = GLib.random_int_range(0, PKCE_CHARS.length);
        return PKCE_CHARS[index];
    }).join('');

    return {
        verifier,
        challenge: codeChallengeForVerifier(verifier),
    };
}

export function codeChallengeForVerifier(verifier) {
    const hexDigest = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, verifier, -1);
    const bytes = hexToBytes(hexDigest);

    return GLib.base64_encode(bytes)
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/u, '');
}

export function buildAuthorizeUrl(state, codeChallenge, {forceLogin = false, scope = SCOPE, email = null} = {}) {
    const params = {
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        id_token_add_organizations: 'true',
        codex_cli_simplified_flow: 'true',
        originator: 'codex_cli_rs',
    };
    // Without this the browser may silently reuse the account it is signed in to.
    if (forceLogin)
        params.prompt = 'login';
    if (email)
        params.login_hint = email;

    return `${AUTHORIZE_URL}?${formEncode(params)}`;
}

export function extractCallbackCode(requestLine, expectedState) {
    const path = requestLine.split(/\s+/u)[1];
    if (!path)
        throw new Error('OAuth callback request did not contain a path');

    const [rawPath, rawQuery = ''] = path.split('?', 2);
    if (rawPath !== '/auth/callback' && rawPath !== '/callback')
        throw new Error('OAuth callback path is not supported');

    const query = parseQuery(rawQuery);
    if (query.state !== expectedState)
        throw new Error('OAuth callback state did not match');
    if (!query.code)
        throw new Error('OAuth callback did not include a code');

    return query.code;
}

export function generateOAuthState() {
    return GLib.uuid_string_random().replaceAll('-', '');
}

export function waitForCallbackCode(expectedState, timeoutSeconds = 180) {
    const listener = new Gio.SocketListener();

    listener.add_inet_port(CALLBACK_PORT, null);

    return new Promise((resolve, reject) => {
        let completed = false;
        let timeoutId = 0;

        const finish = (callback) => {
            if (completed)
                return;

            completed = true;
            if (timeoutId)
                GLib.source_remove(timeoutId);
            listener.close();
            callback();
        };

        timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, timeoutSeconds, () => {
            finish(() => reject(new Error('Timed out waiting for Codex browser login')));
            return GLib.SOURCE_REMOVE;
        });

        listener.accept_async(null, (_source, result) => {
            let connection = null;

            try {
                const accepted = listener.accept_finish(result);
                connection = Array.isArray(accepted) ? accepted[0] : accepted;
                const requestLine = readRequestLine(connection);
                const code = extractCallbackCode(requestLine, expectedState);

                writeCallbackResponse(connection, true);
                finish(() => resolve(code));
            } catch (error) {
                if (connection) {
                    try {
                        writeCallbackResponse(connection, false);
                    } catch (_ignored) {
                        // The original error is more useful than a failed error response.
                    }
                } else {
                    try {
                        const accepted = listener.accept_finish(result);
                        connection = Array.isArray(accepted) ? accepted[0] : accepted;
                        writeCallbackResponse(connection, false);
                    } catch (_ignored) {
                        // The original error is more useful than a failed error response.
                    }
                }
                finish(() => reject(error));
            }
        });
    });
}

export function nowEpoch() {
    return Math.floor(Date.now() / 1000);
}

export function formEncode(params) {
    return Object.entries(params)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
        .join('&');
}

function parseQuery(rawQuery) {
    const result = {};
    if (!rawQuery)
        return result;

    for (const pair of rawQuery.split('&')) {
        const [key, value = ''] = pair.split('=', 2);
        result[decodeURIComponent(key)] = decodeURIComponent(value.replaceAll('+', ' '));
    }

    return result;
}

function hexToBytes(hex) {
    const bytes = new Uint8Array(hex.length / 2);

    for (let index = 0; index < bytes.length; index += 1)
        bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);

    return bytes;
}

function readRequestLine(connection) {
    const stream = new Gio.DataInputStream({
        base_stream: connection.get_input_stream(),
    });
    const [line] = stream.read_line_utf8(null);

    if (!line)
        throw new Error('OAuth callback request did not contain a request line');

    return line.trim();
}

function writeCallbackResponse(connection, success) {
    const body = success
        ? 'Codex login complete. You can return to GNOME Shell.'
        : 'Codex login could not be completed. Return to GNOME Shell and try again.';
    const response =
        'HTTP/1.1 200 OK\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${new TextEncoder().encode(body).length}\r\n` +
        'Connection: close\r\n' +
        '\r\n' +
        body;

    connection.get_output_stream().write_all(new TextEncoder().encode(response), null);
    connection.close(null);
}
