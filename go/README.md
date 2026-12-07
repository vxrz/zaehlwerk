# zaehlwerk (Go)

The Go SDK of Zählwerk, module `github.com/vxrz/zaehlwerk/go`. It is
being ported from the TypeScript SDK and has no usable API yet. The
ground rules are in [decision 0010](../docs/decisions/0010-sdk-ground-rules.md),
and the status is in [SDKs and conformance](../docs/guide/sdks.md).

## Develop

```sh
../scripts/sdk-assets.sh   # profiles.json, migrations, dashboard bundle
gofmt -l .
go vet ./...
go test ./...
```

`make check` at the repository root runs these steps when `go` is installed.
