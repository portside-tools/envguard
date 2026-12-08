export interface ParsedCheckArgs {
  rootDir?: string;
  strict: boolean;
  json: boolean;
}

export interface ParsedSyncArgs {
  rootDir?: string;
  dryRun: boolean;
  json: boolean;
}

export interface ParsedSwitchArgs {
  profile?: string;
  rootDir?: string;
  list: boolean;
  force: boolean;
  json: boolean;
}

export interface ParsedDiffArgs {
  fileA: string;
  fileB: string;
  rootDir?: string;
  json: boolean;
}

function takeValue(args: string[], index: number, flag: string): string {
  const val = args[index + 1];
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

export function parseCheckArgs(args: string[]): ParsedCheckArgs {
  const parsed: ParsedCheckArgs = {
    strict: false,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir' || arg === '--root') {
      parsed.rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--strict') {
      parsed.strict = true;
    } else if (arg === '--json') {
      parsed.json = true;
    } else {
      throw new Error(`Unknown flag for check: ${arg}`);
    }
  }

  return parsed;
}

export function parseSyncArgs(args: string[]): ParsedSyncArgs {
  const parsed: ParsedSyncArgs = {
    dryRun: false,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir' || arg === '--root') {
      parsed.rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--dry-run') {
      parsed.dryRun = true;
    } else if (arg === '--json') {
      parsed.json = true;
    } else {
      throw new Error(`Unknown flag for sync: ${arg}`);
    }
  }

  return parsed;
}

export function parseSwitchArgs(args: string[]): ParsedSwitchArgs {
  const parsed: ParsedSwitchArgs = {
    list: false,
    force: false,
    json: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir' || arg === '--root') {
      parsed.rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--list') {
      parsed.list = true;
    } else if (arg === '--force') {
      parsed.force = true;
    } else if (arg === '--json') {
      parsed.json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag for switch: ${arg}`);
    } else if (!parsed.profile) {
      parsed.profile = arg;
    } else {
      throw new Error(`Unexpected extra argument for switch: ${arg}`);
    }
  }

  return parsed;
}

export function parseDiffArgs(args: string[]): ParsedDiffArgs {
  let rootDir: string | undefined;
  let json = false;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dir' || arg === '--root') {
      rootDir = takeValue(args, i, arg);
      i++;
    } else if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag for diff: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length < 2) {
    throw new Error('Usage: envguard diff <fileA> <fileB> [--dir <path>] [--json]');
  }
  if (positional.length > 2) {
    throw new Error(`Unexpected extra argument for diff: ${positional[2]}`);
  }

  return {
    fileA: positional[0],
    fileB: positional[1],
    ...(rootDir !== undefined ? { rootDir } : {}),
    json,
  };
}
