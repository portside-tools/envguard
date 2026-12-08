# Invariants

## Keep stdout clean in MCP server and core modules
- **paths**: `src/types.ts`, `src/parser.ts`, `src/audit.ts`, `src/sync.ts`, `src/profiles.ts`, `src/lib.ts`, `src/server.ts`
- **forbid**: `/console\.log\(/`
- **reason**: MCP stdio transport uses stdout for JSON-RPC frames; never write console.log from core or server modules.
