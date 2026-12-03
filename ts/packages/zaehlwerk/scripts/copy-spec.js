// Copies the single source of profiles and migrations from the repository's
// spec/ into ./spec so they ship in the npm package and load from src/ and
// dist/ alike. profiles.yaml is parsed here and shipped as profiles.json, so
// the runtime needs no YAML parser. Output is not committed.
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { URL } from 'node:url';
import { parse } from 'yaml';

const root = new URL('../../../../spec/', import.meta.url);
const to = new URL('../spec/', import.meta.url);
rmSync(to, { recursive: true, force: true });
mkdirSync(new URL('schema/', to), { recursive: true });
const profiles = parse(readFileSync(new URL('profiles.yaml', root), 'utf8'));
writeFileSync(
  new URL('profiles.json', to),
  `${JSON.stringify(profiles, null, 2)}\n`,
);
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
