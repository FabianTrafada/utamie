import GLib from 'gi://GLib';

import {
    parseTokenResponse,
    isTokenExpired,
    isUnrecoverableRefreshError,
    buildAuthorizeUrl,
    codeChallengeForVerifier,
    identityFromAccessToken,
} from '../auth.js';

function assertEqual(actual, expected, message) {
    if (actual !== expected)
        throw new Error(`${message}: expected ${expected}, got ${actual}`);
}

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const parsed = parseTokenResponse(
    JSON.stringify({
        access_token: 'access',
        refresh_token: 'refresh',
        expires_in: 3600,
    }),
    1000,
    null,
);

assertEqual(parsed.accessToken, 'access', 'access token should parse');
assertEqual(parsed.refreshToken, 'refresh', 'refresh token should parse');
assertEqual(parsed.expiresAtEpochSeconds, 4600, 'expiry should derive');

const refreshed = parseTokenResponse(
    JSON.stringify({
        access_token: 'new-access',
        expires_in: 60,
    }),
    1000,
    'old-refresh',
);

assertEqual(refreshed.refreshToken, 'old-refresh', 'refresh should preserve previous token');
assert(isTokenExpired({expiresAtEpochSeconds: 1059}, 1000), 'token should expire inside safety margin');
assert(!isTokenExpired({expiresAtEpochSeconds: 1061}, 1000), 'token should remain valid outside safety margin');
assert(isUnrecoverableRefreshError('invalid_grant'), 'invalid_grant should be unrecoverable');
assert(isUnrecoverableRefreshError('refresh_token_reused'), 'reused refresh should be unrecoverable');
assert(!isUnrecoverableRefreshError('network failed'), 'network errors should not delete token');
assertEqual(
    codeChallengeForVerifier('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    'PKCE code challenge should match RFC 7636 example',
);

const authorizeUrl = buildAuthorizeUrl('state value', 'challenge/value');
assert(authorizeUrl.startsWith('https://auth.openai.com/oauth/authorize?'), 'authorize URL should use OpenAI auth endpoint');
assert(authorizeUrl.includes('client_id=app_EMoamEEZ73f0CkXaXp7hrann'), 'authorize URL should include client id');
assert(authorizeUrl.includes('code_challenge=challenge%2Fvalue'), 'authorize URL should encode code challenge');
assert(authorizeUrl.includes('state=state%20value'), 'authorize URL should encode state');
assert(!authorizeUrl.includes('prompt='), 'first login should not force a password prompt');
assert(
    buildAuthorizeUrl('s', 'c', {forceLogin: true}).includes('prompt=login'),
    'adding an account should ask which account to use',
);

const fakeJwt = claims => `h.${GLib.base64_encode(new TextEncoder().encode(JSON.stringify(claims))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')}.s`;
const claimsFor = (user, workspace) => ({
    'https://api.openai.com/auth': {chatgpt_user_id: user, chatgpt_account_id: workspace},
    'https://api.openai.com/profile': {email: `${user}@example.com`},
});
const personal = identityFromAccessToken(fakeJwt(claimsFor('ann', 'personal')));
assertEqual(personal.email, 'ann@example.com', 'email should come from the token');
assertEqual(personal.accountId, 'personal', 'workspace should come from the token');
assert(
    personal.key !== identityFromAccessToken(fakeJwt(claimsFor('ann', 'team'))).key,
    'two workspaces of one person should be separate accounts',
);
assertEqual(identityFromAccessToken('not-a-jwt').key, null, 'an opaque token should have no identity');

const codexUrl = buildAuthorizeUrl('s', 'c', {forceLogin: true, scope: 'openid extra', email: 'a+b@example.com'});
assert(codexUrl.includes('scope=openid%20extra') && codexUrl.includes('login_hint=a%2Bb%40example.com'),
    'a login for Codex has its own scope and names the account');
assertEqual(parseTokenResponse({access_token: 'a', refresh_token: 'r', id_token: 'i'}, 0).idToken, 'i',
    'the id token should be passed on');
