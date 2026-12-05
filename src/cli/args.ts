// Command-line arguments: words, `--name value`, `--name=value` and switches (`--dry-run`).

export interface Args {
  words: string[];
  options: Map<string, string>;
  switches: Set<string>;
}

export class UsageError extends Error {
  override name = 'UsageError';
}

/**
 * Splits the arguments. `valued` names the options that take a value; any other `--name` is a
 * switch, and must be one of `switches`.
 */
export function parseArgs(argv: string[], valued: readonly string[], switches: readonly string[]): Args {
  const args: Args = { words: [], options: new Map(), switches: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      args.words.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      args.words.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq < 0 ? undefined : eq);
    if (valued.includes(name)) {
      const value = eq < 0 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || (eq < 0 && value.startsWith('--'))) throw new UsageError(`--${name} needs a value.`);
      args.options.set(name, value);
    } else if (switches.includes(name) && eq < 0) {
      args.switches.add(name);
    } else {
      throw new UsageError(`Unknown option --${name}.`);
    }
  }
  return args;
}
