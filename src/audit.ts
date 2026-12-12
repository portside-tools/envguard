import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  isClientSecretLeakKey,
  parseEnvFile,
  readActiveProfile,
  resolveActiveLocalEnvFile,
  STANDARD_RUNTIME_KEYS,
} from './parser.js';
import type {
  CheckEnvOptions,
  CodeEnvReference,
  EnvAuditIssue,
  EnvAuditReport,
  EnvDiffResult,
  EnvIssueCategory,
} from './types.js';

const SCANNABLE_EXTENSIONS = new Set<string>([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
]);

const SKIPPED_DIRS = new Set<string>([
  'node_modules',
  'dist',
  '.next',
  '.git',
  'build',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.turbo',
  '.expo',
  '.svelte-kit',
  '.nuxt',
  'out',
  'target',
  'vendor',
  '.cache',
  'ios',
  'android',
  'test',
  'tests',
  '__tests__',
]);

const TEST_FILE_RE = /\.(test|spec)\.[a-z]+$/i;

const MAX_FILE_SIZE_BYTES = 1024 * 1024; // 1 MiB

const ENV_REFERENCE_PATTERNS: RegExp[] = [
  /\bprocess\.env\??\.([A-Z_][A-Z0-9_]*)\b/g,
  /\bprocess\.env\??\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /\bimport\.meta\.env\??\.([A-Z_][A-Z0-9_]*)\b/g,
  /\bimport\.meta\.env\??\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /\bBun\.env\??\.([A-Z_][A-Z0-9_]*)\b/g,
  /\bBun\.env\??\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /\bDeno\.env\.get\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\)/g,
  /\bos\.environ\.get\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g,
  /\bos\.environ\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]/g,
  /\bos\.getenv\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g,
];

const ENV_DESTRUCTURE_PATTERN =
  /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:process\.env|import\.meta\.env|Bun\.env)\b/g;

const INLINE_IGNORE_PATTERN = /(?:\/\/|#)\s*envguard-ignore(?:\s*:\s*([^\r\n]+))?/i;

export interface EnvguardConfig {
  ignoreKeys: Set<string>;
  ignoreUnused: Set<string>;
}

/**
 * Load optional `.envguard.json` configuration from the repository root.
 */
export function loadEnvguardConfig(rootDir: string): EnvguardConfig {
  const configPath = path.join(rootDir, '.envguard.json');
  if (!existsSync(configPath)) {
    return { ignoreKeys: new Set<string>(), ignoreUnused: new Set<string>() };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid .envguard.json: ${msg}`);
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid .envguard.json: expected a JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  const toKeySet = (val: unknown): Set<string> => {
    if (!Array.isArray(val)) return new Set<string>();
    return new Set(
      val
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean),
    );
  };

  return {
    ignoreKeys: toKeySet(obj.ignoreKeys),
    ignoreUnused: toKeySet(obj.ignoreUnused),
  };
}

function parseInlineIgnoreDirective(rawLine: string): {
  ignoreAllOnLine: boolean;
  ignoredKeys: string[];
} | null {
  const match = rawLine.match(INLINE_IGNORE_PATTERN);
  if (!match) return null;
  if (!match[1]) {
    return { ignoreAllOnLine: true, ignoredKeys: [] };
  }
  const keys = match[1]
    .replace(/\s*\*\/\s*$/, '')
    .split(/[,\s]+/)
    .map((k) => k.trim())
    .filter((k) => /^[A-Z_][A-Z0-9_]*$/.test(k));
  if (keys.length === 0) {
    return { ignoreAllOnLine: true, ignoredKeys: [] };
  }
  return { ignoreAllOnLine: false, ignoredKeys: keys };
}

function toPosixPath(p: string): string {
  return p.split(path.sep).join('/');
}

/**
 * Recursively collect scannable source files in a repository.
 */
function collectSourceFiles(
  currentDir: string,
  out: string[],
  visitedDirs: Set<string>,
): void {
  let realDir: string;
  try {
    realDir = realpathSync(currentDir);
  } catch {
    return;
  }
  if (visitedDirs.has(realDir)) {
    return;
  }
  visitedDirs.add(realDir);

  let entries;
  try {
    entries = readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) {
        continue;
      }
      collectSourceFiles(path.join(currentDir, entry.name), out, visitedDirs);
    } else if (entry.isFile()) {
      if (TEST_FILE_RE.test(entry.name)) {
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (SCANNABLE_EXTENSIONS.has(ext)) {
        const fullPath = path.join(currentDir, entry.name);
        try {
          if (statSync(fullPath).size <= MAX_FILE_SIZE_BYTES) {
            out.push(fullPath);
          }
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }
}

/**
 * Strip `// ...` and `/* ... *\/` comments (or `# ...` for Python) while preserving quoted strings.
 */
function stripCommentsFromLines(lines: string[], isPython: boolean): string[] {
  const result: string[] = [];
  let inBlockComment = false;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    let out = '';
    let quote: "'" | '"' | '`' | null = null;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];

      if (inBlockComment) {
        if (ch === '*' && line[i + 1] === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (quote !== null) {
        out += ch;
        if (ch === '\\' && i + 1 < line.length) {
          out += line[i + 1];
          i++;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }

      if (isPython) {
        if (ch === '#') {
          break;
        }
        if (ch === "'" || ch === '"') {
          quote = ch;
        }
        out += ch;
        continue;
      }

      if (ch === '/' && line[i + 1] === '/') {
        break;
      }
      if (ch === '/' && line[i + 1] === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch;
      }
      out += ch;
    }

    result.push(out);
  }

  return result;
}

/**
 * Scan repository source files for static environment variable references.
 */
export function scanCodeEnvReferences(rootDir: string): {
  scannedFiles: number;
  references: CodeEnvReference[];
} {
  const { scannedFiles, references } = scanCodeEnvInternal(rootDir);
  return { scannedFiles, references };
}

function scanCodeEnvInternal(rootDir: string): {
  scannedFiles: number;
  references: CodeEnvReference[];
  inlineAllowlistedKeys: Set<string>;
} {
  const files: string[] = [];
  collectSourceFiles(rootDir, files, new Set<string>());
  files.sort();

  const references: CodeEnvReference[] = [];
  const inlineAllowlistedKeys = new Set<string>();

  for (const absPath of files) {
    let content: string;
    try {
      content = readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }

    const relPath = toPosixPath(path.relative(rootDir, absPath));
    const isPython = path.extname(absPath).toLowerCase() === '.py';
    const rawLines = content.split(/\r?\n/);
    const strippedLines = stripCommentsFromLines(rawLines, isPython);

    for (let i = 0; i < strippedLines.length; i++) {
      const directive = parseInlineIgnoreDirective(rawLines[i] ?? '');
      if (directive) {
        for (const k of directive.ignoredKeys) {
          inlineAllowlistedKeys.add(k);
        }
        if (directive.ignoreAllOnLine) {
          continue;
        }
      }

      const lineText = strippedLines[i];
      if (!lineText.trim()) {
        continue;
      }

      const ignoredOnLine = new Set<string>(directive?.ignoredKeys ?? []);
      const seenOnLine = new Set<string>();

      for (const pattern of ENV_REFERENCE_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(lineText)) !== null) {
          const key = match[1];
          if (key && !ignoredOnLine.has(key) && !seenOnLine.has(key)) {
            seenOnLine.add(key);
            references.push({
              key,
              file: relPath,
              line: i + 1,
            });
          }
        }
      }

      ENV_DESTRUCTURE_PATTERN.lastIndex = 0;
      let destructMatch: RegExpExecArray | null;
      while ((destructMatch = ENV_DESTRUCTURE_PATTERN.exec(lineText)) !== null) {
        const fields = destructMatch[1].split(',');
        for (const field of fields) {
          const idMatch = field.match(/^\s*([A-Z_][A-Z0-9_]*)\b/);
          const key = idMatch?.[1];
          if (key && !ignoredOnLine.has(key) && !seenOnLine.has(key)) {
            seenOnLine.add(key);
            references.push({
              key,
              file: relPath,
              line: i + 1,
            });
          }
        }
      }
    }
  }

  return { scannedFiles: files.length, references, inlineAllowlistedKeys };
}

function collectEnvExampleIgnoredKeys(examplePath: string): Set<string> {
  const ignored = new Set<string>();
  try {
    const content = readFileSync(examplePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      if (!/#\s*envguard-ignore\b/i.test(line)) continue;
      const keyMatch = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      if (keyMatch?.[1]) {
        ignored.add(keyMatch[1]);
      }
    }
  } catch {
    // Ignore unreadable file
  }
  return ignored;
}

/**
 * Perform a zero-leak Env Audit comparing source references, `.env.example`, and active local env.
 */
export function checkEnv(options: CheckEnvOptions): EnvAuditReport {
  const rootDir = path.resolve(options.rootDir);
  const strict = Boolean(options.strict);
  const config = loadEnvguardConfig(rootDir);

  const { scannedFiles, references, inlineAllowlistedKeys } = scanCodeEnvInternal(rootDir);

  const allCodeKeys = new Set<string>(references.map((ref) => ref.key));
  const firstCodeRef = new Map<string, CodeEnvReference>();
  for (const ref of references) {
    if (
      !STANDARD_RUNTIME_KEYS.has(ref.key) &&
      !config.ignoreKeys.has(ref.key) &&
      !firstCodeRef.has(ref.key)
    ) {
      firstCodeRef.set(ref.key, ref);
    }
  }

  const codeKeys = Array.from(firstCodeRef.keys()).sort();

  const examplePath = path.join(rootDir, '.env.example');
  const hasExample = existsSync(examplePath);
  const exampleEntries = hasExample ? parseEnvFile(examplePath) : new Map();
  const exampleIgnoredUnused = hasExample ? collectEnvExampleIgnoredKeys(examplePath) : new Set<string>();

  const localRel = resolveActiveLocalEnvFile(rootDir);
  const localEntries = localRel
    ? parseEnvFile(path.join(rootDir, localRel))
    : new Map();

  const issues: EnvAuditIssue[] = [];

  // 1. undocumented: referenced in code but missing from .env.example
  for (const key of codeKeys) {
    if (!exampleEntries.has(key)) {
      const ref = firstCodeRef.get(key)!;
      issues.push({
        category: 'undocumented',
        severity: 'warning',
        key,
        file: ref.file,
        line: ref.line,
        message: hasExample
          ? `Key "${key}" is referenced in ${ref.file}:${ref.line} but missing from .env.example.`
          : `Key "${key}" is referenced in ${ref.file}:${ref.line} and no .env.example exists.`,
      });
    }
  }

  // 2. missing-local: in .env.example but missing or empty in active local env file
  if (localRel) {
    for (const [key] of exampleEntries) {
      if (config.ignoreKeys.has(key)) continue;
      const localEntry = localEntries.get(key);
      if (!localEntry) {
        issues.push({
          category: 'missing-local',
          severity: 'error',
          key,
          file: localRel,
          message: `Key "${key}" is declared in .env.example but missing from ${localRel}.`,
        });
      } else if (localEntry.status === 'empty') {
        issues.push({
          category: 'missing-local',
          severity: 'error',
          key,
          file: localRel,
          line: localEntry.line,
          message: `Key "${key}" is empty in ${localRel}:${localEntry.line}.`,
        });
      }
    }

    // 3. placeholder: value in active local env file still looks like a placeholder
    for (const [key, entry] of localEntries) {
      if (config.ignoreKeys.has(key)) continue;
      if (entry.status === 'placeholder') {
        issues.push({
          category: 'placeholder',
          severity: 'warning',
          key,
          file: localRel,
          line: entry.line,
          message: `Key "${key}" in ${localRel}:${entry.line} still has a placeholder value (value redacted).`,
        });
      }
    }
  }

  // 4. client-secret-leak: public client prefix combined with secret indicator
  const leakChecked = new Set<string>();
  const checkLeak = (key: string, file?: string, line?: number) => {
    if (config.ignoreKeys.has(key) || leakChecked.has(key)) return;
    if (isClientSecretLeakKey(key)) {
      leakChecked.add(key);
      issues.push({
        category: 'client-secret-leak',
        severity: 'error',
        key,
        file,
        line,
        message: `Key "${key}" uses a client-exposed prefix with a secret indicator and may leak secrets to the browser/app bundle.`,
      });
    }
  };

  for (const key of codeKeys) {
    const ref = firstCodeRef.get(key)!;
    checkLeak(key, ref.file, ref.line);
  }
  for (const [key, entry] of exampleEntries) {
    checkLeak(key, '.env.example', entry.line);
  }
  if (localRel) {
    for (const [key, entry] of localEntries) {
      checkLeak(key, localRel, entry.line);
    }
  }

  // 5. unused: declared in .env.example but never referenced in scanned source files
  if (hasExample && scannedFiles > 0) {
    for (const [key, entry] of exampleEntries) {
      if (
        config.ignoreKeys.has(key) ||
        config.ignoreUnused.has(key) ||
        inlineAllowlistedKeys.has(key) ||
        exampleIgnoredUnused.has(key)
      ) {
        continue;
      }
      if (!allCodeKeys.has(key)) {
        issues.push({
          category: 'unused',
          severity: 'warning',
          key,
          file: '.env.example',
          line: entry.line,
          message: `Key "${key}" is declared in .env.example:${entry.line} but never referenced in scanned source files.`,
        });
      }
    }
  }

  const byCategory: Record<EnvIssueCategory, number> = {
    undocumented: 0,
    'missing-local': 0,
    placeholder: 0,
    'client-secret-leak': 0,
    unused: 0,
  };

  let errors = 0;
  let warnings = 0;
  for (const issue of issues) {
    byCategory[issue.category]++;
    if (issue.severity === 'error') {
      errors++;
    } else {
      warnings++;
    }
  }

  const ok = strict ? issues.length === 0 : errors === 0;

  return {
    ok,
    strict,
    rootDir,
    exampleFile: hasExample ? '.env.example' : null,
    localFile: localRel,
    activeProfile: readActiveProfile(rootDir),
    scannedFiles,
    codeKeys,
    summary: {
      codeKeys: codeKeys.length,
      exampleKeys: exampleEntries.size,
      localKeys: localEntries.size,
      errors,
      warnings,
      byCategory,
    },
    issues,
  };
}

/**
 * Format an EnvAuditReport into concise, zero-leak Markdown.
 */
export function formatAuditMarkdown(report: EnvAuditReport): string {
  const status = report.ok ? 'PASS' : 'FAIL';
  const lines: string[] = [
    `## Env Audit [${status}]`,
    '',
    `- **Scanned files:** ${report.scannedFiles} (${report.summary.codeKeys} code key(s))`,
    `- **Example file:** ${report.exampleFile ? `\`${report.exampleFile}\` (${report.summary.exampleKeys} key(s))` : '_missing_'}`,
    `- **Local env file:** ${report.localFile ? `\`${report.localFile}\` (${report.summary.localKeys} key(s))` : '_none found_'}`,
  ];

  if (report.activeProfile) {
    lines.push(`- **Active profile:** \`${report.activeProfile}\``);
  }

  lines.push(
    `- **Findings:** ${report.summary.errors} error(s), ${report.summary.warnings} warning(s)`,
  );

  if (report.issues.length === 0) {
    lines.push('', 'No env drift or client secret leaks detected.');
    return lines.join('\n');
  }

  lines.push('', '| Severity | Category | Key | Location | Details |');
  lines.push('| --- | --- | --- | --- | --- |');

  for (const issue of report.issues) {
    const loc = issue.file
      ? issue.line
        ? `\`${issue.file}:${issue.line}\``
        : `\`${issue.file}\``
      : '—';
    lines.push(
      `| ${issue.severity.toUpperCase()} | \`${issue.category}\` | \`${issue.key}\` | ${loc} | ${issue.message} |`,
    );
  }

  return lines.join('\n');
}

function resolveContainedEnvFile(absRoot: string, realRoot: string, filePath: string): {
  absPath: string;
  relPath: string;
} {
  const absPath = path.resolve(absRoot, filePath);
  const relFromRoot = path.relative(absRoot, absPath);
  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`Env file path escapes repository root: ${filePath}`);
  }
  if (!existsSync(absPath)) {
    throw new Error(`Env file not found: ${filePath}`);
  }
  const realTarget = realpathSync(absPath);
  const realRel = path.relative(realRoot, realTarget);
  if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
    throw new Error(`Env file path escapes repository root: ${filePath}`);
  }
  return {
    absPath,
    relPath: toPosixPath(relFromRoot),
  };
}

/**
 * Perform a zero-leak key-only diff between two env files inside `rootDir`.
 * Strictly compares key names — NEVER reads or returns values.
 */
export function diffEnvFiles(rootDir: string, fileA: string, fileB: string): EnvDiffResult {
  const absRoot = path.resolve(rootDir);
  if (!existsSync(absRoot)) {
    throw new Error(`Repository root does not exist: ${rootDir}`);
  }
  const realRoot = realpathSync(absRoot);

  const resolvedA = resolveContainedEnvFile(absRoot, realRoot, fileA);
  const resolvedB = resolveContainedEnvFile(absRoot, realRoot, fileB);

  const keysA = new Set<string>(parseEnvFile(resolvedA.absPath).keys());
  const keysB = new Set<string>(parseEnvFile(resolvedB.absPath).keys());

  const onlyInA: string[] = [];
  const onlyInB: string[] = [];
  const inBoth: string[] = [];

  for (const key of keysA) {
    if (keysB.has(key)) {
      inBoth.push(key);
    } else {
      onlyInA.push(key);
    }
  }
  for (const key of keysB) {
    if (!keysA.has(key)) {
      onlyInB.push(key);
    }
  }

  onlyInA.sort();
  onlyInB.sort();
  inBoth.sort();

  return {
    fileA: resolvedA.relPath,
    fileB: resolvedB.relPath,
    onlyInA,
    onlyInB,
    inBoth,
  };
}

/**
 * Format an EnvDiffResult into concise, zero-leak Markdown.
 */
export function formatEnvDiffMarkdown(diff: EnvDiffResult): string {
  const lines: string[] = [
    `## Env Key Diff (\`${diff.fileA}\` vs \`${diff.fileB}\`)`,
    '',
    `- **Only in \`${diff.fileA}\`:** ${diff.onlyInA.length}`,
    `- **Only in \`${diff.fileB}\`:** ${diff.onlyInB.length}`,
    `- **In both:** ${diff.inBoth.length}`,
  ];

  if (diff.onlyInA.length === 0 && diff.onlyInB.length === 0) {
    lines.push('', 'Both files declare the exact same set of keys (values never inspected or displayed).');
    return lines.join('\n');
  }

  if (diff.onlyInA.length > 0) {
    lines.push('', `### Only in \`${diff.fileA}\``);
    for (const key of diff.onlyInA) {
      lines.push(`- \`${key}\``);
    }
  }

  if (diff.onlyInB.length > 0) {
    lines.push('', `### Only in \`${diff.fileB}\``);
    for (const key of diff.onlyInB) {
      lines.push(`- \`${key}\``);
    }
  }

  return lines.join('\n');
}
