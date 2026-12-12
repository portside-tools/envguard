import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { isNextJsProject, parseEnvFile, readActiveProfile } from './parser.js';
import type {
  ListProfilesResult,
  ProfileInfo,
  SwitchProfileOptions,
  SwitchProfileResult,
} from './types.js';

const EXCLUDED_PROFILE_NAMES = new Set<string>([
  'example',
  'local',
  'sample',
  'template',
]);

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const ACTIVE_PROFILE_FILE = '.envguard.active';

/**
 * Resolve the target active local env filename for a repo (`.env.local` for Next.js, else `.env`).
 */
export function resolveProfileTargetFile(rootDir: string): '.env.local' | '.env' {
  return isNextJsProject(rootDir) ? '.env.local' : '.env';
}

function isInsideGitRepo(absRoot: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: absRoot,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function isPathGitIgnoredStatic(lines: string[], filename: string): boolean {
  let ignored = false;

  for (const rawRule of lines) {
    const isNegated = rawRule.startsWith('!');
    const rule = (isNegated ? rawRule.slice(1) : rawRule).replace(/^\/+/, '');

    const matchesExact = rule === filename;
    const matchesEnvStar = rule === '.env*' || rule === '*.env*';
    const matchesEnvDotStar = rule === '.env.*' && filename.startsWith('.env.');
    const matchesEnvDotLocal =
      rule === '.env.*.local' &&
      filename.startsWith('.env.') &&
      filename.endsWith('.local') &&
      filename !== '.env.local';

    if (matchesExact || matchesEnvStar || matchesEnvDotStar || matchesEnvDotLocal) {
      ignored = !isNegated;
    }
  }

  return ignored;
}

/**
 * Verify that `.gitignore` protects the source profile file (`.env.<profile>`),
 * the target active local env file (`.env` / `.env.local`), and `.envguard.active` from being committed.
 */
export function isEnvGitignored(rootDir: string, profile?: string): boolean {
  const absRoot = path.resolve(rootDir);
  const targetFile = resolveProfileTargetFile(absRoot);
  const sourceFile = profile ? `.env.${profile}` : '.env.envguard-probe';
  const filesToCheck = Array.from(new Set([sourceFile, targetFile, ACTIVE_PROFILE_FILE]));

  if (isInsideGitRepo(absRoot)) {
    for (const file of filesToCheck) {
      try {
        execFileSync('git', ['check-ignore', '-q', '--', file], {
          cwd: absRoot,
          stdio: 'ignore',
        });
      } catch {
        return false;
      }
    }
    return true;
  }

  const gitignorePath = path.join(absRoot, '.gitignore');
  if (!existsSync(gitignorePath)) {
    return false;
  }

  const lines = readFileSync(gitignorePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  return filesToCheck.every((file) => isPathGitIgnoredStatic(lines, file));
}

/**
 * List available repo-local `.env.<profile>` files, excluding example/local/sample/template.
 */
export function listProfiles(rootDir: string): ListProfilesResult {
  const absRoot = path.resolve(rootDir);
  const targetFile = resolveProfileTargetFile(absRoot);
  const activeProfile = readActiveProfile(absRoot);
  const gitignoreProtected = isEnvGitignored(absRoot);

  const entries = readdirSync(absRoot, { withFileTypes: true });
  const profiles: ProfileInfo[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!entry.name.startsWith('.env.')) continue;

    const name = entry.name.slice('.env.'.length);
    if (!name || EXCLUDED_PROFILE_NAMES.has(name.toLowerCase())) continue;
    if (name.includes('.envguard.tmp.')) continue;

    profiles.push({
      name,
      file: entry.name,
      active: activeProfile === name,
    });
  }

  profiles.sort((a, b) => a.name.localeCompare(b.name));

  return {
    rootDir: absRoot,
    targetFile,
    activeProfile,
    gitignoreProtected,
    profiles,
  };
}

function writeFileAtomic(targetPath: string, content: string): void {
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.envguard.tmp.${process.pid}.${suffix}`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup
      }
    }
    throw err;
  }
}

/**
 * Atomically copy `.env.<profile>` to the active local env file (`.env.local` for Next.js, else `.env`)
 * and record the active profile name in `.envguard.active`.
 */
export function switchProfile(options: SwitchProfileOptions): SwitchProfileResult {
  const absRoot = path.resolve(options.rootDir);
  const profile = options.profile.trim();
  const force = Boolean(options.force);

  if (!profile || !PROFILE_NAME_PATTERN.test(profile) || profile.includes('..')) {
    throw new Error(`Invalid profile name: "${options.profile}"`);
  }
  if (EXCLUDED_PROFILE_NAMES.has(profile.toLowerCase())) {
    throw new Error(
      `Profile "${profile}" is reserved (.env.${profile} cannot be used as an active profile).`,
    );
  }

  const sourceRel = `.env.${profile}`;
  const sourcePath = path.join(absRoot, sourceRel);
  if (!existsSync(sourcePath)) {
    const available = listProfiles(absRoot).profiles.map((p) => p.name);
    const hint = available.length > 0 ? ` Available profiles: ${available.join(', ')}` : '';
    throw new Error(`Profile file not found: ${sourceRel}.${hint}`);
  }

  const realRoot = realpathSync(absRoot);
  const realSource = realpathSync(sourcePath);
  const relSource = path.relative(realRoot, realSource);
  if (relSource.startsWith('..') || path.isAbsolute(relSource)) {
    throw new Error(`Profile path escapes repository root: ${sourceRel}`);
  }

  const targetFile = resolveProfileTargetFile(absRoot);
  const gitignoreProtected = isEnvGitignored(absRoot, profile);

  if (!gitignoreProtected && !force) {
    throw new Error(
      `Refusing to switch to "${profile}": .gitignore does not protect "${sourceRel}", "${targetFile}", and "${ACTIVE_PROFILE_FILE}". Add ".env*" (or ".envguard.active") to .gitignore or pass force: true.`,
    );
  }

  const keyCount = parseEnvFile(sourcePath).size;
  const content = readFileSync(sourcePath, 'utf8');
  const targetPath = path.join(absRoot, targetFile);
  writeFileAtomic(targetPath, content);
  writeFileAtomic(path.join(absRoot, ACTIVE_PROFILE_FILE), `${profile}\n`);

  return {
    ok: true,
    profile,
    sourceFile: sourceRel,
    targetFile,
    gitignoreProtected,
    forced: !gitignoreProtected && force,
    keyCount,
    message: `Switched active profile to "${profile}" (${sourceRel} -> ${targetFile}, ${keyCount} key(s), values redacted).`,
  };
}

/**
 * Format profile list into concise Markdown.
 */
export function formatProfilesMarkdown(result: ListProfilesResult): string {
  const lines = [
    `## Env Profiles`,
    '',
    `- **Target file:** \`${result.targetFile}\``,
    `- **Active profile:** ${result.activeProfile ? `\`${result.activeProfile}\`` : '_none_'}`,
    `- **.gitignore protected:** ${result.gitignoreProtected ? 'yes' : '**NO** (add `.env*` or `.env`, `.env.*`, and `.envguard.active` to `.gitignore`)'}`,
  ];

  if (result.profiles.length === 0) {
    lines.push('', 'No `.env.<profile>` files found.');
    return lines.join('\n');
  }

  lines.push('', '| Profile | File | Active |');
  lines.push('| --- | --- | --- |');
  for (const p of result.profiles) {
    lines.push(`| \`${p.name}\` | \`${p.file}\` | ${p.active ? '**active**' : ''} |`);
  }

  return lines.join('\n');
}

/**
 * Format switch result into concise Markdown.
 */
export function formatSwitchMarkdown(result: SwitchProfileResult): string {
  const lines = [
    `## Profile Switched [${result.profile}]`,
    '',
    `- **Source:** \`${result.sourceFile}\``,
    `- **Target:** \`${result.targetFile}\``,
    `- **Keys copied:** ${result.keyCount} (values redacted)`,
    `- **.gitignore protected:** ${result.gitignoreProtected ? 'yes' : 'no (forced)'}`,
  ];
  return lines.join('\n');
}
