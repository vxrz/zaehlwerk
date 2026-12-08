# Zählwerk guide

For developers evaluating or adopting Zählwerk, and for works councils
and data-protection officers who check what it does. The
[README](../../README.md) has the pitch and the implementation status.

| Page | Read it to |
|---|---|
| [How it works](how-it-works.md) | Understand ingestion, the visitor hash, the three profiles, the storage tables, rollups, k-anonymity with complementary suppression, the access log and the known limits |
| [Using the TypeScript SDK](typescript.md) | Install from npm, set up `createZaehlwerk`, adapters, jobs, the HTTP API and the dashboard |
| [Using the C# SDK](dotnet.md) | Install from NuGet, set up `ZaehlwerkService`, the ASP.NET Core middleware, `Track`, jobs and the dashboard |
| [SDKs and conformance](sdks.md) | See which SDKs exist and how the spec, the profiles and the scenarios keep them alike |

Reference material:

- [Specification](../../spec/SPEC.md), [profiles](../../spec/profiles.yaml),
  [scenario format](../../spec/scenarios/README.md),
  [schema](../../spec/schema/README.md)
- [Architecture](../ARCHITECTURE.md), [decisions](../decisions/),
  [M1 plan](../plan/m1.md)
- [Local setup](../SETUP-LOCAL.md) (for contributors working with agents)

Reading order for a data-protection review: *How it works*, then the
[profile table](how-it-works.md#the-three-profiles) and the
[known limits](how-it-works.md#known-limits).
