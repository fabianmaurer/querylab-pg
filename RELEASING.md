# Releasing QueryLab

Only release with the maintainer's explicit approval. Pushes, merges and tags run checks only. The manual **Release QueryLab** workflow defaults to **dry-run**. Keep `private: true` in the repository. The packer removes it, development dependencies and scripts only in a temporary copy.

## Prepare

Keep both version fields in `server.json` and the README launch example aligned with the npm version. Run `mcp-publisher validate` before merging. The package's `mcpName` must match the registry name.

1. On `develop`, use `npm version <version> --no-git-tag-version` for a new version. For the initial 0.1.0, keep the existing version. Update the first heading in [CHANGELOG.md](CHANGELOG.md) to `## <version>` with release bullets. Stable versions use `latest`. Suffixes like `-rc.1`, `-alpha.1` and `-beta.1` use `next` and a GitHub prerelease.
2. Run `npm ci`, pull the image in [CONTRIBUTING.md](CONTRIBUTING.md) and run `npm run release:dry-run`. This checks metadata, lint, offline workflows, npm audit, archive contents and installed behavior with Docker. Local archives in `release-output/` are for rehearsal only.
3. Review the release PR from `develop` into `master` and require green end-to-end checks. Keep master at this commit through finalization. Ensure the workflow is on GitHub's default branch. Configure GitHub environments **npm** and **github-release** to allow deployments only from master, with reviewer approval where available.
4. In GitHub Actions run **Release QueryLab** on **master**, operation **dry-run**, version without a leading v. Leave **build_run** blank. Record the successful run ID from the URL and review the commit and SHA-512 in its summary. The verified-package artifact expires after 30 days.

## First public staging only

**Staging a new name creates a public placeholder on npm.** Confirm approval, package availability, the publisher account and two-factor authentication first. Use a clean checkout of the exact master commit, GitHub CLI and Node 24. Replace RUN_ID with the dry-run ID. Download into an empty directory.

~~~sh
gh run download RUN_ID --repo fabianmaurer/querylab-pg --name verified-package --dir verified
node scripts/release.mjs verify verified
npm login --registry=https://registry.npmjs.org/
npm whoami --registry=https://registry.npmjs.org/
~~~

Compare the digest with the run summary. For the first stable release, stage those exact bytes.

~~~sh
npx --yes --package=npm@11.15.0 npm stage publish ./verified/querylab-mcp-0.1.0.tgz --registry=https://registry.npmjs.org/ --access public --tag latest --ignore-scripts
~~~

Use `npm.cmd` and `npx.cmd` if PowerShell blocks scripts. Keep browser sign-in, tokens and second factors private. Continue to approval and finalization below.

## Subsequent staging

After the first release configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions, owner `fabianmaurer`, repository `querylab-pg`, workflow `release.yml`, environment `npm`. Grant staging only. No npm token secret is needed.

Run **stage** on master with the same version and the original **dry-run** ID in **build_run**. The workflow verifies the source run, commit and archive, then uses OIDC to submit the package for review.

## Approve and finalize

After GitHub release creation the registry job publishes `server.json` using GitHub OIDC. Verify the version at [the registry API](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.fabianmaurer%2Fquerylab-mcp/versions/latest). If only registration fails, retry the failed job after checking the registry. Never stage the same npm version again.

1. Review the [staged package](https://docs.npmjs.com/staged-publishing/) on npm. Check the version, distribution tag and archive against the approved build. Reject unexpected changes. Approve with the maintainer's second factor.
2. Run **finalize** on master with the same version and original **dry-run** ID. It checks the public npm version, channel, integrity and downloaded bytes before creating the GitHub tag and release from the changelog. Confirm the GitHub tag points at the tested commit and the release links to npm.
3. If npm is still propagating or GitHub fails, retry **finalize** with the original ID. Never republish or move a conflicting tag. If the artifact expired, master changed or the digest differs, stop and reconcile the published archive with the saved commit and digest before manual recovery. A broken public version requires a new patch release.
