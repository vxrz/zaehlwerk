'use client';
// zaehlwerk/next/client: `<Pageview />` for the Next.js App Router. It
// holds no behaviour of its own: it finds the route template of the current
// pathname and hands it to `pageview()` from `zaehlwerk/browser`. React and
// Next are optional peer dependencies of this entry point only; the server
// entry never imports it.

import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { pageview, type BeaconOptions } from '../browser/index.js';
import { beaconOptions } from '../internal/beacon-options.js';
import { matchTemplate } from './templates.js';

export interface PageviewProps extends BeaconOptions {
  /**
   * A fixed template for this component, such as `/processes/:id`. Wins over
   * `manifest`. Never build it from the URL: that would send raw ids.
   */
  route?: string;
  /**
   * The templates of the app, from `generateManifest()` or the
   * `zaehlwerk-next-manifest` command. The current pathname is matched
   * against them; a pathname that matches none sends nothing.
   */
  manifest?: readonly string[];
}

/**
 * Sends one page view for each navigation to a different pathname. It
 * renders nothing. Without `route` or a matching `manifest` entry it sends
 * nothing, and it never sends the pathname itself.
 */
export function Pageview(props: PageviewProps): null {
  const { route, manifest, endpoint, basePath, respectGpc } = props;
  const pathname = usePathname();
  // The last pathname handled. A ref survives React StrictMode's second run
  // of the effect, so a navigation counts once; a query change and a
  // re-render leave the pathname as it is.
  const last = useRef<string | null>(null);

  useEffect(() => {
    if (pathname === null || last.current === pathname) return;
    last.current = pathname;
    let template: string | null = null;
    if (route !== undefined) template = route === '' ? null : route;
    else if (manifest !== undefined)
      template = matchTemplate(manifest, pathname);
    if (template === null) return;
    pageview(template, beaconOptions({ endpoint, basePath, respectGpc }));
  }, [pathname, route, manifest, endpoint, basePath, respectGpc]);

  return null;
}
