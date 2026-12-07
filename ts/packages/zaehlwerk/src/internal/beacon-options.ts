// Shared by the client `<Pageview />` components (react-router, next): they
// pass the same three optional props on to `pageview()`. Internal: not an
// entry point.

import type { BeaconOptions } from '../browser/index.js';

/** The options for `pageview()`, leaving out what the caller did not set. */
export function beaconOptions(props: BeaconOptions): BeaconOptions {
  const options: BeaconOptions = {};
  if (props.endpoint !== undefined) options.endpoint = props.endpoint;
  if (props.basePath !== undefined) options.basePath = props.basePath;
  if (props.respectGpc !== undefined) options.respectGpc = props.respectGpc;
  return options;
}
