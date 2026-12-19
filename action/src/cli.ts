import { run } from './run.ts';

const FLAGS = [
  'licence-key', 'bundle-url', 'bundle-path', 'public-key', 'api-url', 'warn-days',
  'fail-on-shutdown', 'fail-on-licence-flip', 'scan-path', 'docs-base-url',
];

const HELP = `tripwire-scan: check a repository for model shutdowns and dependency licence changes.

Usage: tripwire-scan [path] [--bundle-path FILE | --bundle-url URL] [options]

Options:
${FLAGS.map((f) => `  --${f} <value>`).join('\n')}
  --today YYYY-MM-DD     evaluate dates as of this day
  --help

Everything runs locally. Only the signed feed bundle is downloaded.`;

export function argvToEnv(argv: string[], base: Record<string, string | undefined>): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...base };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      env.__HELP = '1';
      continue;
    }
    if (arg.startsWith('--')) {
      const [flag, inline] = arg.slice(2).split(/=(.*)/s, 2);
      const value = inline ?? argv[++i] ?? '';
      if (flag === 'today') env.TRIPWIRE_TODAY = value;
      else if (FLAGS.includes(flag)) env[`INPUT_${flag.toUpperCase()}`] = value;
      else throw new Error(`Unknown option --${flag}`);
      continue;
    }
    env['INPUT_SCAN-PATH'] = arg;
  }
  return env;
}

async function main(): Promise<void> {
  const env = argvToEnv(process.argv.slice(2), process.env);
  if (env.__HELP) {
    console.log(HELP);
    return;
  }
  env.GITHUB_WORKSPACE ??= process.cwd();
  const outcome = await run(env, {
    annotations: env.GITHUB_ACTIONS === 'true',
    log: (line) => console.log(line),
  });
  process.exitCode = outcome.exitCode;
}

main().catch((err: unknown) => {
  console.error(`tripwire-scan: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 2;
});
