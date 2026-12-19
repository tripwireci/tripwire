import { run } from './run.ts';

run(process.env, { annotations: true, log: (line) => console.log(line) })
  .then((outcome) => {
    process.exitCode = outcome.exitCode;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`::error title=Tripwire::${message.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
    process.exitCode = 1;
  });
