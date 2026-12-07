// Writes dist/browser/integrity.json: the Subresource Integrity hash of the
// beacon exactly as built (dist/browser/index.js), so a host that serves the
// file itself can pin it. Runs after tsc (the "postbuild" script). Output is
// not committed.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const file = new URL('../dist/browser/index.js', import.meta.url);
const integrity = `sha384-${createHash('sha384')
  .update(readFileSync(file))
  .digest('base64')}`;
writeFileSync(
  new URL('integrity.json', file),
  `${JSON.stringify({ file: 'dist/browser/index.js', integrity }, null, 2)}\n`,
);
