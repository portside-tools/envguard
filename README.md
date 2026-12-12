<p align="center">
  <img src="assets/envguard-pixel.svg" alt="envguard" width="112" height="112" />
</p>

# envguard — Zero-Leak `.env` Drift Guard, `.env.example` Syncer & Local Profile Switcher

[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?style=flat&logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP SDK](https://img.shields.io/badge/MCP-SDK_1.32-111111?style=flat&logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io/)
[![Zod](https://img.shields.io/badge/Zod-4.6-3E67B1?style=flat&logo=zod&logoColor=white)](https://zod.dev/)
[![Vitest](https://img.shields.io/badge/Vitest-5.1-6E9F18?style=flat&logo=vitest&logoColor=white)](https://vitest.dev/)
[![GitHub Actions](https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat&logo=githubactions&logoColor=white)](https://github.com/portside-tools/envguard/actions)
[![Agent-Agnostic](https://img.shields.io/badge/Agents-Antigravity_%7C_Claude_%7C_Cursor-6C47FF?style=flat)](https://modelcontextprotocol.io/)

An agent-agnostic **CLI, MCP server, and Skill bundle** that audits `.env` drift without ever exposing secret values, keeps `.env.example` synced with code references, and safely switches local `.env.<profile>` files.

---

## Why It Exists

When humans and AI coding agents work on web, mobile, and backend apps:
- Reading `.env` or `.env.local` directly to debug missing variables leaks raw API keys and database passwords into agent context windows and logs.
- New `process.env.*` / `import.meta.env.*` / `os.getenv(...)` keys routinely drift out of `.env.example`, breaking teammates and fresh checkouts.
- Prefixing a secret with `NEXT_PUBLIC_`, `EXPO_PUBLIC_`, or `VITE_` silently ships credentials into client bundles.
- Manually copying `.env.dev` or `.env.staging` over `.env.local` is error-prone and dangerous if `.gitignore` isn't protecting `.env.*`.

`envguard` solves all four with a strict **Zero-Leak Invariant**: raw values are classified in memory and discarded before any CLI output or MCP JSON is constructed.

---

## Core Design

- **Zero-Leak Env Audit (`check_env`)**:
  - Statically scans `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, and `.py` source files (skipping `node_modules`, `dist`, `.next`, `.git`, `build`, `coverage`) for `process.env.KEY`, `process.env['KEY']`, `import.meta.env.KEY`, `os.environ.get('KEY')`, and `os.getenv('KEY')`.
  - Compares code keys against `.env.example` and the active local env file (`.env.local` for Next.js repos when present, else `.env`).
  - Flags 5 concrete **Drift Issues**:
    1. `undocumented` — key referenced in code but missing from `.env.example` (ignoring standard runtime keys like `NODE_ENV`, `CI`, `PATH`, `PWD`, `HOME`, `VERCEL`, `PORT`, `DEBUG`, `TZ`).
    2. `missing-local` — key in `.env.example` missing or empty in `.env`/`.env.local`.
    3. `placeholder` — value in `.env`/`.env.local` still matches placeholder patterns (`your-`, `placeholder`, `changeme`, `xxx`, `replace-me`, `todo`, `<...>`).
    4. `client-secret-leak` — `NEXT_PUBLIC_`, `EXPO_PUBLIC_`, or `VITE_` key containing `SECRET`, `SERVICE_ROLE`, `PRIVATE_KEY`, `PASSWORD`, `DATABASE_URL`, or `ADMIN_KEY`.
    5. `unused` — key declared in `.env.example` that is never referenced in scanned source files (warning).
- **Zero-Leak Key Diff (`diff_env`)**:
  - Compares key names between any two repository-contained env files (`onlyInA`, `onlyInB`, `inBoth`) without ever exposing secret values.
- **Non-Destructive `.env.example` Sync (`sync_env_example`)**:
  - Appends missing code-referenced keys with `your-<lowercase-key>` placeholders without modifying existing comments or keys; supports `--dry-run` / `dryRun: true`.
- **Gitignore-Guarded Profile Switching (`switch_profile`)**:
  - Discovers repo-local `.env.<profile>` files (excluding `.env.example`, `.env.local`, `.env.sample`, `.env.template`).
  - Verifies `.gitignore` protects `.env.*` / `.env.<profile>` before switching (refuses unless `force: true`).
  - Atomically copies `.env.<profile>` to `.env.local` (Next.js) or `.env` (Expo/Node/other) and records the active profile name in `.envguard.active`.

---

## MCP Tools

| Tool | When to Call | What It Returns |
|---|---|---|
| `check_env` | After adding env vars or debugging missing config (`strict` optional) | Zero-leak **Env Audit** report (counts, categorized **Drift Issues**, file/line locations, Markdown) |
| `sync_env_example` | When `check_env` flags `undocumented` keys (`dryRun` optional) | Keys appended to `.env.example` with safe placeholders |
| `list_profiles` | To inspect available `.env.<profile>` files and `.gitignore` protection | Available profiles, active profile, target env file, and gitignore status |
| `switch_profile` | To list or activate local `.env.<profile>` files (`profile`, `force` optional) | Available profiles or atomic switch confirmation with key count (values redacted) |
| `diff_env` | To compare key names between two env files (`fileA`, `fileB`) | Strictly key-only diff (`onlyInA`, `onlyInB`, `inBoth`) — never values |

---

## CLI Usage

```bash
# Audit env references, .env.example, and active local env file (zero-leak)
envguard check [--dir <path>] [--strict] [--json]

# Append missing code-referenced keys to .env.example
envguard sync [--dir <path>] [--dry-run] [--json]

# List or switch local .env.<profile> files
envguard switch [<profile>] [--dir <path>] [--list] [--force] [--json]

# Zero-leak key-only diff between two env files
envguard diff <fileA> <fileB> [--dir <path>] [--json]

# Start the MCP server over stdio
envguard mcp
```

### Monorepo Usage

In monorepos (e.g. Turborepo / pnpm / Nx workspaces), target each app or package directory explicitly with `--dir` in CLI commands or `rootDir` in MCP tool calls instead of passing a multi-repo container directory:

```bash
# Audit and sync a specific workspace app
envguard check --dir apps/web
envguard sync --dir apps/web
envguard switch dev --dir apps/web
```

When calling MCP tools (`check_env`, `sync_env_example`, `list_profiles`, `switch_profile`, `diff_env`), pass `"rootDir": "/absolute/path/to/monorepo/apps/web"` so `envguard` reads that app's `.env.example`, `.env*`, and source files.

---

## Setup

### 1. Run via `npx` or Build Locally

```bash
npx @saksia/envguard check
```

Or from source:

```bash
npm install
npm run build
npm link
envguard check
```

### 2. Register MCP Server

Add `"envguard"` to your MCP client config (e.g., `~/.gemini/config/mcp_config.json`, Claude Code, or Cursor):

```json
{
  "mcpServers": {
    "envguard": {
      "command": "node",
      "args": ["/absolute/path/to/envguard/dist/index.js"]
    }
  }
}
```

### 3. Make Env Audits Automatic

Add this snippet to your project's `AGENTS.md` / `CLAUDE.md` or global `GEMINI.md`:

```markdown
## envguard

When adding or debugging environment variables:
1. Call envguard's `check_env` MCP tool instead of reading `.env` files directly.
2. Call `sync_env_example` when new code-referenced keys are undocumented, and `switch_profile` when changing local `.env.<profile>` environments.
```

---

## Architecture

1. **Zero-Leak Env Parser** (`src/parser.ts`): Classifies `.env` entries into `present`, `empty`, or `placeholder` in memory and discards raw values before returning.
2. **Static Scanner & Auditor** (`src/audit.ts`): Scans JS/TS/Python source files for env references and evaluates all 5 **Drift Issue** categories.
3. **`.env.example` Syncer** (`src/sync.ts`): Appends missing code keys with `your-<lowercase-key>` placeholders while preserving existing comments and keys.
4. **Profile Switcher** (`src/profiles.ts`): Lists `.env.<profile>` files, enforces `.gitignore` protection, performs atomic file swaps, and updates `.envguard.active`.
5. **CLI, MCP Server & Skill** (`src/cli.ts`, `src/server.ts`, `src/index.ts`, `skills/envguard/SKILL.md`): Exposes `check_env`, `sync_env_example`, `list_profiles`, `switch_profile`, and `diff_env` over stdio MCP and CLI subcommands.
