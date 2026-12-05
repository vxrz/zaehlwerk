// The build-time manifest of an App Router tree: the route templates of all
// its page files as a JSON list. Dependency-free (`node:fs` only). Next has
// no runtime API for the matched route pattern, so `<Pageview manifest />`
// matches the current pathname against this list.

import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_EXTENSIONS, templatesFromFile } from './templates.js';

export interface ManifestOptions {
  /** The page file extensions; default the ones Next accepts. */
  pageExtensions?: readonly string[];
}

function pageFiles(root: string, dir: string, out: string[]): void {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') pageFiles(root, path, out);
    } else if (entry.isFile()) out.push(path);
  }
}

function scan(
  appDir: string,
  options: ManifestOptions,
): { templates: string[]; skipped: string[] } {
  const files: string[] = [];
  pageFiles(appDir, '', files);
  const extensions = options.pageExtensions ?? PAGE_EXTENSIONS;
  const templates = new Set<string>();
  const skipped: string[] = [];
  for (const file of files) {
    const found = templatesFromFile(file, extensions);
    for (const t of found) templates.add(t);
    const name = file.slice(file.lastIndexOf('/') + 1);
    if (found.length === 0 && extensions.some((e) => name === `page.${e}`))
      skipped.push(file);
  }
  return { templates: [...templates].sort(), skipped: skipped.sort() };
}

/**
 * The sorted, de-duplicated templates of the page files under `appDir`
 * (the `app/` folder, or `src/app/`). See `templatesFromFile` for the rules.
 */
export function generateManifest(
  appDir: string,
  options: ManifestOptions = {},
): string[] {
  return scan(appDir, options).templates;
}

/** Writes `generateManifest(appDir)` to `file` as JSON; returns the list. */
export function writeManifest(
  appDir: string,
  file: string,
  options: ManifestOptions = {},
): string[] {
  const manifest = generateManifest(appDir, options);
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * The command line: `zaehlwerk-next-manifest <appDir> <outFile>`. Returns
 * the text to print, listing page files that gave no template; throws with
 * the usage on a wrong call.
 */
export function runManifestCli(args: readonly string[]): string {
  const [appDir, file, ...extra] = args;
  if (appDir === undefined || file === undefined || extra.length > 0)
    throw new Error('Usage: zaehlwerk-next-manifest <appDir> <outFile>');
  const { templates, skipped } = scan(appDir, {});
  writeFileSync(file, `${JSON.stringify(templates, null, 2)}\n`);
  const lines = [
    `Zählwerk: ${String(templates.length)} route templates written to ${file}`,
  ];
  // Pages that are never counted unless they get a `route` of their own:
  // root catch-alls, intercepting routes, private folders, odd names.
  if (skipped.length > 0)
    lines.push(
      `${String(skipped.length)} page files have no template (give them <Pageview route> if they should count):`,
      ...skipped.map((f) => `  ${f}`),
    );
  return lines.join('\n');
}
