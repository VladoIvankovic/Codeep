# Release Process

How a CLI release works from 4.0 on. The repository stays on the personal
account `VladoIvankovic`. The Mac app and the website have their own steps,
listed at the end in the order they go on release day.

## What a release is

Pushing a tag `v<version>` runs `.github/workflows/release-binaries.yml`:

1. **build** runs the tests, compiles the binaries (`codeep-darwin-aarch64`,
   `codeep-darwin-x86_64`, `codeep-linux-x86_64`, `codeep-linux-aarch64`),
   packs each as a `.tar.gz` and attaches them to a **draft** GitHub Release.
   The body is the matching `## [version]` section of `CHANGELOG.md`, or
   GitHub's generated notes if there is none. A draft is not public and is not
   `/releases/latest`, so `install.sh` still serves the previous version.
2. **publish-npm** checks that the tag matches `package.json` and runs
   `npm publish` with npm **Trusted Publishing**: an OIDC token for this
   repository and this workflow file. There is no `NPM_TOKEN`.
3. **publish-release** runs only after npm succeeded. It publishes the draft
   and marks it latest, so the binaries and the install script go public.
4. **update-homebrew** runs after npm. It waits up to 12 minutes for the
   tarball on the registry, then bumps `Formula/codeep.rb` in `homebrew-codeep`
   (uses the `HOMEBREW_TAP_TOKEN` secret).

A failure in build or publish-npm leaves only a draft. Nothing users can see
has changed.

Nothing is published by hand.

## Before the tag

- **Trusted publisher.** On npmjs.com, codeep → Settings → Trusted publisher
  must list GitHub Actions, `VladoIvankovic/Codeep`, `release-binaries.yml`, no
  environment. A new entry says "Pending validation" and expires unless a
  publish uses it within 48 hours. If it expired, delete it and add it again
  with the same values right before the release.
- **CHANGELOG.** A `## [x.y.z] — YYYY-MM-DD` section with the real date, a
  one-line `> TL;DR` under the heading (the website's RSS feed and the social
  posts read it), then `### Added / Changed / Fixed`. Commit it.
- **Website docs.** If commands, defaults or the upgrade path changed, update
  the pages under `Codeep-web/site/docs/` in the same release. The website is
  deployed only after npm has the version (below).

## Steps

1. From a clean working tree:

   ```bash
   npm run release patch   # or minor | major | x.y.z
   ```

   It refuses a dirty tree or a missing CHANGELOG section, runs `npm test`, runs
   `npm version` (bumps `package.json`, regenerates `src/version.ts`, commits
   and tags), checks the baked version, then pushes the commit and the tag.
   For 4.0: `npm run release 4.0.0`.

2. Watch the workflow:

   ```bash
   gh run watch -R VladoIvankovic/Codeep
   ```

3. Check what users get, not the green ticks:

   ```bash
   npm view codeep dist-tags
   gh release view v<version> -R VladoIvankovic/Codeep --json isDraft,isLatest,assets
   ```

   `latest` must be the new version, and the release must be `isDraft: false`
   with four assets.

4. Announce it in GitHub Discussions → Announcements. X and Bluesky post
   themselves from the RSS feed once the website is deployed.

## When a run fails

`npm run release` has already pushed the version commit and the tag. **Never
run `npm run release` again** for the same version: it reads the bumped
`package.json` and would skip to the next number.

- **build failed** (tests, compile, upload). Delete the draft and the tag,
  fix on top of `main`, tag the same version again:

  ```bash
  gh release delete v<version> -R VladoIvankovic/Codeep --yes   # if a draft exists
  git push origin :refs/tags/v<version> && git tag -d v<version>
  # fix, commit on top of main, then
  git tag v<version> && git push origin main && git push origin v<version>
  ```

- **publish-npm failed.** The draft stays a draft. If the cause is outside the
  code (an expired trusted publisher, an npm outage), fix it and re-run the
  failed jobs. If the code needs a change, do as for build.

  ```bash
  gh run rerun <run-id> -R VladoIvankovic/Codeep --failed
  ```

- **publish-release failed** after npm published. npm already has the version;
  re-run the failed jobs, or publish the draft yourself:

  ```bash
  gh release edit v<version> -R VladoIvankovic/Codeep --draft=false --latest
  ```

- **update-homebrew failed** because the registry was slow (it has taken more
  than 30 minutes). Wait until this returns 200, then re-run the failed jobs:

  ```bash
  curl -sI https://registry.npmjs.org/codeep/-/codeep-<version>.tgz
  ```

## Release day across the three repositories

1. **CLI:** the steps above, until `npm view codeep dist-tags` shows the version.
2. **Mac app** (`Codeep-MacOs`): set `MARKETING_VERSION`, run
   `./scripts/notarize-developer-id.sh` (it bumps the build number, notarizes
   and prints the Sparkle `<item>`), replace `unreleased` in its CHANGELOG with
   the date, then add the item to `Codeep-web/public/appcast.xml` and the DMG to
   `Codeep-web/public/downloads/`.
3. **Website** (`Codeep-web`), after npm has the version:

   ```bash
   python3 scripts/gen-releases.py ..    # release notes + rss.xml from this CHANGELOG
   python3 scripts/release-flip.py       # "V4 preview" wording → release wording
   python3 scripts/gen-mac-releases.py   # Mac release notes from public/appcast.xml
   python3 scripts/site-chrome.py --check
   root=$(sh ./deploy.sh) && python3 -IB scripts/validate-static.py "$root"
   ```

   Then deploy the checked document root. Keep the GUIDs in `rss.xml` stable,
   or IFTTT posts old releases again.

## Users update

```bash
npm install -g codeep@latest                      # npm
curl -fsSL https://codeep.dev/install.sh | bash   # install script
```

The Mac app updates itself through Sparkle.

## Rollback

Unpublishing is discouraged; publish a patch version instead. If you must, npm
allows it within 72 hours: `npm unpublish codeep@x.y.z`. A published GitHub
Release can be turned back into a draft with
`gh release edit v<version> --draft=true`, which also takes it out of
`install.sh`.

## Version numbering

[Semantic Versioning](https://semver.org/): major for breaking changes, minor for
new features, patch for fixes.
