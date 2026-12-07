// Package zaehlwerk is the Go SDK of Zählwerk: embedded, privacy-first
// usage analytics stored in the host's own database.
//
// It is being ported from the TypeScript SDK. Today it loads profiles,
// validates a Config and describes it (DescribeConfiguration,
// RenderCompliance); it does not yet ingest or query events.
// The ground rules are in docs/decisions/0010-sdk-ground-rules.md.
package zaehlwerk

// Version is the version of this SDK. It is reported as `software` in
// the compliance description.
const Version = "0.1.0-dev"
