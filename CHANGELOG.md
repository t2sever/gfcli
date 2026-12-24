# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog, and this project aims to follow Semantic Versioning.

## [3.2.2] - 2026-12-25

### Security

- Pass font paths to PowerShell as data instead of building a command string from them, and start PowerShell by its absolute path.
- Reject downloads without a recognized font signature. Previously, content such as an HTML error page was saved as a font.
- Sanitize file names built from API data.
- Update development dependencies to resolve all known `npm audit` advisories. Runtime dependencies were not affected.

### Fixed

- Fix font installation on Windows, which failed because of an incompatible `node-powershell` version. The dependency is no longer needed, and success is reported only after Windows has registered the font. Reinstalling a font no longer waits for a hidden dialog.
- Fix installs and downloads when the temp folder is on another filesystem, for example a tmpfs `/tmp` on Linux or another drive on Windows.
- Support families that are published as OpenType (`.otf`) files, such as Material Icons Round.
- Make `--refresh-cache` download the list even when a valid cache exists.
- Report unknown or empty `--variants` values instead of printing nothing, and list the available variants.
- Accept `-v regular,700` without quotes in PowerShell, which replaces the comma with a space.
- Print the reason for each failed variant, and still list the variants that succeeded.
- Report clipboard errors in `gfcli copy`, and exit with code 1 when it fails.
- Exit immediately after HTTP errors instead of waiting up to 10 seconds.
- Reject `load()` when the font list is invalid, and emit `error` when the initial download fails, instead of crashing the process.
- Ignore cached font lists that are empty, malformed, or dated in the future.
- Remove temporary folders after failed moves and after installs on Windows.

### Changed

- `installAsync()` now tries every variant and rejects with an `AggregateError` that carries partial `results`, like `saveAtAsync()`.
- Publish only the CLI and library files to npm.
- Publish prerelease tags under the `next` dist-tag.

## [3.2.1] - 2026-05-29

### Fixed

- Accept `font/ttf` and `font/sfnt` MIME types when validating downloaded TTF files, fixing installs broken by `file-type` v21 detection changes.

## [3.2.0] - 2026-05-25

### Added

- Added a cached npm update notification that checks for newer `google-font-cli` releases and can be disabled with `--no-update-notifier`, `GFCLI_NO_UPDATE_NOTIFIER`, or `NO_UPDATE_NOTIFIER`.

### Fixed

- Set the loaded flag and replace existing data when populating font lists.
- Prevent filtered `GoogleFontList` clones from triggering an initial background load.
- Validate single-font GWFH API payloads before parsing font variants.
- Hardened GitHub Actions workflow token permissions.

### Changed

- Migrated the test runner from Jest to Vitest.
- Removed unused UI dependencies.
- Refreshed development dependencies and release workflow dependencies.
- Updated README badges and development documentation.

## [3.1.1] - 2026-03-20

### Changes

- Hardened remote fetching to require HTTPS, reject insecure redirects, and enforce response size limits for both metadata and font downloads.
- Reworked font download handling to use unique temporary directories, validate MIME types from a small sniff buffer, and clean up temporary files more reliably.
- Migrated filename casing from the deprecated `pascal-case` package to `change-case`.
- Updated the Node.js support baseline to `>=20` and aligned project documentation with that requirement.
- Upgraded key dependencies, including `file-type`, `commander`, `ink`, `ora`, `react`, `jest`, `typescript`, and `node-powershell`.
- Refreshed the test suite to cover the new request security model, temp-file handling, and PascalCase filename generation.


## Before

- Sadly, we haven't had a CHANGELOG.md before; but it seems like now is a good time to begin.
