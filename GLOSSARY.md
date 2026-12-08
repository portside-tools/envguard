# envguard

envguard is a zero-leak environment drift guard, `.env.example` syncer, and local **Env Profile** switcher CLI, MCP server, and Skill for AI coding agents.

## Language

**Env Audit**:
A zero-leak static comparison between environment keys referenced in repository source files, `.env.example`, and the active local env file (`.env.local` or `.env`).
_Avoid_: Secret dump, env reader

**Zero-Leak Invariant**:
The guarantee that `envguard` never prints, logs, or returns actual secret values anywhere in CLI output or MCP JSON — only key names, file locations, and redacted status indicators.
_Avoid_: Masked values, partial previews

**Drift Issue**:
A categorized finding reported by an **Env Audit**: `undocumented`, `missing-local`, `placeholder`, or `client-secret-leak`.
_Avoid_: Lint warning, config bug

**Env Profile**:
A repo-local `.env.<profile>` file (such as `.env.dev` or `.env.staging`, excluding `.env.example`, `.env.local`, `.env.sample`, and `.env.template`) that can be atomically copied into the active local env file once `.gitignore` protection is verified.
_Avoid_: Secret template, environment preset
