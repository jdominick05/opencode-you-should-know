# Early access (pre-1.0)

> **Early access (pre-1.0).** This is pre-release software: options, persisted
> state and behavior may change without notice between 0.x releases. There is
> no compatibility, support or response-time guarantee. The package is public
> on npm for convenience, but it is not promoted until 1.0.0.

The plugin works today, but some things you may expect from a stable package
are deliberately deferred until 1.0.0:

- **Changelog and release notes.** There is no `CHANGELOG.md`, and GitHub
  Releases are not used before 1.0.0. [HANDOFF.md](../HANDOFF.md) tracks the
  current state.
- **Feature requests and a public roadmap.** The issue tracker holds internal
  slices for now; there is no public roadmap or feature-request process.
- **A bug-report issue template.** Only the internal `slice` template exists.
  Bug reports with a minimal reproduction are still welcome; see
  [CONTRIBUTING.md](../CONTRIBUTING.md).
- **Migration guides and a deprecation policy.** 0.x changes ship without a
  migration path.
- **A SemVer compatibility guarantee.** 0.x may break in a patch or minor
  release.
- **A supported OpenCode version matrix.** Development tracks OpenCode 2.4.3
  for the server and CLI/TUI parts; the desktop GUI requires OpenCode Desktop
  2.6.4+ (GUI contract 1.22). Other versions are untested.
- **A dedicated docs site or searchable reference.** Documentation is the
  [README](../README.md) plus the [docs index](README.md).
- **Localization.** English only.
- **A community support channel and response commitment.** There is no chat or
  forum, and fixes are best effort.

Want to try it anyway? [Getting started](getting-started.md) is the supported
path, and pinning a version keeps a 0.x install from moving under you.

For version numbers, see [Compatibility](../README.md#compatibility): the
Psychoscript desktop GUI ships in 0.18.0 for OpenCode Desktop 2.6.4+, and
0.17.2 is the last release with the legacy Electron GUI.
