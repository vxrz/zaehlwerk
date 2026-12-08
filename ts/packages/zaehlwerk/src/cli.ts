#!/usr/bin/env node
// `zaehlwerk init`, `zaehlwerk doctor <config module> [--annex <file>]` and
// `zaehlwerk next-manifest <appDir> <outFile>`.
import { runDoctorCli } from './doctor/cli.js';
import { runInitCli } from './init/cli.js';
import { runManifestCli } from './next/manifest.js';

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'init') {
    const { output, code } = await runInitCli(args, {
      cwd: process.cwd(),
      input: process.stdin,
      output: process.stdout,
      interactive: process.stdin.isTTY && process.stdout.isTTY,
    });
    console.log(output);
    process.exitCode = code;
  } else if (command === 'doctor') {
    const { output, code } = await runDoctorCli(args);
    console.log(output);
    process.exitCode = code;
  } else if (command === 'next-manifest') {
    console.log(runManifestCli(args));
  } else {
    console.error(
      'usage: zaehlwerk init [--profile <id>] [--framework <name>] [--database <driver>] [--yes]\n       zaehlwerk doctor <config module> [--annex <file>]\n       zaehlwerk next-manifest <appDir> <outFile>',
    );
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
