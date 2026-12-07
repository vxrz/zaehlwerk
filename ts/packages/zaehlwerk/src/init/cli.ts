import { createInterface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import { loadProfiles } from '../profiles.js';
import type { ProfileId } from '../profiles.js';
import {
  DATABASES,
  FRAMEWORKS,
  InitError,
  PROFILE_IDS,
  detectProject,
  writeConfig,
} from './init.js';
import type { DatabaseDriver, Framework, InitChoices } from './init.js';

const USAGE =
  'usage: zaehlwerk init [--profile <id>] [--framework <name>] [--database <driver>] [--yes]';

export interface InitIo {
  /** The host project's directory. */
  cwd: string;
  input: Readable;
  output: Writable;
  /** Whether a person answers; else every choice needs a flag or `--yes`. */
  interactive: boolean;
}

interface Flags {
  profile?: string;
  framework?: string;
  database?: string;
  yes: boolean;
}

function parseFlags(args: readonly string[]): Flags {
  const flags: Flags = { yes: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    const eq = a.indexOf('=');
    const name = eq === -1 ? a : a.slice(0, eq);
    if (name === '--yes' || name === '-y') {
      flags.yes = true;
    } else if (
      name === '--profile' ||
      name === '--framework' ||
      name === '--database'
    ) {
      const value = eq === -1 ? args[++i] : a.slice(eq + 1);
      if (!value) throw new InitError(`${name} needs a value\n${USAGE}`);
      flags[name.slice(2) as 'profile' | 'framework' | 'database'] = value;
    } else {
      throw new InitError(`unknown argument ${a}\n${USAGE}`);
    }
  }
  return flags;
}

function pick<T extends string>(
  what: string,
  value: string,
  allowed: readonly T[],
): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new InitError(
    `unknown ${what} '${value}': use one of ${allowed.join(', ')}`,
  );
}

/** A question that fails instead of hanging when the input ends. */
function prompter(io: InitIo) {
  const rl = createInterface({ input: io.input, output: io.output });
  const closed = new Promise<never>((_, reject) => {
    rl.once('close', () => {
      reject(new InitError('input ended: nothing was written'));
    });
  });
  closed.catch(() => undefined);
  return {
    ask: (question: string): Promise<string> =>
      Promise.race([rl.question(question), closed]),
    close: () => {
      rl.close();
    },
  };
}

async function choose<T extends string>(
  ask: (q: string) => Promise<string>,
  what: string,
  options: readonly { id: T; note?: string }[],
  fallback: T | undefined,
): Promise<T> {
  const list = options
    .map((o, i) => `  ${String(i + 1)}) ${o.id}${o.note ? ` - ${o.note}` : ''}`)
    .join('\n');
  for (;;) {
    const answer = (
      await ask(
        `${what}:\n${list}\n${what}${fallback ? ` [${fallback}]` : ''}: `,
      )
    ).trim();
    if (answer === '' && fallback) return fallback;
    const byNumber = options[Number(answer) - 1];
    if (/^\d+$/.test(answer) && byNumber) return byNumber.id;
    const byName = options.find((o) => o.id === answer);
    if (byName) return byName.id;
  }
}

/**
 * `init [--profile] [--framework] [--database] [--yes]`: detects the host,
 * asks for what no flag gave (the profile has no default), writes one new
 * configuration file and returns the lines to add to the server setup.
 */
export async function runInitCli(
  args: readonly string[],
  io: InitIo,
): Promise<{ output: string; code: number }> {
  try {
    const flags = parseFlags(args);
    const project = detectProject(io.cwd);
    const profile = flags.profile
      ? pick<ProfileId>('profile', flags.profile, PROFILE_IDS)
      : undefined;
    const framework = flags.framework
      ? pick<Framework>('framework', flags.framework, FRAMEWORKS)
      : undefined;
    const database = flags.database
      ? pick<DatabaseDriver>('database', flags.database, DATABASES)
      : undefined;

    let choices: InitChoices;
    if (profile && framework && database) {
      choices = { profile, framework, database };
    } else if (flags.yes || !io.interactive) {
      // The profile decides what is collected: never guess it.
      if (!profile)
        throw new InitError(
          `--profile is required ${flags.yes ? 'with --yes' : 'without a terminal'}: ${PROFILE_IDS.join(', ')}\n${USAGE}`,
        );
      choices = {
        profile,
        framework: framework ?? project.framework,
        database: database ?? project.database,
      };
    } else {
      const { ask, close } = prompter(io);
      try {
        const profiles = loadProfiles();
        const also =
          project.frameworks.length > 1
            ? ` (also ${project.frameworks.slice(1).join(', ')})`
            : '';
        io.output.write(
          `Detected: ${project.framework}${also}, ${project.database}.\n`,
        );
        choices = {
          profile:
            profile ??
            (await choose<ProfileId>(
              ask,
              'Profile',
              PROFILE_IDS.map((id) => ({ id, note: profiles[id].for })),
              undefined,
            )),
          framework:
            framework ??
            (await choose<Framework>(
              ask,
              'Framework',
              FRAMEWORKS.map((id) => ({ id })),
              project.framework,
            )),
          database:
            database ??
            (await choose<DatabaseDriver>(
              ask,
              'Database',
              DATABASES.map((id) => ({ id })),
              project.database,
            )),
        };
      } finally {
        close();
      }
    }

    const { fileName, setup } = writeConfig(io.cwd, project, choices);
    return {
      output: [
        `Wrote ${fileName} (profile ${choices.profile}, ${choices.database}).`,
        '',
        `Add to your ${choices.framework} setup:`,
        '',
        setup,
        '',
        `Then set \`authorize\` in ${fileName} and run: npx zaehlwerk doctor ./${fileName}`,
      ].join('\n'),
      code: 0,
    };
  } catch (error) {
    if (error instanceof InitError)
      return { output: `zaehlwerk init: ${error.message}`, code: 1 };
    throw error;
  }
}
