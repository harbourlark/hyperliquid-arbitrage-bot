export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        const key = token.slice(2, eq);
        const val = token.slice(eq + 1);
        flags[key] = val;
        continue;
      }
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (token === '-h') {
      flags['help'] = true;
      continue;
    }

    positionals.push(token);
  }

  return { positionals, flags };
}

export function hasFlag(flags: Record<string, string | boolean>, name: string): boolean {
  const v = flags[name];
  if (v === undefined) return false;
  if (typeof v === 'boolean') return v;
  return v.toLowerCase() !== 'false' && v !== '0';
}

export function getStringFlag(
  flags: Record<string, string | boolean>,
  name: string,
  fallback?: string,
): string | undefined {
  const v = flags[name];
  if (typeof v === 'string' && v.trim() !== '') return v.trim();
  return fallback;
}

export function getNumberFlag(
  flags: Record<string, string | boolean>,
  name: string,
  fallback: number,
): number {
  const v = flags[name];
  if (v === undefined || typeof v === 'boolean') return fallback;
  const parsed = Number(v);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for --${name}: ${v}`);
  }
  return parsed;
}
