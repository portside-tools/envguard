# Enforce Zero-Leak Env Audits and Gitignore-Guarded Profile Switching

- **Status**: accepted

`envguard` parses `.env` files in memory strictly to classify each key's status (`present`, `empty`, `placeholder`, or `missing`) and discards raw values before constructing any CLI or MCP response, preserving the **Zero-Leak Invariant** so AI coding agents can diagnose `.env` drift without ever receiving secret material in their context window. Before activating an **Env Profile** (`.env.<profile>` -> `.env.local` for Next.js repos or `.env` otherwise), `envguard` verifies `.gitignore` protects `.env*` / `.env.<profile>` unless explicitly overridden with `force: true`, and performs an atomic write via temporary file rename while recording the active profile name in `.envguard.active`.
