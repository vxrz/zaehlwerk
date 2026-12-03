// Copies the single source of profiles and migrations from the repository's
// spec/ into ./spec so they ship in the npm package and load from src/ and
// dist/ alike. Output is not committed.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { URL } from 'node:url';

const root = new URL('../../../../spec/', import.meta.url);
const to = new URL('../spec/', import.meta.url);
rmSync(to, { recursive: true, force: true });
mkdirSync(new URL('schema/', to), { recursive: true });
cpSync(new URL('profiles.yaml', root), new URL('profiles.yaml', to));
for (const dialect of readdirSync(new URL('schema/', root), {
  withFileTypes: true,
})) {
  if (!dialect.isDirectory()) continue;
  const from = new URL(`schema/${dialect.name}/`, root);
  const dest = new URL(`schema/${dialect.name}/`, to);
  mkdirSync(dest, { recursive: true });
  for (const f of readdirSync(from)) {
    if (f.endsWith('.sql')) cpSync(new URL(f, from), new URL(f, dest));
  }
}
