# Contributing to QueryLab

Branch from `develop` and target it with a focused pull request. Reserve `master` for reviewed releases. Document any changes to supported SQL, fixture formats or MCP output and include an example that demonstrates the behavior.

Use Node 24, npm and Docker with Linux containers. Run these from the checkout.

~~~sh
npm ci
npm run release:check
npm run lint
npm test
docker pull postgres@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67
npm run test:integration
npm run test:pack
~~~

Extend the broad end-to-end workflows under `tests/`. Use small synthetic fixtures and never commit real customer data, credentials or local run directories. The packaged checks install the archive in a clean project and exercise the CLI, MCP and TypeScript interface. Large [benchmarks](BENCHMARKS.md) and model evaluations are separate opt-in runs.

For version changes and publication, follow [RELEASING.md](RELEASING.md).
