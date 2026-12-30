import GLib from 'gi://GLib';

import {
    LEGACY_TOKEN_SCHEMA_NAME,
    TOKEN_ATTRIBUTES,
    TOKEN_SCHEMA_NAME,
} from '../storage.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

assertEqual(
    TOKEN_SCHEMA_NAME,
    'com.fabianperkasa.Utamie.Codex',
    'extension should store Codex tokens with the canonical Utamie schema',
);
assertEqual(
    LEGACY_TOKEN_SCHEMA_NAME,
    'org.freedesktop.Secret.Generic',
    'extension should still read and clear the old generic schema',
);
assertEqual(
    TOKEN_ATTRIBUTES.service,
    'com.fabianperkasa.Utamie.Codex',
    'service attribute should match Rust keyring entry',
);
assertEqual(TOKEN_ATTRIBUTES.username, 'default', 'username attribute should match Rust keyring entry');
assertEqual(TOKEN_ATTRIBUTES.target, 'default', 'target attribute should match Rust keyring entry');
assertEqual(TOKEN_ATTRIBUTES.application, 'rust-keyring', 'application attribute should match keyring-rs');

const [, raw] = GLib.file_get_contents('extension/utamie-codex@fabianperkasa.dev/storage.js');
const source = new TextDecoder('utf-8').decode(raw);

assertEqual(
    source.includes('secretLookup(TOKEN_SCHEMA)') && source.includes('secretLookup(LEGACY_TOKEN_SCHEMA)'),
    true,
    'extension should read canonical tokens before falling back to legacy generic tokens',
);
assertEqual(
    source.includes('secretClear(LEGACY_TOKEN_SCHEMA)'),
    true,
    'extension should clear the old generic token entry after saving canonical tokens',
);
