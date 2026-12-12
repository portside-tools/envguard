import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { checkEnv, diffEnvFiles, formatAuditMarkdown, formatEnvDiffMarkdown } from '../src/audit.js';
import { parseCheckArgs, parseDiffArgs, parseSwitchArgs, parseSyncArgs } from '../src/cli.js';
import { isClientSecretLeakKey, isPlaceholderValue, parseEnvContent } from '../src/parser.js';
import {
  formatSwitchMarkdown,
  isEnvGitignored,
  listProfiles,
  switchProfile,
} from '../src/profiles.js';
import { syncEnvExample } from '../src/sync.js';
import { createEnvguardServer } from '../src/server.js';

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'envguard-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('checkEnv - Zero-Leak Env Audit', () => {
  it('detects undocumented keys across JS/TS/Python while ignoring standard runtime keys and build dirs', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(path.join(repo, 'dist'), { recursive: true });

    writeFileSync(
      path.join(repo, 'src', 'app.ts'),
      [
        'const a = process.env.API_KEY;',
        "const b = process.env['STRIPE_TOKEN'];",
        'const c = import.meta.env.VITE_APP_URL;',
        'const env = process.env.NODE_ENV;',
        'const port = process.env.PORT;',
        'const ci = process.env.CI;',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(repo, 'src', 'worker.py'),
      [
        "import os",
        "x = os.environ.get('PY_QUEUE_URL')",
        'y = os.getenv("PY_SIGNING_KEY")',
      ].join('\n'),
      'utf8',
    );

    // Should be ignored (skipped directories)
    writeFileSync(
      path.join(repo, 'node_modules', 'pkg', 'index.js'),
      'export const ignored = process.env.NODE_MODULES_SECRET;\n',
      'utf8',
    );
    writeFileSync(
      path.join(repo, 'dist', 'bundle.js'),
      'export const built = process.env.DIST_ONLY_KEY;\n',
      'utf8',
    );

    writeFileSync(path.join(repo, '.env.example'), 'API_KEY=your-api-key\n', 'utf8');

    const report = checkEnv({ rootDir: repo });
    expect(report.codeKeys).toEqual([
      'API_KEY',
      'PY_QUEUE_URL',
      'PY_SIGNING_KEY',
      'STRIPE_TOKEN',
      'VITE_APP_URL',
    ]);

    const undocumented = report.issues
      .filter((i) => i.category === 'undocumented')
      .map((i) => i.key)
      .sort();
    expect(undocumented).toEqual([
      'PY_QUEUE_URL',
      'PY_SIGNING_KEY',
      'STRIPE_TOKEN',
      'VITE_APP_URL',
    ]);
    expect(report.ok).toBe(true); // warnings only in non-strict mode
    expect(checkEnv({ rootDir: repo, strict: true }).ok).toBe(false);
  });

  it('detects missing-local, placeholder, and client-secret-leak issues', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });

    writeFileSync(
      path.join(repo, 'src', 'config.ts'),
      [
        'export const pub = process.env.NEXT_PUBLIC_APP_URL;',
        'export const leaked = process.env.NEXT_PUBLIC_STRIPE_SECRET;',
        'export const expoLeak = process.env.EXPO_PUBLIC_SUPABASE_SERVICE_ROLE;',
        'export const viteLeak = import.meta.env.VITE_DATABASE_URL;',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(repo, '.env.example'),
      [
        'NEXT_PUBLIC_APP_URL=https://example.com',
        'NEXT_PUBLIC_STRIPE_SECRET=your-stripe-secret',
        'EXPO_PUBLIC_SUPABASE_SERVICE_ROLE=your-service-role',
        'VITE_DATABASE_URL=your-db-url',
        'MISSING_KEY=your-missing-key',
        'EMPTY_KEY=your-empty-key',
        'PLACEHOLDER_1=your-key',
        'PLACEHOLDER_2=changeme',
        'PLACEHOLDER_3=<insert-token>',
      ].join('\n'),
      'utf8',
    );

    writeFileSync(
      path.join(repo, '.env'),
      [
        'NEXT_PUBLIC_APP_URL=https://real-app.dev',
        'NEXT_PUBLIC_STRIPE_SECRET=sk_live_REAL_SECRET_DO_NOT_LEAK',
        'EXPO_PUBLIC_SUPABASE_SERVICE_ROLE=eyJhbGciOiJIUzI1NiJ9_REAL_ROLE',
        'VITE_DATABASE_URL=postgres://admin:superpass@db.internal:5432/app',
        'EMPTY_KEY=',
        'PLACEHOLDER_1=your-api-key',
        'PLACEHOLDER_2=CHANGEME',
        'PLACEHOLDER_3=<token-here>',
      ].join('\n'),
      'utf8',
    );

    const report = checkEnv({ rootDir: repo });
    expect(report.ok).toBe(false);

    const missingKeys = report.issues
      .filter((i) => i.category === 'missing-local')
      .map((i) => i.key)
      .sort();
    expect(missingKeys).toEqual(['EMPTY_KEY', 'MISSING_KEY']);

    const placeholderKeys = report.issues
      .filter((i) => i.category === 'placeholder')
      .map((i) => i.key)
      .sort();
    expect(placeholderKeys).toEqual(['PLACEHOLDER_1', 'PLACEHOLDER_2', 'PLACEHOLDER_3']);

    const leakKeys = report.issues
      .filter((i) => i.category === 'client-secret-leak')
      .map((i) => i.key)
      .sort();
    expect(leakKeys).toEqual([
      'EXPO_PUBLIC_SUPABASE_SERVICE_ROLE',
      'NEXT_PUBLIC_STRIPE_SECRET',
      'VITE_DATABASE_URL',
    ]);
  });

  it('enforces the Zero-Leak Invariant across JSON and Markdown outputs', () => {
    const repo = createTempRepo();
    const secretA = 'sk_live_ULTRA_SECRET_TOKEN_987654321';
    const secretB = 'postgres://root:NEVER_PRINT_THIS_PASS@prod.db:5432/main';

    writeFileSync(
      path.join(repo, '.env.example'),
      'STRIPE_KEY=your-stripe-key\nDATABASE_URL=your-database-url\nNEXT_PUBLIC_ADMIN_KEY=your-admin-key\n',
      'utf8',
    );
    writeFileSync(
      path.join(repo, '.env'),
      `STRIPE_KEY=${secretA}\nDATABASE_URL=${secretB}\nNEXT_PUBLIC_ADMIN_KEY=your-placeholder-admin\n`,
      'utf8',
    );

    const report = checkEnv({ rootDir: repo });
    const serialized = JSON.stringify(report);
    const markdown = formatAuditMarkdown(report);

    expect(serialized).not.toContain(secretA);
    expect(serialized).not.toContain(secretB);
    expect(markdown).not.toContain(secretA);
    expect(markdown).not.toContain(secretB);
    expect(serialized).not.toContain('your-placeholder-admin');
    expect(markdown).not.toContain('your-placeholder-admin');
  });

  it('prefers .env.local for Next.js projects when present', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, 'next.config.mjs'), 'export default {};\n', 'utf8');
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const k = process.env.APP_KEY;\n', 'utf8');
    writeFileSync(path.join(repo, '.env.example'), 'APP_KEY=your-app-key\n', 'utf8');
    writeFileSync(path.join(repo, '.env'), 'APP_KEY=placeholder\n', 'utf8');
    writeFileSync(path.join(repo, '.env.local'), 'APP_KEY=real_local_value_123\n', 'utf8');

    const report = checkEnv({ rootDir: repo });
    expect(report.localFile).toBe('.env.local');
    expect(report.issues).toHaveLength(0);
    expect(report.ok).toBe(true);
  });

  it('flags unused keys in .env.example when source files are scanned', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(path.join(repo, 'src', 'index.ts'), 'export const a = process.env.ACTIVE_KEY;\n', 'utf8');
    writeFileSync(
      path.join(repo, '.env.example'),
      'ACTIVE_KEY=your-active-key\nSTALE_LEGACY_KEY=your-legacy-key\n',
      'utf8',
    );

    const report = checkEnv({ rootDir: repo });
    expect(report.ok).toBe(true); // warning only in non-strict mode
    expect(report.summary.byCategory.unused).toBe(1);
    const unusedIssues = report.issues.filter((i) => i.category === 'unused');
    expect(unusedIssues).toHaveLength(1);
    expect(unusedIssues[0]).toMatchObject({
      category: 'unused',
      severity: 'warning',
      key: 'STALE_LEGACY_KEY',
      file: '.env.example',
      line: 2,
    });
    expect(checkEnv({ rootDir: repo, strict: true }).ok).toBe(false);
  });
});

describe('syncEnvExample', () => {
  it('supports dryRun and appends missing keys without deleting existing comments or keys', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(
      path.join(repo, 'src', 'index.ts'),
      'const a = process.env.EXISTING_KEY;\nconst b = process.env.NEW_WEBHOOK_SECRET;\nconst c = process.env.NODE_ENV;\n',
      'utf8',
    );

    const initialExample = '# Core settings\nEXISTING_KEY=keep-me\n';
    writeFileSync(path.join(repo, '.env.example'), initialExample, 'utf8');

    const dry = syncEnvExample({ rootDir: repo, dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.addedKeys).toEqual(['NEW_WEBHOOK_SECRET']);
    expect(readFileSync(path.join(repo, '.env.example'), 'utf8')).toBe(initialExample);

    const applied = syncEnvExample({ rootDir: repo });
    expect(applied.dryRun).toBe(false);
    expect(applied.addedKeys).toEqual(['NEW_WEBHOOK_SECRET']);

    const updated = readFileSync(path.join(repo, '.env.example'), 'utf8');
    expect(updated).toContain('# Core settings');
    expect(updated).toContain('EXISTING_KEY=keep-me');
    expect(updated).toContain('NEW_WEBHOOK_SECRET=your-new-webhook-secret');
    expect(updated).not.toContain('NODE_ENV=');

    // Idempotent second run
    const second = syncEnvExample({ rootDir: repo });
    expect(second.addedKeys).toEqual([]);
  });
});

describe('listProfiles & switchProfile', () => {
  it('lists valid profiles and excludes example/local/sample/template', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, '.gitignore'), '.env*\n!.env.example\n', 'utf8');
    writeFileSync(path.join(repo, '.env.example'), 'A=1\n', 'utf8');
    writeFileSync(path.join(repo, '.env.local'), 'A=1\n', 'utf8');
    writeFileSync(path.join(repo, '.env.sample'), 'A=1\n', 'utf8');
    writeFileSync(path.join(repo, '.env.template'), 'A=1\n', 'utf8');
    writeFileSync(path.join(repo, '.env.dev'), 'A=dev\n', 'utf8');
    writeFileSync(path.join(repo, '.env.staging'), 'A=staging\n', 'utf8');

    const listing = listProfiles(repo);
    expect(listing.gitignoreProtected).toBe(true);
    expect(listing.targetFile).toBe('.env');
    expect(listing.profiles.map((p) => p.name)).toEqual(['dev', 'staging']);
  });

  it('refuses to switch when .gitignore does not protect .env.* unless force is true', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
    writeFileSync(path.join(repo, '.env.dev'), 'API_KEY=dev_secret_value\n', 'utf8');

    expect(isEnvGitignored(repo, 'dev')).toBe(false);
    expect(() => switchProfile({ rootDir: repo, profile: 'dev' })).toThrow(/\.gitignore/);

    const forced = switchProfile({ rootDir: repo, profile: 'dev', force: true });
    expect(forced.ok).toBe(true);
    expect(forced.forced).toBe(true);
    expect(forced.targetFile).toBe('.env');
    expect(readFileSync(path.join(repo, '.env'), 'utf8')).toBe('API_KEY=dev_secret_value\n');
    expect(readFileSync(path.join(repo, '.envguard.active'), 'utf8').trim()).toBe('dev');

    // Zero-leak check on switch output
    expect(JSON.stringify(forced)).not.toContain('dev_secret_value');
    expect(formatSwitchMarkdown(forced)).not.toContain('dev_secret_value');
  });

  it('copies atomically to .env.local for Next.js projects and updates .envguard.active', () => {
    const repo = createTempRepo();
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'web', dependencies: { next: '^15.0.0' } }),
      'utf8',
    );
    writeFileSync(path.join(repo, '.gitignore'), '.env*\n!.env.example\n', 'utf8');
    writeFileSync(
      path.join(repo, '.env.staging'),
      'API_URL=https://staging.example.com\nSECRET=staging_secret_xyz\n',
      'utf8',
    );

    const res = switchProfile({ rootDir: repo, profile: 'staging' });
    expect(res.ok).toBe(true);
    expect(res.targetFile).toBe('.env.local');
    expect(res.keyCount).toBe(2);
    expect(readFileSync(path.join(repo, '.env.local'), 'utf8')).toContain(
      'API_URL=https://staging.example.com',
    );
    expect(readFileSync(path.join(repo, '.envguard.active'), 'utf8').trim()).toBe('staging');
    expect(listProfiles(repo).activeProfile).toBe('staging');
  });
});

describe('CLI arg parsers', () => {
  it('parses check, sync, and switch flags', () => {
    expect(parseCheckArgs(['--dir', './app', '--strict', '--json'])).toEqual({
      rootDir: './app',
      strict: true,
      json: true,
    });
    expect(parseSyncArgs(['--dir', './app', '--dry-run', '--json'])).toEqual({
      rootDir: './app',
      dryRun: true,
      json: true,
    });
    expect(parseSwitchArgs(['staging', '--dir', './app', '--force', '--json'])).toEqual({
      profile: 'staging',
      rootDir: './app',
      list: false,
      force: true,
      json: true,
    });
    expect(parseSwitchArgs(['--list'])).toEqual({
      list: true,
      force: false,
      json: false,
    });
    expect(parseDiffArgs(['.env.dev', '.env.staging', '--dir', './app', '--json'])).toEqual({
      fileA: '.env.dev',
      fileB: '.env.staging',
      rootDir: './app',
      json: true,
    });
  });
});

describe('diffEnvFiles - Zero-Leak Key Diff', () => {
  it('returns onlyInA, onlyInB, and inBoth without ever leaking values', () => {
    const repo = createTempRepo();
    const secretDev = 'sk_dev_SUPER_SECRET_11111';
    const secretStaging = 'sk_staging_TOP_SECRET_99999';

    writeFileSync(
      path.join(repo, '.env.dev'),
      `SHARED_KEY=${secretDev}\nDEV_ONLY=dev_secret_value\n`,
      'utf8',
    );
    writeFileSync(
      path.join(repo, '.env.staging'),
      `SHARED_KEY=${secretStaging}\nSTAGING_ONLY=staging_secret_value\n`,
      'utf8',
    );

    const diff = diffEnvFiles(repo, '.env.dev', '.env.staging');
    expect(diff).toEqual({
      fileA: '.env.dev',
      fileB: '.env.staging',
      onlyInA: ['DEV_ONLY'],
      onlyInB: ['STAGING_ONLY'],
      inBoth: ['SHARED_KEY'],
    });

    const serialized = JSON.stringify(diff);
    const md = formatEnvDiffMarkdown(diff);
    expect(serialized).not.toContain(secretDev);
    expect(serialized).not.toContain(secretStaging);
    expect(serialized).not.toContain('dev_secret_value');
    expect(serialized).not.toContain('staging_secret_value');
    expect(md).not.toContain(secretDev);
    expect(md).not.toContain(secretStaging);
    expect(md).toContain('DEV_ONLY');
    expect(md).toContain('STAGING_ONLY');
  });

  it('rejects paths that escape rootDir', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, '.env.dev'), 'A=1\n', 'utf8');

    expect(() => diffEnvFiles(repo, '../outside.env', '.env.dev')).toThrow(/escapes repository root/);
    expect(() => diffEnvFiles(repo, '.env.dev', '../outside.env')).toThrow(/escapes repository root/);
  });
});

describe('Hardening regressions', () => {
  it('does not treat .env.*.local in .gitignore as protecting .env.<profile> or .env', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, '.gitignore'), '.env.*.local\n', 'utf8');
    writeFileSync(path.join(repo, '.env.dev'), 'API_KEY=real_val\n', 'utf8');

    expect(isEnvGitignored(repo, 'dev')).toBe(false);
    expect(() => switchProfile({ rootDir: repo, profile: 'dev' })).toThrow(/\.gitignore/);
  });

  it('detects NEXT_PUBLIC_STRIPE_API_KEY leak while allowlisting NEXT_PUBLIC_SUPABASE_ANON_KEY', () => {
    expect(isClientSecretLeakKey('NEXT_PUBLIC_STRIPE_API_KEY')).toBe(true);
    expect(isClientSecretLeakKey('REACT_APP_WEBHOOK_URL')).toBe(true);
    expect(isClientSecretLeakKey('NEXT_PUBLIC_SUPABASE_ANON_KEY')).toBe(false);
    expect(isClientSecretLeakKey('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY')).toBe(false);
    expect(isClientSecretLeakKey('VITE_RSA_PUBLIC_KEY')).toBe(false);
  });

  it('does not false-positive on random tokens containing xxx while flagging real placeholders', () => {
    expect(isPlaceholderValue('eyJhbGciOiJxxx1234567890abcdef')).toBe(false);
    expect(isPlaceholderValue('sk_live_abcxxxdef987')).toBe(false);
    expect(isPlaceholderValue('xxx')).toBe(true);
    expect(isPlaceholderValue('XXXX')).toBe(true);
    expect(isPlaceholderValue('your_api_key')).toBe(true);
    expect(isPlaceholderValue('replace_me')).toBe(true);
    expect(isPlaceholderValue('change_me')).toBe(true);
    expect(isPlaceholderValue('dummy')).toBe(true);

    const parsed = parseEnvContent('FOO="real # value" # inline comment\nBAR="your_key" # note\n');
    expect(parsed.get('FOO')?.status).toBe('present');
    expect(parsed.get('BAR')?.status).toBe('placeholder');
  });

  it('rejects invalid profile names like . and ../evil', () => {
    const repo = createTempRepo();
    writeFileSync(path.join(repo, '.gitignore'), '.env*\n', 'utf8');

    expect(() => switchProfile({ rootDir: repo, profile: '.' })).toThrow(/Invalid profile name/);
    expect(() => switchProfile({ rootDir: repo, profile: '..' })).toThrow(/Invalid profile name/);
    expect(() => switchProfile({ rootDir: repo, profile: '../evil' })).toThrow(/Invalid profile name/);
    expect(() => switchProfile({ rootDir: repo, profile: '.hidden' })).toThrow(/Invalid profile name/);
  });

  it('supports optional chaining, destructuring, and skips commented lines', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(
      path.join(repo, 'src', 'env.ts'),
      [
        '// const ignored = process.env.COMMENTED_OUT_KEY;',
        'const a = process.env?.OPTIONAL_CHAIN_KEY;',
        'const { DESTRUCTURED_A, DESTRUCTURED_B = "x" } = process.env;',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(path.join(repo, '.env.example'), '', 'utf8');

    const report = checkEnv({ rootDir: repo });
    expect(report.codeKeys).toEqual(['DESTRUCTURED_A', 'DESTRUCTURED_B', 'OPTIONAL_CHAIN_KEY']);
  });
});

describe('envguard MCP server compact responses', () => {
  it('returns minified JSON without markdown, omits codeKeys in check_env, and uses inBothCount in diff_env', async () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(path.join(repo, 'src', 'app.ts'), 'const k = process.env.MY_API_KEY;\n', 'utf8');
    writeFileSync(path.join(repo, '.gitignore'), '.env*\n', 'utf8');
    writeFileSync(path.join(repo, '.env.example'), 'SHARED_A=1\nSHARED_B=2\n', 'utf8');
    writeFileSync(path.join(repo, '.env.dev'), 'SHARED_A=1\nSHARED_B=2\nDEV_ONLY=3\n', 'utf8');
    writeFileSync(path.join(repo, '.env.prod'), 'SHARED_A=1\nSHARED_B=2\nPROD_ONLY=4\n', 'utf8');

    const server = createEnvguardServer(repo);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const callToolJson = async (name: string, args: Record<string, unknown>) => {
        const res = await client.callTool({ name, arguments: args });
        const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
        expect(text).not.toContain('\n');
        const parsed = JSON.parse(text) as Record<string, unknown>;
        expect(parsed).not.toHaveProperty('markdown');
        return parsed;
      };

      const check = await callToolJson('check_env', { rootDir: repo });
      expect(check).not.toHaveProperty('codeKeys');
      expect(check).toHaveProperty('rootDir');
      expect(check).toHaveProperty('ok');
      expect(check).toHaveProperty('exampleFile');
      expect(check).toHaveProperty('summary');
      expect(check).toHaveProperty('issues');

      const sync = await callToolJson('sync_env_example', { rootDir: repo, dryRun: true });
      expect(sync.ok).toBe(true);
      expect(sync.addedKeys).toEqual(['MY_API_KEY']);

      const listed = await callToolJson('list_profiles', { rootDir: repo });
      expect(listed.gitignoreProtected).toBe(true);

      const switched = await callToolJson('switch_profile', { rootDir: repo, profile: 'dev' });
      expect(switched.ok).toBe(true);
      expect(switched.profile).toBe('dev');

      const diff = await callToolJson('diff_env', {
        rootDir: repo,
        fileA: '.env.dev',
        fileB: '.env.prod',
      });
      expect(diff).not.toHaveProperty('inBoth');
      expect(diff.inBothCount).toBe(2);
      expect(diff.onlyInA).toEqual(['DEV_ONLY']);
      expect(diff.onlyInB).toEqual(['PROD_ONLY']);

      // Reject multi-repo container directories lacking .git, package.json, or .env*
      const containerDir = createTempRepo();
      mkdirSync(path.join(containerDir, 'repo-a', '.git'), { recursive: true });
      const errRes = await client.callTool({
        name: 'check_env',
        arguments: { rootDir: containerDir },
      });
      expect(errRes.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('Bun/Deno env scanning and allowlist suppressions', () => {
  it('scans Bun.env and Deno.env.get references', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(
      path.join(repo, 'src', 'runtime.ts'),
      [
        `const a = Bun.env.BUN_API_KEY;`,
        `const b = Bun.env['BUN_SECRET_TOKEN'];`,
        `const c = Deno.env.get('DENO_DB_URL');`,
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      path.join(repo, '.env.example'),
      'BUN_API_KEY=\nBUN_SECRET_TOKEN=\nDENO_DB_URL=\n',
      'utf8',
    );

    const report = checkEnv({ rootDir: repo });
    expect(report.codeKeys).toEqual(['BUN_API_KEY', 'BUN_SECRET_TOKEN', 'DENO_DB_URL']);
    expect(report.issues).toHaveLength(0);
  });

  it('supports .envguard.json ignoreKeys/ignoreUnused and inline envguard-ignore directives', () => {
    const repo = createTempRepo();
    mkdirSync(path.join(repo, 'src'), { recursive: true });
    writeFileSync(
      path.join(repo, '.envguard.json'),
      JSON.stringify({
        ignoreKeys: ['IGNORED_GLOBAL_KEY'],
        ignoreUnused: ['CONFIG_UNUSED_KEY'],
      }),
      'utf8',
    );
    writeFileSync(
      path.join(repo, '.env.example'),
      [
        'USED_KEY=1',
        'CONFIG_UNUSED_KEY=1',
        'INLINE_DYNAMIC_A=1',
        'EXAMPLE_IGNORED=1 # envguard-ignore',
        'IGNORED_GLOBAL_KEY=1',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      path.join(repo, '.env'),
      'USED_KEY=real\nCONFIG_UNUSED_KEY=real\nINLINE_DYNAMIC_A=real\nEXAMPLE_IGNORED=real\n',
      'utf8',
    );
    writeFileSync(
      path.join(repo, 'src', 'app.ts'),
      [
        `const u = process.env.USED_KEY;`,
        `const temp = process.env.SUPPRESSED_STATIC_KEY; // envguard-ignore`,
        `const dyn = (name: string) => process.env[name]; // envguard-ignore: INLINE_DYNAMIC_A`,
        `const g = process.env.IGNORED_GLOBAL_KEY;`,
      ].join('\n'),
      'utf8',
    );

    const report = checkEnv({ rootDir: repo });
    expect(report.issues).toHaveLength(0);
  });
});
