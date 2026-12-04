# Security

Do not open a public issue for a vulnerability. Use GitHub Security Advisories
(“Report a vulnerability”) on this repository, or contact the maintainer through
the GitHub profile. Include the affected version, the smallest reproduction, and
the impact.

Never include a live token, key, session id, private repository content or
personal data in a report, issue, PR, commit or command. If a credential was
exposed, revoke it first, then report the exposure.

## Scope reminder

The observer sends up to `maxTranscriptChars` characters of a session
transcript to the observer model's provider: the session's selected model by
default, or the configured `observerModel` when set. It is allowlisted by
project; sessions outside the allowlist stop before the transcript is read.
Review the `projects`/`exclude` options before using it on sensitive code.
