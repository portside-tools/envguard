import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { EnvKeyEntry, EnvValueStatus } from './types.js';

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /your[-_]/i,
  /placeholder/i,
  /change[-_]?me/i,
  /^x{3,}$/i,
  /\bxxx+\b/i,
  /replace[-_]me/i,
  /\bdummy\b/i,
  /\btodo\b/i,
  /<[^>\s]+>/,
];

const CLIENT_PUBLIC_PREFIXES = [
  'NEXT_PUBLIC_',
  'EXPO_PUBLIC_',
  'VITE_',
  'REACT_APP_',
  'NUXT_PUBLIC_',
  'PUBLIC_',
  'GATSBY_',
] as const;

const CLIENT_SAFE_PUBLIC_SUFFIXES = [
  'ANON_KEY',
  'PUBLISHABLE_KEY',
  'PUBLIC_KEY',
] as const;

const CLIENT_SECRET_INDICATORS = [
  'SECRET',
  'SERVICE_ROLE',
  'PRIVATE_KEY',
  'PASSWORD',
  'DATABASE_URL',
  'ADMIN_KEY',
  'API_KEY',
  'TOKEN',
  'WEBHOOK',
  'JWT',
  'SIGNING_KEY',
  'CREDENTIALS',
  'CONNECTION_STRING',
  'ACCESS_KEY',
  'ENCRYPTION_KEY',
] as const;

export const STANDARD_RUNTIME_KEYS = new Set<string>([
  'NODE_ENV',
  'CI',
  'PATH',
  'PWD',
  'HOME',
  'VERCEL',
  'PORT',
  'DEBUG',
  'TZ',
]);

/**
 * Strip surrounding quotes and inline comments from a raw .env value.
 * Used strictly in-memory for classification — never returned to callers.
 */
function normalizeRawValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }

  // Handle double-quoted values (preserving '#' inside quotes, stripping trailing inline comments)
  if (trimmed.startsWith('"')) {
    const doubleQuoted = trimmed.match(/^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$/);
    if (doubleQuoted) {
      return doubleQuoted[1].trim();
    }
  }

  // Handle single-quoted values (preserving '#' inside quotes, stripping trailing inline comments)
  if (trimmed.startsWith("'")) {
    const singleQuoted = trimmed.match(/^'([^']*)'(?:\s+#.*)?$/);
    if (singleQuoted) {
      return singleQuoted[1].trim();
    }
  }

  // Strip unquoted inline comment preceded by whitespace
  const commentIdx = trimmed.search(/\s+#/);
  const withoutComment = commentIdx >= 0 ? trimmed.slice(0, commentIdx).trim() : trimmed;
  return withoutComment;
}

/**
 * Determine whether a raw value looks like an unfilled placeholder.
 */
export function isPlaceholderValue(value: string): boolean {
  if (!value) return false;
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Check whether an env key name exposes a secret through a client-side public prefix.
 */
export function isClientSecretLeakKey(key: string): boolean {
  const hasPublicPrefix = CLIENT_PUBLIC_PREFIXES.some((prefix) => key.startsWith(prefix));
  if (!hasPublicPrefix) return false;
  const upper = key.toUpperCase();
  if (CLIENT_SAFE_PUBLIC_SUFFIXES.some((suffix) => upper.endsWith(suffix))) {
    return false;
  }
  return CLIENT_SECRET_INDICATORS.some((indicator) => upper.includes(indicator));
}

/**
 * Parse .env content into zero-leak key status entries.
 * Raw values are classified in memory and discarded before returning.
 */
export function parseEnvContent(content: string): Map<string, EnvKeyEntry> {
  const entries = new Map<string, EnvKeyEntry>();
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match) {
      continue;
    }

    const key = match[1];
    const value = normalizeRawValue(match[2] ?? '');

    let status: EnvValueStatus;
    if (value.length === 0) {
      status = 'empty';
    } else if (isPlaceholderValue(value)) {
      status = 'placeholder';
    } else {
      status = 'present';
    }

    entries.set(key, {
      key,
      line: i + 1,
      status,
    });
  }

  return entries;
}

/**
 * Parse a .env file on disk into zero-leak key status entries.
 */
export function parseEnvFile(filePath: string): Map<string, EnvKeyEntry> {
  const content = readFileSync(filePath, 'utf8');
  return parseEnvContent(content);
}

/**
 * Detect whether the repository is a Next.js project via next.config.* or package.json.
 */
export function isNextJsProject(rootDir: string): boolean {
  const nextConfigs = [
    'next.config.js',
    'next.config.mjs',
    'next.config.ts',
    'next.config.cjs',
  ];
  if (nextConfigs.some((cfg) => existsSync(path.join(rootDir, cfg)))) {
    return true;
  }

  const pkgPath = path.join(rootDir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.dependencies?.next || pkg.devDependencies?.next) {
        return true;
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  return false;
}

/**
 * Resolve the active local env filename for a repository.
 * Prefers `.env.local` for Next.js projects when present, else `.env` (falling back to `.env.local`).
 */
export function resolveActiveLocalEnvFile(rootDir: string): string | null {
  const hasEnvLocal = existsSync(path.join(rootDir, '.env.local'));
  const hasEnv = existsSync(path.join(rootDir, '.env'));

  if (isNextJsProject(rootDir) && hasEnvLocal) {
    return '.env.local';
  }
  if (hasEnv) {
    return '.env';
  }
  if (hasEnvLocal) {
    return '.env.local';
  }
  return null;
}

/**
 * Read the active profile name recorded in `.envguard.active`, if present.
 */
export function readActiveProfile(rootDir: string): string | null {
  const activePath = path.join(rootDir, '.envguard.active');
  if (!existsSync(activePath)) {
    return null;
  }
  try {
    const name = readFileSync(activePath, 'utf8').trim();
    return name.length > 0 ? name : null;
  } catch {
    return null;
  }
}
