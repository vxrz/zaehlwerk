#!/usr/bin/env node
// `zaehlwerk doctor <config module> [--annex <file>]` and
// `zaehlwerk next-manifest <appDir> <outFile>`.
import { runDoctorCli } from './doctor/cli.js';
import { runManifestCli } from './next/manifest.js';

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'doctor') {
    const { output, code } = await runDoctorCli(args);
    console.log(output);
    process.exitCode = code;
  } else if (command === 'next-manifest') {
    console.log(runManifestCli(args));
  } else {
    console.error(
      'usage: zaehlwerk doctor <config module> [--annex <file>]\n       zaehlwerk next-manifest <appDir> <outFile>',
    );
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
