import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {
    CODEX_SCOPE,
    TOKEN_URL,
    USAGE_URL,
    CLIENT_ID,
    REDIRECT_URI,
    SCOPE,
} from './constants.js';
import {
    buildAuthorizeUrl,
    formEncode,
    generateOAuthState,
    generatePkcePair,
    identityFromAccessToken,
    isTokenExpired,
    isUnrecoverableRefreshError,
    nowEpoch,
    parseTokenResponse,
    waitForCallbackCode,
} from './auth.js';
import {loginTokens, newLogin, readLogin, renewLogin, replaceLogin} from './codex-login.js';
import {
    PRIMARY_ACCOUNT_ID,
    deleteCodexLogin,
    deleteTokens,
    listCodexLogins,
    loadAccounts,
    loadCodexLogin,
    newAccountId,
    saveCodexLogin,
    saveTokens,
} from './storage.js';
import {parseUsageSnapshot} from './usage.js';

const session = new Soup.Session();

// Refresh tokens the server has rejected for good. Retrying them every minute
// would be pointless; logging in again replaces them.
const rejectedRefreshTokens = new Set();

// Runs the browser login and returns tokens without saving them.
export async function loginCodex(options) {
    const state = generateOAuthState();
    const pkce = generatePkcePair();
    const authorizeUrl = buildAuthorizeUrl(state, pkce.challenge, options);
    const callbackPromise = waitForCallbackCode(state);

    Gio.AppInfo.launch_default_for_uri(authorizeUrl, null);

    return exchangeCodeForTokens(await callbackPromise, pkce.verifier);
}

// Saves a login. Logging in to a known account renews it instead of adding it twice.
export async function saveAccount(tokens) {
    const accounts = await loadAccounts();
    const {key} = identityFromAccessToken(tokens.accessToken);
    const known = key && accounts.find(account =>
        identityFromAccessToken(account.tokens.accessToken).key === key);
    const primaryTaken = accounts.some(account => account.id === PRIMARY_ACCOUNT_ID);
    const id = known ? known.id : primaryTaken ? newAccountId() : PRIMARY_ACCOUNT_ID;

    await saveTokens(tokens, id);
    return {id, added: !known};
}

export async function removeAccount(id) {
    const account = (await loadAccounts()).find(other => other.id === id);
    await deleteTokens(id);
    const {key} = identityFromAccessToken(account?.tokens.accessToken);
    if (key)
        await deleteCodexLogin(key);
}

// Which account Codex uses now, and for which accounts a login is kept. Keeps the
// current one too, so an account the user logs in to with Codex or T3 Code itself
// never needs another login here.
let keptVersion = null;
export async function checkCodexLogin(knownKeys) {
    const {text, key, version} = await readLogin();
    if (knownKeys.includes(key) && version !== keptVersion) {
        await saveCodexLogin(key, text);
        keptVersion = version;
    }
    return {key, kept: await listCodexLogins()};
}

// Returns a login for Codex that works, or null when the user has to log in.
export async function findCodexLogin(key) {
    const login = await loadCodexLogin(key);
    const tokens = login && loginTokens(login);
    if (!tokens)
        return null;

    const {expiresAt} = identityFromAccessToken(tokens.accessToken);
    try {
        if (!isTokenExpired({expiresAtEpochSeconds: expiresAt ?? Infinity})) {
            await fetchUsageWithToken(tokens);
            return login;
        }
    } catch (error) {
        // Without a connection there is nothing to find out. Most likely it works.
        if (error.code !== 'unauthorized')
            return login;
    }

    try {
        // Codex isn't using this login, so renewing it here can't get in its way.
        // Without a scope it keeps the permissions it has.
        const renewed = renewLogin(login, await refreshTokens(tokens, {}));
        await saveCodexLogin(key, renewed);
        return renewed;
    } catch (error) {
        if (error.code !== 'reconnect_required')
            throw error;
        await deleteCodexLogin(key);
        return null;
    }
}

// Lets the user log in to an account in the browser, for Codex to use.
export async function loginForCodex({usageKey, email}) {
    const tokens = await loginCodex({forceLogin: true, scope: CODEX_SCOPE, email});
    const loggedIn = identityFromAccessToken(tokens.accessToken);
    if (loggedIn.key !== usageKey)
        throw new Error(`You logged in as ${loggedIn.email ?? 'another account'}. Try again with ${email}.`);
    return newLogin(tokens);
}

export function useCodexLogin(login) {
    return replaceLogin(login, saveCodexLogin);
}

// Returns every account. One that fails carries its own error, so it can't hide
// the limits of the others.
export async function fetchAccounts() {
    const accounts = await loadAccounts();

    return Promise.all(accounts.map(async ({id, tokens}) => {
        const {key, email} = identityFromAccessToken(tokens.accessToken);
        const account = {id, usageKey: key, email: email ?? tokens.email, snapshot: null, error: null, needsLogin: false};

        try {
            account.snapshot = await fetchAccountUsage(id, tokens);
            account.email = account.snapshot.email ?? account.email;
        } catch (error) {
            account.error = error.message;
            account.needsLogin = error.code === 'reconnect_required';
        }

        return account;
    }));
}

async function fetchAccountUsage(id, savedTokens) {
    let tokens = savedTokens;
    if (isTokenExpired(tokens)) {
        tokens = await refreshTokens(tokens);
        await saveTokens(tokens, id);
    }

    try {
        return await fetchUsageWithToken(tokens);
    } catch (error) {
        if (error.code !== 'unauthorized')
            throw error;

        const refreshed = await refreshTokens(tokens);
        await saveTokens(refreshed, id);
        return fetchUsageWithToken(refreshed);
    }
}

async function exchangeCodeForTokens(code, codeVerifier) {
    const body = await postTokenForm({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: codeVerifier,
    });

    return parseTokenResponse(body, nowEpoch(), null);
}

async function refreshTokens(tokens, form = {scope: SCOPE}) {
    if (rejectedRefreshTokens.has(tokens.refreshToken))
        throw reconnectRequired('Login expired');

    try {
        const body = await postTokenForm({
            grant_type: 'refresh_token',
            refresh_token: tokens.refreshToken,
            client_id: CLIENT_ID,
            ...form,
        });

        return parseTokenResponse(body, nowEpoch(), tokens.refreshToken);
    } catch (error) {
        if (error.status === Soup.Status.UNAUTHORIZED || isUnrecoverableRefreshError(error.message)) {
            rejectedRefreshTokens.add(tokens.refreshToken);
            throw reconnectRequired('Login expired');
        }

        throw error;
    }
}

async function fetchUsageWithToken(tokens) {
    const message = Soup.Message.new('GET', USAGE_URL);
    message.request_headers.append('Accept', 'application/json');
    message.request_headers.append('Authorization', `Bearer ${tokens.accessToken}`);
    const {accountId} = identityFromAccessToken(tokens.accessToken);
    if (accountId)
        message.request_headers.append('ChatGPT-Account-Id', accountId);

    const body = await sendMessage(message);
    return parseUsageSnapshot(body);
}

async function postTokenForm(form) {
    const message = Soup.Message.new('POST', TOKEN_URL);
    message.request_headers.append('Accept', 'application/json');
    message.set_request_body_from_bytes(
        'application/x-www-form-urlencoded',
        new GLib.Bytes(new TextEncoder().encode(formEncode(form))),
    );

    return sendMessage(message);
}

function sendMessage(message) {
    return new Promise((resolve, reject) => {
        session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (_session, result) => {
            try {
                const bytes = session.send_and_read_finish(result);
                const body = new TextDecoder('utf-8').decode(bytes.get_data());
                const status = message.status_code;

                if (status === Soup.Status.UNAUTHORIZED || status === Soup.Status.FORBIDDEN) {
                    const error = new Error('Codex credentials were rejected');
                    error.code = 'unauthorized';
                    error.status = status;
                    reject(error);
                    return;
                }

                if (status < 200 || status >= 300) {
                    reject(new Error(`Codex request failed with status ${status}: ${body}`));
                    return;
                }

                resolve(body);
            } catch (error) {
                reject(error);
            }
        });
    });
}

function reconnectRequired(message) {
    const error = new Error(message);
    error.code = 'reconnect_required';
    return error;
}

