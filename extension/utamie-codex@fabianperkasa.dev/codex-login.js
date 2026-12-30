import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AUTH_ISSUER, CLIENT_ID} from './constants.js';
import {generateOAuthState, identityFromAccessToken} from './auth.js';

// The login that Codex itself uses, in ~/.codex/auth.json. T3 Code watches that
// file, so replacing it is all it takes to change the account there.
//
// A "login" here is the whole text of that file. It is kept as it is, because
// Codex may add things to it that Utamie knows nothing about.
const LOGIN_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.codex', 'auth.json']);
const ATTEMPTS = 3;

// Whose login it is, in the form of identityFromAccessToken().key. Null for an
// API key and for anything that can't be read.
export function loginKey(text) {
    return identityFromAccessToken(loginTokens(text)?.accessToken).key;
}

export function loginTokens(text) {
    try {
        const {access_token: accessToken, refresh_token: refreshToken} = JSON.parse(text).tokens;
        return accessToken && refreshToken ? {accessToken, refreshToken} : null;
    } catch (_error) {
        return null;
    }
}

// Makes a login from the tokens of a browser login.
export function newLogin({accessToken, refreshToken, idToken}, now = new Date()) {
    if (!idToken)
        throw new Error('The login is missing details that Codex needs');

    return JSON.stringify({
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
            id_token: idToken,
            access_token: accessToken,
            refresh_token: refreshToken,
            oauth_provenance: {issuer: AUTH_ISSUER, client_id: CLIENT_ID},
            login_owner_id: generateOAuthState(),
            account_id: identityFromAccessToken(accessToken).accountId,
        },
        last_refresh: now.toISOString(),
    }, null, 2);
}

export function renewLogin(text, {accessToken, refreshToken, idToken}, now = new Date()) {
    const login = JSON.parse(text);
    login.tokens.access_token = accessToken;
    login.tokens.refresh_token = refreshToken;
    login.tokens.id_token = idToken ?? login.tokens.id_token;
    login.last_refresh = now.toISOString();
    return JSON.stringify(login, null, 2);
}

// Returns {text, key, version}, all null when Codex is logged out.
export function readLogin(path = LOGIN_PATH) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, result) => {
            try {
                const [, bytes, version] = file.load_contents_finish(result);
                const text = new TextDecoder().decode(bytes);
                resolve({text, key: loginKey(text), version});
            } catch (error) {
                if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    resolve({text: null, key: null, version: null});
                else
                    reject(error);
            }
        });
    });
}

// Puts a login in place. The one that was there goes to "keep" first, because
// Codex renews its login now and then, and only the newest one still works.
export async function replaceLogin(text, keep, path = LOGIN_PATH) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const current = await readLogin(path);
        if (current.key === loginKey(text))
            return;
        if (current.text && !current.key)
            throw new Error('Codex is not using a ChatGPT login, for example because it has an API key. Log out of Codex first.');
        if (current.key)
            await keep(current.key, current.text);
        if (await write(path, text, current.version))
            return;
    }
    throw new Error('Codex was changing its login at the same time. Try again.');
}

// Returns false when the file is no longer the version that was read.
function write(path, text, version) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).replace_contents_bytes_async(
            new GLib.Bytes(new TextEncoder().encode(text)), version, false, Gio.FileCreateFlags.PRIVATE, null,
            (file, result) => {
                try {
                    file.replace_contents_finish(result);
                    resolve(true);
                } catch (error) {
                    if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
                        resolve(false);
                    else
                        reject(error);
                }
            });
    });
}
