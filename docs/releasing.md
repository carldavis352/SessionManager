# Releasing

Releases are automatic. Every push to `master` runs the **Release** workflow
(`.github/workflows/release.yml`); when the commits since the last release call for a new version,
[semantic-release](https://semantic-release.org) tags it and publishes a GitHub release with the
installer and its checksums. Nothing is published to npm, and nobody edits a version number by hand.

## How the version is worked out

From the conventional-commit types of the commits that reached `master` since the last `vX.Y.Z` tag
(a pull request merged with its title as the commit counts as one commit of its title's type):

| Commit | Release |
| --- | --- |
| `feat:` / `feat(scope):` | minor (1.2.0 to 1.3.0) |
| `fix:`, `perf:`, `revert:` | patch (1.2.0 to 1.2.1) |
| any type with `!` (`feat!:`) or a `BREAKING CHANGE:` footer | major (1.2.0 to 2.0.0) |
| `docs`, `test`, `chore`, `ci`, `build`, `style`, `refactor` | none by themselves |

The highest one wins. If nothing since the last release is a `feat`, `fix`, `perf` or breaking
change, the run ends with "No release" and tags nothing. The release notes are made from the
commit titles (Features, Bug fixes, Performance, Reverts, Refactoring, Documentation), so write
titles that read well to someone who has not seen the code. They are public: no names, hosts or
addresses (see `AGENTS.md`).

## The first release

The repository has no tag yet, and semantic-release starts at **1.0.0** when there is no earlier
release and at least one `feat` or `fix` (history has many). So merging this work to `master` is
all it takes: the Release workflow runs, the dry run says "the next release version is 1.0.0", the
artifacts are built, and `v1.0.0` and its GitHub release appear. A local check without publishing:
the same pinned `npx --yes -p semantic-release@25.0.9 … semantic-release --dry-run --no-ci` command
the workflow uses (copy it from `.github/workflows/release.yml`; it needs `GITHUB_TOKEN` to check the
GitHub plugin, and a branch that exists on the remote; it pushes and publishes nothing).
semantic-release is not a dependency of the app: the workflow fetches it at pinned versions, so its
bundled tools never reach `npm audit` or an install.

## What a release has

On the release page and as the tag `vX.Y.Z`:

- `session-manager-setup-X.Y.Z.exe`: the Windows installer (Node.js 24 included).
- `session-manager-vX.Y.Z.tar.gz`: the source, with the version in `package.json`. This is what
  `SM_TARBALL` for `deploy/install.sh` takes.
- `session-manager-docs-vX.Y.Z.pdf`: the documentation, from `npm run docs:pdf` (printed with the
  runner's Edge). If it cannot be made, the build fails and nothing is released.
- `SHA256SUMS`: the SHA-256 of each of the files above.

The workflow's jobs: **test** (typecheck and tests on Linux and Windows), **version** (a dry run:
is there a release, and which version), **build** (on Windows: the files above, `SHA256SUMS`, and a
build provenance attestation), **release** (semantic-release for real, with the built files
attached). A second push waits for the run in progress. The release job checks out the commit that
was built; if `master` moved meanwhile it stops, and the next run releases both.

## One version, everywhere

The version of a release is its **tag**. The repository itself keeps `"version": "0.0.0-development"`
in `package.json` and makes no release commit (see the next section), so each way of getting a
release writes the tag's version into `package.json` in its copy (`scripts/stamp-version.ts`):

- the source tarball and the Windows installer are built with it;
- `deploy/install.sh` (newest tag, or `--version vX.Y.Z`) stamps the checkout it makes from a tag;
- `session-manager manager pair` and the dashboard's Add a computer read `package.json`
  (`src/shared/version.ts`), so the Linux and macOS join command they print fetches the script of
  that same tag and passes `--version vX.Y.Z`. A development checkout (0.0.0-development) installs
  `master` instead.

## Why tags only (the `master` ruleset)

`master` requires a reviewed pull request for every change. The usual semantic-release setup
(`@semantic-release/git`) pushes a "chore(release)" commit with the new version and `CHANGELOG.md`
straight to `master`, which that ruleset refuses unless the GitHub Actions bot, or a token you keep
as a secret (for example `RELEASE_TOKEN`), is allowed to bypass it. This project instead creates **only the
tag and the release**, so the ruleset stays as it is and no secret is needed: the workflow uses the
built-in `GITHUB_TOKEN` with `contents: write`, `issues: write` and `pull-requests: write`
(semantic-release comments on what a release contains).

The trade-offs:

- There is no `CHANGELOG.md` in the repository and no version bump in `package.json`: the
  changelog is the release notes on the Releases page, and the version is the tag (hence the
  stamping above). `@semantic-release/changelog`, `@semantic-release/git` and
  `@semantic-release/npm` are left out for that reason; a test guards it.
- Tags must be allowed for the Actions bot: if you add a tag ruleset for `v*`, let the GitHub
  Actions app create them.
- If you would rather have a changelog committed, add the git and changelog plugins to
  `.releaserc.json`, set the bypass on the `master` ruleset for the Actions app or a fine-grained
  token (contents write on this repository only) in `RELEASE_TOKEN`, pass it to the checkout and
  as `GITHUB_TOKEN` of the release job, and allow `chore(release): vX.Y.Z [skip ci]` (already
  accepted by `scripts/check-commit-msg.ts`).

## Checking a download

`SHA256SUMS` lists each file's hash; GitHub also keeps a signed build provenance attestation for
every file, made by the workflow run that built it.

```sh
sha256sum --check --ignore-missing SHA256SUMS                  # Linux, macOS (shasum -a 256 -c on a Mac)
(Get-FileHash .\session-manager-setup-1.0.0.exe -Algorithm SHA256).Hash   # PowerShell: compare by eye
gh attestation verify session-manager-setup-1.0.0.exe --repo carldavis352/SessionManager
gh attestation verify SHA256SUMS --repo carldavis352/SessionManager
```

**Not signed:** the installer has no Authenticode code signature, so Windows SmartScreen may warn
about it ("unknown publisher"); the checksum and attestation are how to know it is the project's
build. The source tarball and `SHA256SUMS` are not signed with a key either, only attested.
`deploy/install.sh` checks a tarball it is given against the release's `SHA256SUMS` before using it.

## Running it again by hand

- **A run failed before the release job** (a flaky test, a runner problem): open Actions, Release,
  the run, and "Re-run failed jobs", or "Run workflow" with branch `master`. Nothing was tagged, so
  it is safe.
- **The release job failed after the tag was made** (for example the upload): delete the release
  and the tag (`gh release delete vX.Y.Z --cleanup-tag`), then run the workflow again; semantic-release
  makes the same version again from the same commits.
- **A version you did not want:** a release cannot be taken back quietly. Delete it and its tag as
  above, then fix the commit that caused it before the next run. Do not reuse a version number people
  may already have installed; make the next one instead.
- To build the installer alone without releasing, run **Windows installer** by hand (Actions, Windows
  installer, optional version): it keeps the installer and `SHA256SUMS` as a build artifact for a
  few days.

## A pre-release

Releases come from `master` only. For a pre-release (a beta to try before the real one):

1. Make a branch such as `beta` and add it to `.releaserc.json`:
   `"branches": ["master", { "name": "beta", "prerelease": true }]`. Commits on `beta` then release
   `1.1.0-beta.1`, `1.1.0-beta.2`, and so on, marked as a pre-release on GitHub; `deploy/install.sh`'s
   default (the newest plain `vX.Y.Z` tag) never picks them, but `--version v1.1.0-beta.1` does.
2. Add the branch to `on.push.branches` in `release.yml`, and change the version job's
   `github.ref == 'refs/heads/master'` check to allow it.
3. Merge `beta` into `master` when it is ready; the next plain release follows.
