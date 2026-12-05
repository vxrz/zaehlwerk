// The one part of `next` the client entry uses, declared here so the build
// does not need the (large) `next` package. It is a type-only stand-in for
// the build: it is not emitted, and what an app sees is its own `next`.
declare module 'next/navigation' {
  /** The current pathname, without Next's `basePath`; `null` outside the App Router. */
  export function usePathname(): string | null;
}
