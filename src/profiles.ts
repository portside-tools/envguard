import {
  existsSync,
  readdirSync,
  readFileSync,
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

const ACTIVE_PROFILE_FILE = '.envguard.active';

/**
 * Resolve the target active local env filename for a repo (`.env.local` for Next.js, else `.env`).
 */
export function resolveProfileTargetFile(rootDir: string): '.env.local' | '.env' {
  return isNextJsProject(rootDir) ? '.env.local' : '.env';
}

/**
 * Verify that `.gitignore` protects `.env*` / `.env.<profile>` from being committed.
 */
export function isEnvGitignored(rootDir: string, profile?: string): boolean {
  const gitignorePath = path.join(rootDir, '.gitignore');
  if (!existsSync(gitignorePath)) {
    return false;
  }

  const lines = readFileSync(gitignorePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

  const targetFile = profile ? `.env.${profile}` : null;
  let ignored = false;

  for (const rawRule of lines) {
    const isNegated = rawRule.startsWith('!');
    const rule = (isNegated ? rawRule.slice(1) : rawRule).replace(/^\/+/, '');

    const matchesGeneral =
      rule === '.env*' ||
      rule === '.env.*' ||
      rule === '*.env*' ||
      rule === '.env.*.local';
    const matchesSpecific = targetFile !== null && rule === targetFile;

    if (!isNegated && (matchesGeneral || matchesSpecific)) {
      ignored = true;
    } else if (isNegated && targetFile !== null && (rule === targetFile || rule === '.env.*' || rule === '.env*')) {
      ignored = false;
    }
  }

  return ignored;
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

/**
 * Atomically copy `.env.<profile>` to the active local env file (`.env.local` for Next.js, else `.env`)
 * and record the active profile name in `.envguard.active`.
 */
export function switchProfile(options: SwitchProfileOptions): SwitchProfileResult {
  const absRoot = path.resolve(options.rootDir);
  const profile = options.profile.trim();
  const force = Boolean(options.force);

  if (!profile || /[\\/]/.test(profile) || profile.includes('..')) {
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

  const targetFile = resolveProfileTargetFile(absRoot);
  const gitignoreProtected = isEnvGitignored(absRoot, profile);

  if (!gitignoreProtected && !force) {
    throw new Error(
      `Refusing to switch to "${profile}": .gitignore does not protect "${sourceRel}" / ".env.*". Add ".env.*" to .gitignore or pass force: true.`,
    );
  }

  const keyCount = parseEnvFile(sourcePath).size;
  const content = readFileSync(sourcePath, 'utf8');
  const targetPath = path.join(absRoot, targetFile);
  const tmpPath = path.join(
    absRoot,
    `${targetFile}.envguard.tmp.${process.pid}.${Date.now()}`,
  );

  try {
    writeFileSync(tmpPath, content, 'utf8');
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

  writeFileSync(path.join(absRoot, ACTIVE_PROFILE_FILE), `${profile}\n`, 'utf8');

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
    `- **.gitignore protected:** ${result.gitignoreProtected ? 'yes' : '**NO** (add `.env.*` to `.gitignore`)'}`,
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
