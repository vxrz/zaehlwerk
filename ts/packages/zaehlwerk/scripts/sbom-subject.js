// Makes the published package the subject of a CycloneDX SBOM written by
// `npm sbom -w zaehlwerk`. npm names the private workspace root as
// `metadata.component` and lists the package under `components`; this moves
// the package's entry to `metadata.component` and drops it from
// `components`, with the root's dependency edge removed. npm has no flag for
// it. No dependencies. Usage: node sbom-subject.js <in.json> <out.json>
import process from 'node:process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Rewrites a parsed SBOM so that `zaehlwerk` is its subject. */
export function setSubject(bom, name = 'zaehlwerk') {
  const components = bom.components ?? [];
  const subject = components.find((c) => c.name === name);
  if (subject === undefined)
    throw new Error(`the SBOM has no component named ${name}`);
  const root = bom.metadata?.component?.['bom-ref'];
  const ref = subject['bom-ref'];
  const original = bom.dependencies ?? [];
  // The root's direct dependencies become the subject's; the root's own
  // entry and every reference to it go.
  const direct = (original.find((d) => d.ref === root)?.dependsOn ?? []).filter(
    (r) => r !== ref,
  );
  const dependencies = original
    .filter((d) => d.ref !== root)
    .map((d) => {
      const own = (d.dependsOn ?? []).filter((r) => r !== root);
      return {
        ...d,
        dependsOn: d.ref === ref ? [...new Set([...own, ...direct])] : own,
      };
    });
  return {
    ...bom,
    metadata: { ...bom.metadata, component: subject },
    components: components.filter((c) => c !== subject),
    dependencies,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2);
  if (input === undefined || output === undefined) {
    process.stderr.write('usage: node sbom-subject.js <in.json> <out.json>\n');
    process.exit(2);
  }
  const bom = JSON.parse(readFileSync(input, 'utf8'));
  writeFileSync(output, JSON.stringify(setSubject(bom), null, 2) + '\n');
}
