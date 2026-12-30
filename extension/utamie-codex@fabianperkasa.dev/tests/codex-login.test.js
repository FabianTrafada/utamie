import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {loginKey, newLogin, readLogin, renewLogin, replaceLogin} from '../codex-login.js';

function assertEqual(actual, expected, message) {
    const [a, b] = [actual, expected].map(value => JSON.stringify(value));
    if (a !== b)
        throw new Error(`${message}: expected ${b}, got ${a}`);
}

async function assertFails(promise, pattern, message) {
    const error = await promise.then(() => null, caught => caught);
    if (!error || !pattern.test(error.message))
        throw new Error(`${message}: ${error ? `failed with "${error.message}"` : 'did not fail'}`);
}

const encode = value => GLib.base64_encode(new TextEncoder().encode(JSON.stringify(value)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
const token = (user, extra = {}) => `h.${encode({
    'https://api.openai.com/auth': {chatgpt_user_id: user, chatgpt_account_id: 'team'},
    ...extra,
})}.s`;
const login = (user, refreshToken = `refresh-${user}`) =>
    newLogin({accessToken: token(user), refreshToken, idToken: `id-${user}`});

// The text itself
const a = JSON.parse(login('a'));
assertEqual([a.auth_mode, a.OPENAI_API_KEY, a.tokens.account_id, a.tokens.id_token], ['chatgpt', null, 'team', 'id-a'],
    'a new login has what Codex needs');
assertEqual(loginKey(login('a')), 'a|team', 'people in one workspace are told apart');
assertEqual([loginKey('{"OPENAI_API_KEY":"sk"}'), loginKey('broken'), loginKey(null)], [null, null, null],
    'anything else is nobody');
const renewed = JSON.parse(renewLogin(JSON.stringify({...a, future: 1}),
    {accessToken: token('a', {n: 2}), refreshToken: 'newer', idToken: null}));
assertEqual([renewed.future, renewed.tokens.refresh_token, renewed.tokens.id_token, renewed.tokens.login_owner_id],
    [1, 'newer', 'id-a', a.tokens.login_owner_id], 'renewing keeps the rest');

// The file
async function testFile(folder) {
    const path = GLib.build_filenamev([folder, 'auth.json']);
    const write = text => GLib.file_set_contents(path, text);
    const text = async () => (await readLogin(path)).text;
    const kept = [];
    const keep = async (key, old) => {
        kept.push([key, JSON.parse(old).tokens.refresh_token]);
    };

    assertEqual(await readLogin(path), {text: null, key: null, version: null}, 'logged out');
    await replaceLogin(login('a'), keep, path);
    assertEqual([(await readLogin(path)).key, kept.length], ['a|team', 0], 'a first login has nothing to keep');
    const mode = Gio.File.new_for_path(path).query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode');
    assertEqual(mode & 0o777, 0o600, 'only the user can read it');

    write(login('a', 'renewed-by-codex'));
    const b = login('b');
    await replaceLogin(b, keep, path);
    assertEqual([await text() === b, kept], [true, [['a|team', 'renewed-by-codex']]], 'the newest login is kept');

    await replaceLogin(login('b', 'older'), keep, path);
    assertEqual([await text() === b, kept.length], [true, 1], 'an older login never replaces one of the same person');

    await assertFails(replaceLogin(login('a'), () => Promise.reject(new Error('locked')), path), /locked/u,
        'without a copy there is no change');
    assertEqual(await text() === b, true, 'and the login is still there');

    // Codex renews its login right when it is being replaced.
    let changes = 1;
    const seen = [];
    await replaceLogin(login('a'), async (_key, old) => {
        seen.push(JSON.parse(old).tokens.refresh_token);
        if (changes-- > 0)
            write(login('b', 'just-in-time'));
    }, path);
    assertEqual([(await readLogin(path)).key, seen], ['a|team', ['refresh-b', 'just-in-time']],
        'a change in between is not lost');

    write('{"auth_mode":"apikey","OPENAI_API_KEY":"sk"}');
    await assertFails(replaceLogin(b, keep, path), /API key/u, 'an API key is left alone');
    assertEqual((await text()).includes('sk'), true, 'and stays');

    Gio.File.new_for_path(path).delete(null);
    Gio.File.new_for_path(folder).delete(null);
}

const loop = new GLib.MainLoop(null, false);
let failure = null;
testFile(GLib.dir_make_tmp('utamie-XXXXXX')).catch(error => (failure = error)).finally(() => loop.quit());
loop.run();
if (failure)
    throw failure;
