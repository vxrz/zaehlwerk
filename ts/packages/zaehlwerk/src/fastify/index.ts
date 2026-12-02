// Stub. The Fastify adapter must not import fastify at module load for
// importers of "zaehlwerk" alone (see docs/decisions/0002).
export const ADAPTER = 'fastify' as const;
