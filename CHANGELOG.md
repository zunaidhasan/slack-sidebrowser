# Changelog

All notable changes are recorded here. This project has not yet published a
qualified v1.0 release.

## Unreleased

- Add a Git bootstrap and repo-local CMD commands for install, update, repair,
  uninstall, repository sync, and tests.
- Overlay current Git sources when refreshing the original release package.
- Use a built-in .NET SHA-256 implementation during installation.
- Use Windows PowerShell-compatible ZIP extraction in install and update paths.
- Validate custom profile home URLs and recover safely from invalid saved URLs.
- Fix a recursive diagnostic logging path when the tab registry is unavailable.
- Add isolated Work, Personal, Research, and custom browser profiles.
- Add the command palette, profile-aware history/bookmarks/download records,
  and built-in network filtering.
- Add split, focus, and Picture-in-Picture modes, optional own-DM link actions,
  theme matching, and first-run onboarding.
- Add Settings health/repair, Slack re-patching, and restoration support.
- Keep Settings open until explicitly closed; skip repair restarts for healthy installs.
- Fix PIN-change dialog completion and route phrase editing through the secure preload bridge.
- Make in-app update fallback overlay current sources and target the active Sidebrowser data directory.
- Correct the updater repository and verify release package checksums.
- Make the installer fail clearly when elevation or Slack patch verification
  fails instead of reporting a successful install.
- Move PIN and secret phrase actions to the toolbar main menu and parent Settings
  to Slack to avoid orphaned utility windows.
- Fix BrowserView status delivery and require confirmation before an update can restart Slack; keep update controls in the main menu.
- Return menu-action errors to the toolbar, await dialog loading, and apply phrase changes to the active Slack renderer immediately.
- Add modular profile/store, lock, tab-registry, update, search, and blocker
  modules with focused Node.js tests.
