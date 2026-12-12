import { existsSync, readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkEnv, diffEnvFiles, formatAuditMarkdown, formatEnvDiffMarkdown } from './audit.js';
import {
  formatProfilesMarkdown,
  formatSwitchMarkdown,
  listProfiles,
  switchProfile,
} from './profiles.js';
import { formatSyncMarkdown, syncEnvExample } from './sync.js';

export function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

const PKG_VERSION = readPackageVersion();

export function assertRootExists(rootDir: string): void {
  if (!existsSync(rootDir)) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
  }
}

function errorResult(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text }],
  };
}

/**
 * Create an envguard MCP server bound to a default repository root.
 */
export function createEnvguardServer(defaultRoot = process.cwd()): McpServer {
  const server = new McpServer({
    name: 'envguard',
    version: PKG_VERSION,
  });

  server.registerTool(
    'check_env',
    {
      title: 'Zero-Leak Env Audit',
      description:
        'Statically scan repository source files and compare env keys against .env.example and the active local env file (.env.local / .env). Flags undocumented keys, missing-local keys, placeholders, client-secret-leaks, and unused .env.example keys without ever returning secret values.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        strict: z
          .boolean()
          .default(false)
          .describe('Treat warnings (undocumented, placeholder) as failures.'),
      },
    },
    async ({ rootDir, strict }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const report = checkEnv({ rootDir: root, strict });
        const markdown = formatAuditMarkdown(report);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...report, markdown }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'sync_env_example',
    {
      title: 'Sync .env.example',
      description:
        'Append missing code-referenced environment keys to .env.example with safe placeholder values without deleting existing keys or comments.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        dryRun: z
          .boolean()
          .default(false)
          .describe('Preview keys that would be appended without modifying .env.example.'),
      },
    },
    async ({ rootDir, dryRun }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const result = syncEnvExample({ rootDir: root, dryRun });
        const markdown = formatSyncMarkdown(result);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...result, markdown }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'switch_profile',
    {
      title: 'Switch Local Env Profile',
      description:
        'List available repo-local .env.<profile> files (when profile is omitted) or atomically switch to a named profile after verifying .gitignore protection.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        profile: z
          .string()
          .optional()
          .describe('Profile name to activate (e.g. "dev", "staging"). Omit to list available profiles.'),
        force: z
          .boolean()
          .default(false)
          .describe('Bypass the .gitignore protection check if explicitly intended.'),
      },
    },
    async ({ rootDir, profile, force }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);

        if (!profile) {
          const listing = listProfiles(root);
          const markdown = formatProfilesMarkdown(listing);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ ...listing, markdown }, null, 2),
              },
            ],
          };
        }

        const result = switchProfile({ rootDir: root, profile, force });
        const markdown = formatSwitchMarkdown(result);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...result, markdown }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'list_profiles',
    {
      title: 'List Local Env Profiles',
      description:
        'List available repo-local .env.<profile> files, the active profile, the target env file (.env.local or .env), and .gitignore protection status.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
      },
    },
    async ({ rootDir }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const listing = listProfiles(root);
        const markdown = formatProfilesMarkdown(listing);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...listing, markdown }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    'diff_env',
    {
      title: 'Zero-Leak Env Key Diff',
      description:
        'Compare key names between two env files inside the repository (e.g. .env.dev vs .env.staging or .env.example vs .env.local). Strictly returns key names only — NEVER values.',
      inputSchema: {
        rootDir: z
          .string()
          .optional()
          .describe('Repository root directory (defaults to current working directory).'),
        fileA: z
          .string()
          .describe('First env file path relative to rootDir (e.g. ".env.dev").'),
        fileB: z
          .string()
          .describe('Second env file path relative to rootDir (e.g. ".env.staging").'),
      },
    },
    async ({ rootDir, fileA, fileB }) => {
      try {
        const root = rootDir ?? defaultRoot;
        assertRootExists(root);
        const diff = diffEnvFiles(root, fileA, fileB);
        const markdown = formatEnvDiffMarkdown(diff);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...diff, markdown }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
