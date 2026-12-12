import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkEnv, diffEnvFiles } from './audit.js';
import { listProfiles, switchProfile } from './profiles.js';
import { syncEnvExample } from './sync.js';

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
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
  }
  const hasGitOrPkg =
    existsSync(path.join(rootDir, '.git')) || existsSync(path.join(rootDir, 'package.json'));
  const hasEnvFile =
    hasGitOrPkg ||
    readdirSync(rootDir).some((entry) => entry === '.env' || entry.startsWith('.env.'));
  if (!hasEnvFile) {
    throw new Error(
      `Directory "${rootDir}" does not appear to be a repository root (missing .git, package.json, or .env* files). Pass a specific repository rootDir instead of a multi-repo container directory.`,
    );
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
        const { codeKeys: _codeKeys, ...compactReport } = report;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(compactReport),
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
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result),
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
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(listing),
              },
            ],
          };
        }

        const result = switchProfile({ rootDir: root, profile, force });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result),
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
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(listing),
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
        const { inBoth, ...diffRest } = diffEnvFiles(root, fileA, fileB);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ...diffRest, inBothCount: inBoth.length }),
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
