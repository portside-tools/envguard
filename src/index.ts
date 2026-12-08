#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { checkEnv, diffEnvFiles, formatAuditMarkdown, formatEnvDiffMarkdown } from './audit.js';
import { parseCheckArgs, parseDiffArgs, parseSwitchArgs, parseSyncArgs } from './cli.js';
import {
  formatProfilesMarkdown,
  formatSwitchMarkdown,
  listProfiles,
  switchProfile,
} from './profiles.js';
import { createEnvguardServer } from './server.js';
import { formatSyncMarkdown, syncEnvExample } from './sync.js';

const USAGE = `envguard - Zero-leak .env drift guard, .env.example syncer, and local profile switcher

Usage:
  envguard                Start the MCP server over stdio
  envguard mcp            Start the MCP server over stdio
  envguard check [--dir <path>] [--strict] [--json]
                          Audit env references against .env.example and local .env/.env.local
  envguard sync [--dir <path>] [--dry-run] [--json]
                          Append missing code-referenced keys to .env.example
  envguard switch [<profile>] [--dir <path>] [--list] [--force] [--json]
                          List or atomically switch local .env.<profile> files
  envguard diff <fileA> <fileB> [--dir <path>] [--json]
                          Zero-leak key-only diff between two env files`;

async function main(): Promise<void> {
  const [, , command, ...args] = process.argv;
  const defaultRoot = process.cwd();

  if (command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }

  if (command === 'check') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseCheckArgs(args);
    const report = checkEnv({
      rootDir: parsed.rootDir ?? defaultRoot,
      strict: parsed.strict,
    });
    console.log(parsed.json ? JSON.stringify(report, null, 2) : formatAuditMarkdown(report));
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  if (command === 'sync') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseSyncArgs(args);
    const result = syncEnvExample({
      rootDir: parsed.rootDir ?? defaultRoot,
      dryRun: parsed.dryRun,
    });
    console.log(parsed.json ? JSON.stringify(result, null, 2) : formatSyncMarkdown(result));
    return;
  }

  if (command === 'switch') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseSwitchArgs(args);
    const rootDir = parsed.rootDir ?? defaultRoot;
    if (parsed.list || !parsed.profile) {
      const listing = listProfiles(rootDir);
      console.log(
        parsed.json ? JSON.stringify(listing, null, 2) : formatProfilesMarkdown(listing),
      );
      return;
    }
    const result = switchProfile({
      rootDir,
      profile: parsed.profile,
      force: parsed.force,
    });
    console.log(parsed.json ? JSON.stringify(result, null, 2) : formatSwitchMarkdown(result));
    return;
  }

  if (command === 'diff') {
    if (args.includes('--help') || args.includes('-h')) {
      console.log(USAGE);
      return;
    }
    const parsed = parseDiffArgs(args);
    const diff = diffEnvFiles(parsed.rootDir ?? defaultRoot, parsed.fileA, parsed.fileB);
    console.log(parsed.json ? JSON.stringify(diff, null, 2) : formatEnvDiffMarkdown(diff));
    return;
  }

  if (!command || command === 'mcp') {
    const server = createEnvguardServer(defaultRoot);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return;
  }

  console.error(`Unknown command: ${command}\nRun "envguard --help" for usage.`);
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
