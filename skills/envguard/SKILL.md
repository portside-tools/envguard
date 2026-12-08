---
name: envguard
description: Audit .env drift without leaking secrets, sync missing code-referenced keys into .env.example, and safely switch local .env.<profile> files.
---

# envguard Workflow

Use `envguard`'s MCP tools whenever adding, removing, or debugging environment variables so you never inspect or echo raw secret values from `.env` files.

## 1. Zero-Leak Env Audit (`check_env`)

- Call `check_env` after adding new `process.env.*`, `import.meta.env.*`, or Python `os.getenv` / `os.environ.get` references, or when debugging missing config.
- Resolve all reported **Drift Issues** (`client-secret-leak`, `missing-local`, `placeholder`, `undocumented`, `unused`) before finishing.
- Never read `.env` or `.env.local` directly when `check_env` can diagnose the issue without exposing secrets.

## 2. Keep `.env.example` In Sync (`sync_env_example`)

- When `check_env` reports `undocumented` keys, call `sync_env_example` (optionally with `dryRun: true` first) to append safe `your-<lowercase-key>` placeholders without modifying existing comments or keys.

## 3. List & Switch Local Env Profiles (`list_profiles`, `switch_profile`)

- Call `list_profiles` (or `switch_profile` without `profile`) to list available `.env.<profile>` files, the active profile, target env file, and `.gitignore` protection status.
- Call `switch_profile` with `profile: "<name>"` to atomically copy `.env.<name>` to `.env.local` (Next.js) or `.env` (Expo/Node/other) and update `.envguard.active`.

## 4. Zero-Leak Key Diff (`diff_env`)

- Call `diff_env` with `fileA` and `fileB` (e.g., `.env.dev` vs `.env.staging`, or `.env.example` vs `.env.local`) to compare key names (`onlyInA`, `onlyInB`, `inBoth`) without ever exposing values.
