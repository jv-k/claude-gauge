# Claude Code fetches the per-model windows, in the background

- Status: accepted
- Date: 2026-12-26

## Context

The `models` part shows each per-model window, such as Fable's. It read them from the status line input, but Claude Code does not send them there (checked up to 2.1.358). Requests for this on `anthropics/claude-code`, such as #88137 and #112109, are open with no answer. So the part showed nothing, while `/usage` in the same session showed Fable's window.

Until now neither line made or started a network request, and the README said so. The figure changes with use on any machine, so no local source keeps it up to date.

## Decision

The owner chose on 2026-12-26 to allow a network call to Anthropic for this figure, provided that it calls no model:

- While a row shows `models`, and the input has a claude.ai window but no per-model window, a render starts the status line script again as a detached process. That process runs `claude -p` with one `get_usage` control request on stdin and no prompt, and saves the `model_scoped` list of the answer in `.state/models.json`. No render waits for it.
- Claude Code makes the request with its own sign-in. claude-gauge never reads the token.
- All sessions share one refresh, at most every 5 minutes, or every hour for an account whose last answer had no per-model window. `models.asked` in the state folder holds the time of the last one, and a render claims the next under a lock.
- The refresh takes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` out of the environment it gives `claude`. With `-p`, Claude Code uses a key in place of the sign-in, and a key has no plan usage.
- `claude` runs with no settings, no MCP servers and no saved session, in the state folder, so the user's hooks do not run and nothing of the project is loaded.
- A failed refresh keeps the last figure until its window resets. After an hour the figure shows its age and drops the pace marker.
- `limit` reads the saved figures at any age, because usage in a window only rises until it resets. It starts no refresh.
- `--latest` reads the saved figures and starts no refresh, as with the other usage windows.
- Per-model windows in the status line input always win, and then no refresh starts.

- A session with no claude.ai window, such as one on an API key, neither asks nor shows the saved figures, because they do not limit it.

The part itself is the switch: there is no second one.

## Setup's defaults show it

The owner then chose to show `models` in setup's defaults, after `7d`. As with the bar style in [0010](0010-setup-defaults-to-the-dots-bar-style.md), only setup's defaults change. Setup writes the default rows with `--show`, and says before the user answers that Claude Code asks Anthropic for the usage. The status line's own default rows stay without `models`, so a line set up before, with no `--show`, starts no network request after an update. The bars of `models` follow the `7d` bar style, so setup asks nothing more.

## Options turned down

- **Run `claude -p "/usage"`.** It works and calls no model, but it took 5.2 seconds against 1.7, and it answers in prose.
- **Read the copy of the last `/usage` that Claude Code keeps in `.claude.json`.** It needs no network, but it is undocumented and changes only when something asks for the usage, so it can be days old.
- **Call Anthropic's usage endpoint.** It is the fastest, but claude-gauge would have to read the user's sign-in token, and the endpoint is undocumented.
- **Wait for the status line input to carry the figure.** No date is known.

## Consequences

- The README's "local only" promise has one named exception, and SECURITY.md names the program and the request.
- A user who already showed `models` gets the background requests with this version.
- `get_usage` is experimental. When it changes, the figure ages and then drops out, and the rest of the status line is not affected. A Claude Code that does not know the request answers with an error and calls no model.
- Each refresh costs about 2 seconds and 200 MB of memory in the background.
