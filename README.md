# Utamie

Utamie puts your Codex and Claude limits in the GNOME top bar, and tells you when a coding agent needs you.

![The Utamie card open under the GNOME top bar, with three Codex accounts](docs/screenshots/desktop.png)

*An early version of the card. The newer parts, such as Claude limits and agent alerts, are not in this picture.*

## What it does

- Shows how much of the 5-hour and weekly limit is left, for several Codex accounts and for Claude.
- Works out when a limit will run out, and warns you at 20% and 10% left.
- Alerts you with a sound when Claude Code, Codex, T3 Code or OpenCode asks something or needs a permission. It stays quiet while you are already in that app.
- Lists the agents that are working right now. Click one to open its window.
- Opens a card per account with a chart, the tokens of the last 30 days, the top three models, and what that would cost at API prices.
- Switches the Codex account that T3 Code and the `codex` command use, with one click.

## Install

You need GNOME Shell 49 and the `zip` command. It is made and used on Fedora 43. Other GNOME versions are not tested.

```sh
git clone https://github.com/FabianTrafada/utamie.git
cd utamie
sh extension/pack.sh
gnome-extensions install --force /tmp/utamie-codex@fabianperkasa.dev.shell-extension.zip
```

Log out and back in, then turn it on:

```sh
gnome-extensions enable utamie-codex@fabianperkasa.dev
```

Click the icon in the top bar and choose **Log in** to connect Codex. Claude limits appear on their own when Claude Code is signed in.

## Your data

- Codex logins are kept in the GNOME keyring. The one Codex itself uses stays in `~/.codex/auth.json`, where Codex put it.
- The extension connects only to OpenAI, to log in and to read your limits. There is no Utamie server and no tracking.
- It never reads your Claude login. It reads the numbers Claude Code saves on your computer, and can run `claude -p /usage` to renew them.
- Tokens are counted on your computer. No text from your chats is saved with the counts.
- Agent alerts are off until you turn them on. They add hooks to the settings of the tool you choose, and turning them off removes those hooks.

The limits come from an address that OpenAI has not documented, and Claude's from a file that Anthropic has not documented. An update on their side can break this.

## What is in here

| Folder | What it is |
| --- | --- |
| `extension/` | The GNOME Shell extension. This is the main part. [Its README](extension/utamie-codex@fabianperkasa.dev/README.md) explains every feature. |
| `src/`, `tests/` | An older desktop app in Rust with GTK 4. It shows the limits of one Codex account and is not needed for the extension. |

Run the extension's tests from the main folder:

```sh
for t in extension/*/tests/*.test.js; do gjs -m "$t"; done
```

## License

Copyright (C) 2026 FabianTrafada

Utamie is free software under the GNU General Public License, version 2 or (at your option) any later version. See [LICENSE](LICENSE).

The wallpaper in the screenshots is from Fedora 43 (CC BY-SA 4.0). The Claude logo file comes from Simple Icons (CC0). The OpenAI and Claude names and logos belong to their owners. Utamie is not made or approved by OpenAI or Anthropic.
