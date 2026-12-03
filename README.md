# pasteproof

**Paste safely, both ways.** Scrub IPs, hostnames and home paths out of logs before you post them, and catch smart quotes and hidden traps in commands before you run them.

[![ci](https://github.com/avramaruh92/pasteproof/actions/workflows/ci.yml/badge.svg)](https://github.com/avramaruh92/pasteproof/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![pasteproof scrubbing a log, then checking and fixing a pasted command](assets/demo.gif)

Runs locally. No network, no telemetry, no dependencies.

**[Try it in your browser](https://avramaruh92.github.io/pasteproof/)**: the same engine, and nothing you paste leaves the page. <!-- pasteproof-ignore -->

## Quick start

```bash
# Scrub a log before you paste it into an issue, a forum or an AI chat
pbpaste | npx pasteproof scrub | pbcopy

# Check a command from a chat or a blog before you run it
pbpaste | npx pasteproof check --fix | pbcopy
```

On Linux use `xclip -o` / `xclip -i` (or `wl-paste` / `wl-copy`) instead of `pbpaste` / `pbcopy`. Needs Node 22.18 or newer.

## scrub: text going out

<!-- pasteproof-ignore-start -->
```text
$ docker compose logs app | npx pasteproof scrub
app-1  | connecting to db.acme-corp.io (10.0.0.12)              app-1  | connecting to HOST_1 (IP_1)
app-1  | config loaded from /home/alice/stack/.env       ->      app-1  | config loaded from /home/USER_1/stack/.env
app-1  | webhook https://hooks.acme-corp.io/in?token=Zx9qk2      app-1  | webhook https://HOST_2/in?token=TOKEN_1
app-1  | peer box1.tail1234.ts.net 100.101.102.103 ok            app-1  | peer TAILNET_1.ts.net IP_2 ok
```
<!-- pasteproof-ignore-end -->

The same value always gets the same placeholder, so the text still reads right: `IP_1` talks to `IP_2`, and you can follow it.

<!-- pasteproof-ignore-start -->
| Placeholder | Replaces |
| --- | --- |
| `IP_n` | IPv4 and IPv6 addresses, private and public (keeps `127.0.0.1`, `0.0.0.0`, `::1`, netmasks and the documentation ranges `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`) |
| `MAC_n` | MAC addresses |
| `HOST_n` | FQDNs (`nas.home.lan`, `api.example.io`), and hostnames from shell prompts, `ssh user@host`, `hostname:` keys and ssh config, wherever they appear again (skips member access in code such as `cli.Info()` or `req.app`) |
| `TAILNET_n` | Tailscale MagicDNS names (keeps the `.ts.net` suffix) |
| `EMAIL_n` | Email addresses |
| `USER_n` | Names in `/home/<name>`, `/Users/<name>`, `C:\Users\<name>` and prompts, wherever they appear again |
| `TOKEN_n` | `user:password@` in URLs and token parameters (`?token=`, `api_key=`, `sig=`, ...) |
| `PRIVATE_n` | Your own deny list |

Public names that leak nothing stay readable: `github.com`, `docker.io`, `ghcr.io`, `example.com`, file names like `compose.yaml` or `app.log`.

**Your deny list.** Names, domains, project names: anything the patterns cannot know.

```bash
npx pasteproof scrub --deny myname,mydomain.com < app.log
# or one per line, picked up automatically:
#   ~/.config/pasteproof/deny.txt
#   ~/.config/pasteproof/keep.txt   (values to leave alone)
```
<!-- pasteproof-ignore-end -->

**See what was replaced.** `--map` prints `IP_1 = ...` lines to stderr, so they stay on your screen and out of the clipboard.

**In CI and pre-commit.** `--check` prints `file:line:col KIND` and exits 1. It never prints the value itself, because CI logs are public too.

```bash
git ls-files -z | xargs -0 npx pasteproof scrub --check
```

**GitHub Action.** Findings show up as annotations on the pull request.

```yaml
- uses: actions/checkout@v5
- uses: avramaruh92/pasteproof@v1.0.1
  with:
    deny: ${{ secrets.PASTEPROOF_DENY }}   # optional: your names and domains, kept private
    paths: "."                             # optional: git pathspecs to scan
```

**pre-commit.** In `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/avramaruh92/pasteproof
    rev: v1.0.1
    hooks:
      - id: pasteproof
```

Your local deny list (`~/.config/pasteproof/deny.txt`) applies in the hook too, so private names never have to be in the repo.

Mark lines that are meant to be there with `pasteproof-ignore` (same line) or a `pasteproof-ignore-start` / `pasteproof-ignore-end` block. Secrets such as API keys stay [gitleaks](https://github.com/gitleaks/gitleaks)' job; pasteproof covers the infrastructure and personal identifiers it does not.

## check: commands coming in

```text
$ pbpaste | npx pasteproof check
stdin:1:1 warning pipe-to-shell: download piped into a shell: it runs whatever the server sends; download, read, then run
stdin:1:38 warning hidden-sudo: sudo inside a multi-line paste: read every line before you run it
stdin:2:6 error smart-quote: curly quote “ (U+201C), the shell needs "
stdin:2:13 error unicode-dash: U+2014 dash looks like -- but is not
stdin:3:1 warning cron-day-or: cron runs when day-of-month (1-31) OR day-of-week (0) matches, not both; set one of them to *
```

| Rule | Catches | `--fix` |
| --- | --- | --- |
| `smart-quote` | `“ ” ‘ ’` that the shell does not treat as quotes | yes |
| `unicode-dash` | `—force` and `–v`: an em dash becomes `--`, other dashes `-` | yes |
| `unicode-space` | Non-breaking and other Unicode spaces | yes |
| `invisible` | Zero-width and bidirectional control characters | removed |
| `non-ascii` | Any other non-ASCII character | |
| `long-line` | Lines past 1024 characters, which terminals can cut (`--max-line`) | |
| `heredoc` | Heredocs, which hang or run early when pasted | |
| `heredoc-unclosed` | An end marker that is missing or indented | |
| `hidden-sudo` | `sudo` inside a multi-line paste | |
| `hidden-rm-rf` | `rm -rf` inside a multi-line paste | |
| `pipe-to-shell` | `curl ... \| sh`, `wget ... \| sudo bash`, `iwr ... \| iex` | |
| `hidden-pipe-failure` | `make \| tee log`, `cmd \| pbcopy`: the exit status is the last command's (skipped when `pipefail` is set) | |
| `cron-day-or` | `0 5 1-31 * 0`: with both day fields set, cron runs on either, not both | |

With `--fix`, the fixed text goes to stdout and whatever is left goes to stderr. Exit code 1 means hazards remain.

## As a library

<!-- pasteproof-ignore-start -->
```ts
import { scrub, check, fix } from "pasteproof";

scrub("ping 10.0.0.5").text; // "ping IP_1"
check("echo \u201Chi\u201D").map((f) => f.rule); // ["smart-quote", "smart-quote"]
```
<!-- pasteproof-ignore-end -->

The engine has no Node dependencies, so it runs in the browser too.

## Versions

Patch releases cut false positives, minor releases detect more, and only a major release changes flags, exit codes or placeholder names. Pin a version in CI and update on your own schedule.

## Licence

MIT
