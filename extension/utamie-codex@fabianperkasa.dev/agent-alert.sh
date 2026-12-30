#!/bin/sh
# Tells the Utamie extension what an agent is doing. The agent's hooks run this.
#
#   agent-alert.sh claude|codex|opencode        hook JSON on stdin
#   agent-alert.sh claude|codex|opencode clear  same, for events that never start an alert
#   agent-alert.sh other "Tool" "Message"       for any other tool
#
# It prints nothing and always succeeds, so it can never change what an agent does.

dir="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/utamie-alerts"
tool=${1:-other}

skip() {
    [ "$tool" = other ] || cat >/dev/null 2>&1
    exit 0
}

# The folder exists only while the extension runs, and "waiting" only while an
# alert is open. Without an alert, a finished tool call says nothing new. That is
# most of what an agent reports, so leaving here keeps this cheap.
[ -d "$dir" ] || skip
body=
if [ "${2-}" = clear ] && [ ! -e "$dir/waiting" ]; then
    body=$(cat 2>/dev/null)
    case $body in
        *'"hook_event_name":"PostToolUse'*|*'"hook_event_name": "PostToolUse'*) exit 0 ;;
    esac
fi

# The processes above this one lead to the window the agent runs in.
pids=
names=
pid=$PPID
while [ "${pid:-0}" -gt 1 ]; do
    name=
    parent=
    while read -r key value _; do
        case $key in
            Name:) name=$value ;;
            PPid:) parent=$value; break ;;
        esac
    done 2>/dev/null <"/proc/$pid/status"
    case $name in ''|systemd|gnome-shell) break ;; esac
    pids="$pids $pid"
    names="$names $name"
    pid=$parent
done

umask 077
file="$dir/$$"
{
    printf 'tool=%s\npids=%s\nnames=%s\n' "$tool" "$pids" "$names"
    printf 'entry=%s\nthread=%s\n' "${CLAUDE_CODE_ENTRYPOINT-}" "${T3CODE_THREAD_ID-}"
    if [ "$tool" = other ]; then
        printf 'label=%s\nmessage=%s\n\n' "${2-}" "${3-}"
    else
        printf '\n'
        if [ -n "$body" ]; then printf '%s\n' "$body"; else cat; fi
    fi
} >"$file.tmp" 2>/dev/null && mv -f "$file.tmp" "$file.event" 2>/dev/null
exit 0
