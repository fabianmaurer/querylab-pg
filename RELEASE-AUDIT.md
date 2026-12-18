# QueryLab 0.1.0 release audit

The local candidate passed the checks below on 18 December 2026. Registry publication remains disabled by `private: true`. The unscoped name `querylab-pg` returned npm E404 at review time. Only a successful publication secures a name.

## Tested package

- Local artifact `artifacts/2026-12-18/querylab-pg-0.1.0.tgz` contains 90 files and weighs 87,964 bytes. The saved copy matched the SHA-512 integrity value from the consumer test.
- SHA-256 `79f6b27d833f4651f8d83346a8a4870405db4936775491f385c13564b6058a58`.
- MIT metadata and license text agree. The copyright holder uses the project's Git author handle. The optional TLC data is a separate download.

## Checks

| Area | Result |
|---|---|
| Dependency advisories | No known vulnerabilities reported by npm audit for the repository, production dependencies or the clean consumer install |
| Supply chain | npm verified all 155 installed registry signatures and 37 attestations |
| Package contents | Required files, code and declaration sources, internal document links, example fixtures, license and path allowlist passed. No matches for the tested machine paths, npm token patterns or private key headers |
| Consumer | Installed into a fresh directory with spaces and install scripts disabled. Ran the offline npm executable shim, compiled a strict TypeScript consumer and reproduced the counterexample |
| Behavior | Lint, four offline workflows and four packaged PostgreSQL workflows passed on Node 24, including stdio MCP, CLI parity, cleanup and recovery |
| Minimum runtime | Node 22.18 ran CLI help and parsed the orders suite |

These are local Windows checks with Linux database containers. The content scan is pattern based. No new hosted CI, full taxi run, agent campaign or independent security review was performed. Docker Desktop and WSL were verified stopped.

## Before publication

Confirm the publisher account and intended name. Once publication is explicitly approved, remove the private flag, change the README install command to the registry form, rebuild, and repeat the packed checks on the final bytes. Preserve the tested local candidate separately. GitHub publication is a separate decision.
