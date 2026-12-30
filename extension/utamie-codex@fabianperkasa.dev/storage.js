import Secret from 'gi://Secret?version=1';
import GLib from 'gi://GLib';

import {
    CODEX_LOGIN_APPLICATION,
    EXTRA_ACCOUNT_APPLICATION,
    KEYRING_APPLICATION,
    KEYRING_SERVICE,
    KEYRING_TARGET,
    KEYRING_USER,
} from './constants.js';

export const TOKEN_SCHEMA_NAME = KEYRING_SERVICE;
export const LEGACY_TOKEN_SCHEMA_NAME = 'org.freedesktop.Secret.Generic';

const TOKEN_SCHEMA = new Secret.Schema(TOKEN_SCHEMA_NAME, Secret.SchemaFlags.NONE, {
    service: Secret.SchemaAttributeType.STRING,
    username: Secret.SchemaAttributeType.STRING,
    target: Secret.SchemaAttributeType.STRING,
    application: Secret.SchemaAttributeType.STRING,
});
const LEGACY_TOKEN_SCHEMA = new Secret.Schema(LEGACY_TOKEN_SCHEMA_NAME, Secret.SchemaFlags.NONE, {
    service: Secret.SchemaAttributeType.STRING,
    username: Secret.SchemaAttributeType.STRING,
    target: Secret.SchemaAttributeType.STRING,
    application: Secret.SchemaAttributeType.STRING,
});

export const TOKEN_ATTRIBUTES = {
    service: KEYRING_SERVICE,
    username: KEYRING_USER,
    target: KEYRING_TARGET,
    application: KEYRING_APPLICATION,
};

// The account in this slot is shared with the Utamie desktop app. Every further
// account gets a keyring entry of its own, which the desktop app doesn't see.
export const PRIMARY_ACCOUNT_ID = KEYRING_USER;

export function accountAttributes(id) {
    if (id === PRIMARY_ACCOUNT_ID)
        return TOKEN_ATTRIBUTES;

    return {
        ...TOKEN_ATTRIBUTES,
        username: id,
        application: EXTRA_ACCOUNT_APPLICATION,
    };
}

export function newAccountId() {
    return `account-${GLib.uuid_string_random()}`;
}

// Returns [{id, tokens}], the shared account first and the rest oldest first.
export async function loadAccounts() {
    const primary = await loadTokens();
    const extras = await searchExtraAccounts();

    return [
        ...primary ? [{id: PRIMARY_ACCOUNT_ID, tokens: primary}] : [],
        ...extras,
    ];
}

export async function loadTokens() {
    const raw = await secretLookup(TOKEN_SCHEMA) ?? await secretLookup(LEGACY_TOKEN_SCHEMA);
    return raw ? parseStoredTokens(raw) : null;
}

function parseStoredTokens(raw) {
    const stored = JSON.parse(raw);
    return {
        accessToken: stored.access_token ?? stored.accessToken,
        refreshToken: stored.refresh_token ?? stored.refreshToken,
        expiresAtEpochSeconds: stored.expires_at_epoch_seconds ?? stored.expiresAtEpochSeconds,
        accountId: stored.account_id ?? stored.accountId ?? null,
        email: stored.email ?? null,
        planType: stored.plan_type ?? stored.planType ?? null,
    };
}

export function saveTokens(tokens, id = PRIMARY_ACCOUNT_ID) {
    const raw = JSON.stringify({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        expires_at_epoch_seconds: tokens.expiresAtEpochSeconds,
        account_id: tokens.accountId ?? null,
        email: tokens.email ?? null,
        plan_type: tokens.planType ?? null,
    });

    const label = id === PRIMARY_ACCOUNT_ID
        ? `${KEYRING_USER}@${KEYRING_SERVICE}:${KEYRING_TARGET} (keyring v3.6.3)`
        : 'Utamie Codex account';
    return secretStore(raw, accountAttributes(id), label).then(async result => {
        if (id === PRIMARY_ACCOUNT_ID)
            await secretClear(LEGACY_TOKEN_SCHEMA);
        return result;
    });
}

export async function deleteTokens(id = PRIMARY_ACCOUNT_ID) {
    if (id !== PRIMARY_ACCOUNT_ID) {
        await secretClear(TOKEN_SCHEMA, accountAttributes(id));
        return;
    }

    await secretClear(TOKEN_SCHEMA);
    await secretClear(LEGACY_TOKEN_SCHEMA);
}

// Logins for Codex itself, apart from the tokens above. See codex-login.js.
// They are stored per person and workspace, not per account id, so one that Codex
// used before the account was added here is found too.
export function loadCodexLogin(key) {
    return secretLookup(TOKEN_SCHEMA, codexLoginAttributes(key));
}

export function saveCodexLogin(key, login) {
    return secretStore(login, codexLoginAttributes(key), 'Codex login, kept by Utamie');
}

export function deleteCodexLogin(key) {
    return secretClear(TOKEN_SCHEMA, codexLoginAttributes(key));
}

// Returns the keys that have one.
export async function listCodexLogins() {
    const items = await secretSearch(CODEX_LOGIN_APPLICATION, Secret.SearchFlags.ALL);
    return items.map(item => item.get_attributes().username);
}

function codexLoginAttributes(key) {
    return {...TOKEN_ATTRIBUTES, username: key, application: CODEX_LOGIN_APPLICATION};
}

async function searchExtraAccounts() {
    const items = await secretSearch(EXTRA_ACCOUNT_APPLICATION,
        Secret.SearchFlags.ALL | Secret.SearchFlags.UNLOCK | Secret.SearchFlags.LOAD_SECRETS);
    return items
        .sort((a, b) => a.get_created() - b.get_created())
        .map(item => ({
            id: item.get_attributes().username,
            raw: item.get_secret()?.get_text(),
        }))
        .filter(({raw}) => raw)
        .map(({id, raw}) => ({id, tokens: parseStoredTokens(raw)}));
}

function secretSearch(application, flags) {
    const attributes = {service: KEYRING_SERVICE, application};
    return new Promise((resolve, reject) => {
        Secret.password_search(TOKEN_SCHEMA, attributes, flags, null, (_source, result) => {
            try {
                resolve(Secret.password_search_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function secretLookup(schema, attributes = TOKEN_ATTRIBUTES) {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(schema, attributes, null, (_source, result) => {
            try {
                resolve(Secret.password_lookup_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function secretStore(raw, attributes, label) {
    return new Promise((resolve, reject) => {
        Secret.password_store(
            TOKEN_SCHEMA,
            attributes,
            Secret.COLLECTION_DEFAULT,
            label,
            raw,
            null,
            (_source, result) => {
                try {
                    resolve(Secret.password_store_finish(result));
                } catch (error) {
                    reject(error);
                }
            },
        );
    });
}

function secretClear(schema, attributes = TOKEN_ATTRIBUTES) {
    return new Promise((resolve, reject) => {
        Secret.password_clear(schema, attributes, null, (_source, result) => {
            try {
                resolve(Secret.password_clear_finish(result));
            } catch (error) {
                reject(error);
            }
        });
    });
}
