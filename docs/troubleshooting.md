# Troubleshooting

## The plugin does not appear to load

- Check the shape of the `plugins` entry. A package uses a string; a local path
  or options use an object with `package` and optional `options`.
- The desktop GUI loads from the global `opencode.json(c)`. A project-only
  config may run the server part without the GUI part.
- Check the OpenCode log. The server log is usually under
  `~/.local/share/opencode/log/opencode.log`; the desktop app also has a
  renderer log under its application data.
- Confirm the package is installed and the OpenCode version is 2.4.x or
  compatible.

## No pill appears

In order:

1. The session has fewer than `minMessages` assistant messages (8 by default).
2. A note is already waiting in that session; dismiss or deliver it first.
3. The session is outside `projects`, or inside `exclude`.
4. The plugin is disabled.
5. The session hit `maxChecks` (20 by default).
6. Ignored notes put the session in backoff.
7. The session is a subagent/child session.

The `you_should_know_check` tool can force a check in an in-scope session; it
returns the note or says nothing cleared the bar.

## The session stays on “Working” and my steer waits

The check should run in the background after the turn ends. If the session
stays busy for the duration of the side call, the installed build is awaiting
the check inside the idle hook. Update the plugin; the current build returns
from the hook immediately and shows `You should know · checking…` while the
check runs.

If the pill is missing but the session is not blocked, the session may be out
of scope, under the cadence, or already holding a pending note.

## Mobile shows a “Session update” card, not the nice pill

Expected. The pill and popover are a desktop GUI part. Other clients render the
synthetic note as a session update card. The plugin cannot restyle the host’s
mobile layout.

## The note did not interrupt the agent

That is intentional. Notes are posted with `resume: false` and wait for the
next prompt. Use `Ask agent` to attach the note to the composer, then type your
question and send it.

## `Ask agent` appears to do nothing

It attaches the note as a composer note; it does not send the prompt. Type your
question and press send. The attached note and your question go together.

## Cost is higher than expected

- The observer uses the session’s selected model; a premium model costs more.
- Lower `maxTranscriptChars` first.
- Lower `maxChecks`.
- Allowlist fewer projects.
- Raise `every` or `minMessages`.
- Set `enabled: false` when you do not want it.
- Run `node scripts/cost-estimate.mjs` with your actual caps.

## The same topic keeps appearing

The dedupe key ignores case, whitespace and trailing sentence punctuation, but
`seen` is bounded to 50 notes. Very old topics can return. Use `Knew this` to
add a topic to `known`; the observer is told not to offer it again.

## The note is too long or too short

The parser caps the learn line at 240 characters and the explanation at 4000.
The side model is asked for one or two sentences and a short explanation. If a
model frequently ignores that, switch the session to a model that follows
format instructions better.

## npm install says 404

Check the package name and version:

```bash
npm view opencode-you-should-know version
```

If the registry does not have the version, install from a clone and point
`plugins` at the absolute directory. The repository includes the prebuilt GUI
bundle, so no build is needed to use it.

## A token or private path was exposed

Revoke the credential first, then remove it from the transcript, issue or log
you control. The plugin’s privacy scan checks the repository tree and refs, but
it cannot edit a conversation. See [SECURITY.md](../SECURITY.md).
