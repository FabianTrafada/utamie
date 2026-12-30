# Utamie Codex GNOME Shell Extension

GNOME Shell 49 extension that shows Codex 5-hour session and weekly remaining percentages in the top bar.

## Development

Run the pure GJS tests:

```sh
for t in extension/*/tests/*.test.js; do gjs -m "$t"; done
```

Pack the extension:

```sh
sh extension/pack.sh
```

Install the generated zip:

```sh
gnome-extensions install --force /tmp/utamie-codex@fabianperkasa.dev.shell-extension.zip
gnome-extensions enable utamie-codex@fabianperkasa.dev
```

## Accounts

The card shows the limits of every connected account. The first login is stored in the entry below, which the Rust app also uses. Each further account gets its own Secret Service entry with `application=utamie-extension` and a unique `username`, which the Rust app does not read. Logging in to an account that is already listed renews its login.

## Claude limits

Claude limits are read from `~/.claude.json`, where Claude Code saves its latest reading. They appear on their own when Claude Code is signed in. A second account run with `CLAUDE_CONFIG_DIR=~/.claude-something` is picked up too.

The extension never logs in to Claude or reads its tokens, because Anthropic does not allow other apps to handle Claude.ai credentials. If the reading is over five minutes old, the refresh button runs `claude -p /usage`, which uses no tokens. Neither the file format nor that use of `/usage` is documented by Anthropic, so an update to Claude Code can break this.

The Claude logo comes from [Simple Icons](https://simpleicons.org) (CC0).

## Forecast and warnings

The card works out how fast each limit is being used. If one would run out before it resets, the account says so, for example "5-hour runs out at 21:40". The 5-hour forecast looks at the last 45 minutes, the weekly one at the last day. Until there are enough readings, it uses the average since the window started. Claude's forecast is rougher, because Claude Code only saves a reading while it is in use.

You get a notification at 20% and 10% left, when a limit is used up, and when it is back. Turn this off with **When a limit runs low**. There are no checks while the screen is locked. Warnings from that time appear after you unlock it.

The readings are kept in `~/.local/state/utamie/usage.json`. That file has percentages and times, no emails or tokens. Accounts not seen for eight days are dropped from it.

## Account details

Click an account to open a card about that account only: both limits with their forecast and a chart of the current window, Codex code review limits, and which Claude apps used the weekly limit. The back button or Escape returns to the list. The movement follows GNOME's animation setting.

It also shows the tokens of the last 30 days, the three models that used the most, and what that would cost at the public API prices. With a subscription you don't pay that amount.

- The numbers come from the logs of Claude Code (`~/.claude/projects`) and Codex (`~/.codex/sessions`) on this computer. Use on the web, on a phone or on another computer is not in there.
- A Codex chat counts for the account that started it, also after you change the account. The Claude logs don't name an account, so all of them count for the Claude account of that folder.
- Tokens read from the cache are included. They are most of the total, and cost much less than new ones.
- Prices are in `prices.js`, with the pages they come from and the date. A model that isn't in there shows "No price" and is left out of the total. When you change a price, raise `VERSION` in `count-tokens.js`.
- Codex doesn't log whether fast mode was on, so its normal price is used.

`count-tokens.js` does the counting in a separate process with the lowest priority, when you open the card. The first time it reads every log of the last 30 days, which can take a while. After that it reads only what is new. It keeps the counts in `~/.local/state/utamie/tokens.json`, without any text from your chats.

## Codex account in T3 Code

With two or more Codex accounts, the card has a section to choose which one Codex uses. Click an account, and T3 Code and the `codex` command use it from then on. The one in use has a check mark.

- The first time you pick an account, you log in to it once in the browser. After that it is one click. An account you log in to with Codex or T3 Code itself doesn't need this.
- A chat that is working, or was used in the last two minutes, keeps the old account until it has been quiet for two minutes. T3 Code then closes its Codex process and starts a new one with your next message.
- This replaces the login in `~/.codex/auth.json`. The login that was there is kept in the GNOME keyring first, apart from the login Utamie reads the limits with. Removing an account from the card removes both from the keyring.
- Logging out in Codex or T3 Code makes that login useless for good, so the next time you pick that account you log in again.
- With an API key in Codex, nothing is replaced and you get a message.

T3 Code can also have several Codex accounts next to each other, without switching: add another Codex in its provider settings and give it a "Shadow home path". You then choose the account per chat.

## Agent alerts

The switches under the accounts warn you when an agent asks a question or needs a permission. The agent switches are off at first. An alert shows as a number in the top bar and a row in the card. **Open** brings up the window the agent runs in.

If you are in another app at that moment, you also get a notification and a sound. While you are in the app the agent runs in, such as its terminal or T3 Code, both stay off and the number leaves that agent out. Unanswered questions are counted again when you switch away. Finished agents are not, because you have seen them.

Opening the card also counts as seeing it: finished agents and alerts from other tools are gone once you close it. Unanswered questions stay. If you close the terminal an alert came from, the alert goes away within a minute.

The app being in front doesn't mean you are. After one minute without mouse or keyboard, or with the screen locked, you get the notification and sound anyway. On the lock screen GNOME shows only "Agent alerts" and a count. Limits are not refreshed while locked.

**Working now** lists the agents that are in the middle of a turn, for the same tools as the switches. Click one to open its window. An agent that was already working when the extension started appears after your next message to it. OpenCode doesn't report this.

The sound is two quick bubbles when an agent asks something or needs a permission, and soft falling bells when it finishes. Do Not Disturb turns the sounds off. To change them, edit `extension/make-sounds.py` and run it:

```sh
python3 extension/make-sounds.py
```

Turning a switch on adds hooks to that tool's own settings. Turning it off removes only those hooks.

| Switch | File changed |
| --- | --- |
| Claude Code | `~/.claude/settings.json` |
| Codex | `~/.codex/hooks.json` |
| T3 Code | Both files above, because it runs both tools |
| OpenCode | `~/.config/opencode/plugins/utamie-alerts.js` |

Before each change to the first two files, the current version is saved next to it as `*.utamie-backup`. Your choices are stored in `~/.config/utamie/alerts.json`.

- Codex ignores new hooks until you approve them with `/hooks`. Updates of the extension keep the approval, because the hook commands stay the same.
- "Also when it finishes" covers Claude Code and Codex, not OpenCode.
- If a turn ends with a question in plain text, that counts as a question.

The hooks run `agent-alert.sh`, which writes to `$XDG_RUNTIME_DIR/utamie-alerts`. That folder exists only while the extension runs. Any other tool can raise an alert too:

```sh
sh ~/.local/share/gnome-shell/extensions/utamie-codex@fabianperkasa.dev/agent-alert.sh other "My tool" "Needs an answer"
```

## Auth

The extension uses the same Codex OAuth client settings as the Rust app and stores tokens in GNOME Secret Service with the same attributes:

- `service=com.fabianperkasa.Utamie.Codex`
- `username=default`
- `target=default`
- `application=rust-keyring`

Login uses `http://localhost:1455/auth/callback`. If the Rust app is already waiting for login on the same port, finish or cancel that login before starting extension login.
