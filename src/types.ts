export type EnvIssueCategory =
  | 'undocumented'
  | 'missing-local'
  | 'placeholder'
  | 'client-secret-leak'
  | 'unused';

export type EnvIssueSeverity = 'error' | 'warning';

export type EnvValueStatus = 'present' | 'empty' | 'placeholder';

export interface EnvKeyEntry {
  key: string;
  line: number;
  status: EnvValueStatus;
}

export interface CodeEnvReference {
  key: string;
  file: string;
  line: number;
}

export interface EnvAuditIssue {
  category: EnvIssueCategory;
  severity: EnvIssueSeverity;
  key: string;
  file?: string;
  line?: number;
  message: string;
}

export interface EnvAuditSummary {
  codeKeys: number;
  exampleKeys: number;
  localKeys: number;
  errors: number;
  warnings: number;
  byCategory: Record<EnvIssueCategory, number>;
}

export interface EnvAuditReport {
  ok: boolean;
  strict: boolean;
  rootDir: string;
  exampleFile: string | null;
  localFile: string | null;
  activeProfile: string | null;
  scannedFiles: number;
  codeKeys: string[];
  summary: EnvAuditSummary;
  issues: EnvAuditIssue[];
}

export interface CheckEnvOptions {
  rootDir: string;
  strict?: boolean;
}

export interface SyncEnvExampleOptions {
  rootDir: string;
  dryRun?: boolean;
}

export interface SyncEnvExampleResult {
  ok: boolean;
  dryRun: boolean;
  exampleFile: string;
  created: boolean;
  addedKeys: string[];
  existingKeys: number;
  message: string;
}

export interface ProfileInfo {
  name: string;
  file: string;
  active: boolean;
}

export interface ListProfilesResult {
  rootDir: string;
  targetFile: '.env.local' | '.env';
  activeProfile: string | null;
  gitignoreProtected: boolean;
  profiles: ProfileInfo[];
}

export interface SwitchProfileOptions {
  rootDir: string;
  profile: string;
  force?: boolean;
}

export interface EnvDiffResult {
  fileA: string;
  fileB: string;
  onlyInA: string[];
  onlyInB: string[];
  inBoth: string[];
}

export interface SwitchProfileResult {
  ok: boolean;
  profile: string;
  sourceFile: string;
  targetFile: '.env.local' | '.env';
  gitignoreProtected: boolean;
  forced: boolean;
  keyCount: number;
  message: string;
}
