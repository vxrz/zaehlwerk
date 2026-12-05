#!/usr/bin/env node
// `zaehlwerk-next-manifest <appDir> <outFile>`: writes the route templates
// of an App Router tree as JSON (see `generateManifest`).
import { runManifestCli } from './manifest.js';

try {
  console.log(runManifestCli(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
