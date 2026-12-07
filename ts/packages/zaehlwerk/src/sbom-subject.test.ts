import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const fixture = new URL(
  '../scripts/fixtures/npm-sbom-workspace.cdx.json',
  import.meta.url,
);
const script = new URL('../scripts/sbom-subject.js', import.meta.url);

interface Bom {
  metadata: { component: { 'bom-ref': string; purl: string; name: string } };
  components: { 'bom-ref': string }[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

// A plain ES module script without type declarations.
const { setSubject } = (await import(script.href)) as {
  setSubject: (bom: Bom) => Bom;
};

const load = () => JSON.parse(readFileSync(fixture, 'utf8')) as Bom;

describe('sbom-subject', () => {
  it('starts from an npm SBOM whose subject is the workspace root', () => {
    // The fixture is real `npm sbom -w zaehlwerk` output, root version in.
    expect(load().metadata.component.purl).toBe(
      'pkg:npm/zaehlwerk-workspace@0.0.0',
    );
  });

  it('makes the zaehlwerk package the subject and keeps the file consistent', () => {
    const out = setSubject(load());
    const { component } = out.metadata;
    expect(component.name).toBe('zaehlwerk');
    expect(component.purl).toBe(`pkg:npm/${component['bom-ref']}`);
    expect(out.components.map((c) => c['bom-ref'])).not.toContain(
      component['bom-ref'],
    );
    const refs = new Set([
      component['bom-ref'],
      ...out.components.map((c) => c['bom-ref']),
    ]);
    for (const d of out.dependencies) {
      expect(refs.has(d.ref)).toBe(true);
      for (const r of d.dependsOn) expect(refs.has(r)).toBe(true);
    }
    expect(JSON.stringify(out)).not.toContain('zaehlwerk-workspace');
  });

  it('moves the root’s direct dependencies to the subject', () => {
    const bom = load();
    bom.components.push({ 'bom-ref': 'left-pad@1.0.0' });
    bom.dependencies[0]?.dependsOn.push('left-pad@1.0.0');
    bom.dependencies.push({ ref: 'left-pad@1.0.0', dependsOn: [] });
    const out = setSubject(bom);
    const own = out.dependencies.find(
      (d) => d.ref === out.metadata.component['bom-ref'],
    );
    expect(own?.dependsOn).toEqual(['left-pad@1.0.0']);
  });

  it('refuses an SBOM without the package', () => {
    const bom = load();
    bom.components = [];
    expect(() => setSubject(bom)).toThrow('no component named zaehlwerk');
  });

  it('runs as a command on files', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'zw-sbom-')), 'out.json');
    execFileSync(process.execPath, [script.pathname, fixture.pathname, out]);
    const bom = JSON.parse(readFileSync(out, 'utf8')) as Bom;
    expect(bom.metadata.component.name).toBe('zaehlwerk');
  });
});
