# Changelog

All notable changes to this project will be documented in this file.

## [0.3.1] - 2026-12-12

### Features

- implement v0.3.1 issues (#4-#8) (#10)
- compact MCP responses and fix README tool/category counts (#3)

### Bug Fixes

- apply 0.3.x fixes, backfill changelog, and use CHANGELOG.md in release workflow

## [0.3.0] - 2026-12-08

### Features

- **Zero-Leak Key Diff (`diff_env` & `envguard diff`)**:
  - Added the `diff_env` MCP tool and `envguard diff <fileA> <fileB> [--dir <path>] [--json]` CLI command to compare key names between any two repository-contained env files (`onlyInA`, `onlyInB`, `inBoth`) without ever exposing secret values.
- **Unused Key Detection (`unused`)**:
  - Extended `check_env` / `envguard check` with `unused` drift warnings for keys declared in `.env.example` that are never referenced in scanned source files.
- **Profile Listing Tool (`list_profiles` & `envguard switch --list`)**:
  - Added the `list_profiles` MCP tool (alongside `envguard switch --list`) to inspect available `.env.<profile>` files, the active profile from `.envguard.active`, the target env file (`.env.local` vs `.env`), and `.gitignore` protection status.
- **CLI Version & Release Automation**:
  - Added `--version` / `-v` to print the package version and added a tag-triggered GitHub Actions release workflow (`.github/workflows/release.yml`) that reads release notes from `CHANGELOG.md`.

### Bug Fixes

- Skipped test directories (`test`, `tests`, `__tests__`, etc.) and `*.test.*` / `*.spec.*` files during static env code scans so test fixtures do not trigger false `undocumented` drift issues.
- Stripped `//`, `/* ... */`, and Python `#` comments while preserving quoted strings during source scanning, and tightened profile switching and root directory validation.

## [0.2.0] - 2026-12-08

### Bug Fixes

- **Gitignore, Leak Detection & Write Hardening**:
  - Hardened `.gitignore` protection checks before `switch_profile` overwrites local `.env` / `.env.local` files and switched `.env.example` syncing and profile swaps to atomic file writes.
  - Hardened `client-secret-leak` detection (`NEXT_PUBLIC_`, `EXPO_PUBLIC_`, and `VITE_` keys containing `SECRET`, `SERVICE_ROLE`, `PRIVATE_KEY`, `PASSWORD`, `DATABASE_URL`, or `ADMIN_KEY`), enforced symlink/path confinement (`realpathSync`) and a 1 MiB file size cap, and added optional-chaining (`process.env?.KEY`, `import.meta.env?.KEY`) scanning.
  - Hardened GitHub Actions CI and release workflows.
- **Encoding & Repository Metadata**:
  - Restored clean UTF-8 encoding in `README.md` and `package.json` and updated repository/CI URLs to the `portside-tools` organization.

## [0.1.0] - 2026-12-08

### Features

- **Zero-Leak Env Parser (`src/parser.ts`)**:
  - Classifies `.env` entries into `present`, `empty`, or `placeholder` in memory and discards raw values before any CLI output or MCP JSON is constructed.
- **Static Code Scanner & Auditor (`src/audit.ts`)**:
  - Scans `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, and `.py` files for `process.env.*`, `import.meta.env.*`, `os.environ.get(...)`, and `os.getenv(...)` references, flagging `undocumented`, `missing-local`, `placeholder`, and `client-secret-leak` drift issues.
- **Non-Destructive `.env.example` Syncer (`src/sync.ts`)**:
  - Appends missing code-referenced keys with `your-<lowercase-key>` placeholders while preserving existing comments and keys (supports `--dry-run` / `dryRun: true`).
- **Gitignore-Guarded Profile Switcher (`src/profiles.ts`)**:
  - Discovers `.env.<profile>` files, verifies `.gitignore` protection (unless `--force` / `force: true`), copies atomically to `.env.local` or `.env`, and records the active profile in `.envguard.active`.
- **CLI, Stdio MCP Server & Agent Skill**:
  - Added `envguard check`, `envguard sync`, `envguard switch`, and `envguard mcp` CLI commands (`src/cli.ts`, `src/index.ts`), `check_env`, `sync_env_example`, and `switch_profile` MCP tools (`src/server.ts`), `skills/envguard/SKILL.md`, and the Vitest suite (`test/envguard.test.ts`).

[0.3.1]: https://github.com/portside-tools/envguard/compare/v0.3.0...v0.3.1
