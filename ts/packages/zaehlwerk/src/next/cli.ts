#!/usr/bin/env node
// The package's one command.
//   `zaehlwerk doctor <config module> [--annex <file>]`: checks an installation.
//   `zaehlwerk-next-manifest <appDir> <outFile>`: writes the route templates
//   of an App Router tree as JSON (see `generateManifest`).
import { runDoctorCli } from '../doctor/cli.js';
import { runManifestCli } from './manifest.js';

const args = process.argv.slice(2);
try {
  if (args[0] === 'doctor') {
    const { output, code } = await runDoctorCli(args.slice(1));
    console.log(output);
    process.exitCode = code;
  } else {
    console.log(runManifestCli(args));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
