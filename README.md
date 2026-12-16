# nexos-cost

A Claude Code mod that shows what [nexos.ai](https://nexos.ai) actually charged for the current session.

Claude Code works out cost locally from its own price list. Behind the nexos gateway that figure is wrong: nexos model ids are unknown to Claude Code, a router such as `smart-router` picks the real model per request, and background calls (subagents, session titles, auto mode safety checks) are billed but never written to the transcript. This mod asks nexos instead.

## What you get

- A status line entry, `nexos $0.38 · 155 req`, refreshed after every turn.
- `/nexos-cost`: the session's cost, request count, token breakdown and cost per model. The report is shown to you only; Claude does not read it.
- Optionally, in the terminal CLI, `/usage` answered with the same report (`replace_usage`). The desktop app always shows its own Usage panel for `/usage`; use `/nexos-cost` there.

## Install

Requires Claude Code 2.1.326 or later. On an older version, `/nexos-cost` and `/usage` say to run `claude update` instead of showing the report; the status line keeps working.

At the prompt of a Claude Code session:

```
/plugin install nexos-cost --marketplace nexos-ai/nexos-cost
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```sh
claude plugin install nexos-cost --marketplace nexos-ai/nexos-cost
```

## Setup

Point Claude Code at nexos as usual:

```sh
export ANTHROPIC_BASE_URL=https://api.nexos.ai
export ANTHROPIC_AUTH_TOKEN=<your nexos API key>
```

The mod reads usage from the same nexos.ai host, with the same key. Nothing else is needed.

| Option | Default | Purpose |
| --- | --- | --- |
| `api_url` | empty | https base URL of the nexos API. Only needed for a nexos host outside `nexos.ai`. |
| `api_key` | empty | Key for `/v1/usage`, kept in secure storage. Falls back to `ANTHROPIC_AUTH_TOKEN`, then `ANTHROPIC_API_KEY`. |
| `replace_usage` | `false` | In the terminal CLI, answer `/usage` with the nexos report. Has no effect in the desktop app. |

## How it works

nexos groups requests by the `X-Claude-Code-Session-Id` header Claude Code sends, and echoes the id back in `X-Session-Id`. After each turn the mod calls `GET /v1/usage?session_id=<id>&granularity=total&include=top_models`, from the day the session first started (resumed sessions included) to today, and again 15 seconds later, since usage is recorded with a short delay.

## Privacy and security

- The API key is sent only over https, and only to a `nexos.ai` host or to the `api_url` you set. When Claude Code talks to any other host, the mod stays idle and sends nothing.
- Redirects are not followed, so a redirect cannot carry the key to another host.
- If `api_url` points outside `nexos.ai`, the key from `api_key`, or else from the environment, goes there. Set it only for a nexos host you trust.
- Without the `api_key` option, the key is `ANTHROPIC_AUTH_TOKEN`, then `ANTHROPIC_API_KEY`. If Claude Code reaches nexos some other way (an `apiKeyHelper`, say), set `api_key` so an unrelated key in the environment is never used.
- Claude Code passes a mod's own requests through every installed mod's `http.fetch` hooks, as it does for any mod. Install only mods you trust next to this one.
- The only request the mod makes is `GET /v1/usage` for the current session. It reads no prompts, responses or files.
- What the key can see is decided by nexos: `/v1/usage` applies the key's normal access scope.
- The `/nexos-cost` report, and `/usage` when `replace_usage` is on, are shown to you and not sent to Claude. Model names in the report come from your company's settings in nexos, so the mod quotes them, keeps only letters, digits, spaces, `.`, `-` and `_`, and cuts them at 40 characters. This still applies when Claude does read the report, as when the command runs while a turn is in progress.

## Limits

- Cost is reported in whole cents; a session that has used tokens but cost under half a cent shows `<$0.01`.
- The usage API covers the last 90 days, so a session resumed after that counts only its recent part.
- The total includes every request nexos billed under the session id, including auto mode safety checks, so it is usually higher than the turns you see.
- In a non-interactive `claude -p` run, the refresh 15 seconds after the last turn does not happen; `/nexos-cost` always fetches a fresh figure.

## Development

```sh
claude plugin validate .
claude plugin test .
```

## License

MIT
