# Releases and how to check one

A release of samplestead is made by a workflow in this repository, not on someone's computer. This page says what a release holds, how to check that a download is the file that workflow built, and how a maintainer makes one.

> **Not exercised yet.** At the time of writing no release has been made through this workflow. The steps below are how it is built to work. The commands for checking a release were written from the documentation of the tools and have not been run against a real samplestead release. This note goes away once the first release has been checked.

## What a release holds

Each release on the [releases page](https://github.com/labalmanac/samplestead/releases) carries these files, where `X.Y.Z` is the version:

| File | What it is |
|---|---|
| `samplestead-X.Y.Z.tgz` | The package: the built server and web app, the skill file and the compliance and validation documents. It is the file `npm pack` makes. |
| `samplestead-X.Y.Z.cdx.json` | A CycloneDX bill of materials: every dependency in the tree the package was built from, with versions. |
| `samplestead-X.Y.Z.provenance.sigstore.json` | A signed statement of where and how the package was built: the repository, the commit, the workflow and the run ([SLSA build provenance](https://slsa.dev/spec/v1.0/provenance)). |
| `samplestead-X.Y.Z.sbom.sigstore.json` | The bill of materials, signed and bound to the package's SHA-256. |
| `SHA256SUMS` | SHA-256 checksums of the files above. |

The two `.sigstore.json` files are signed through [Sigstore](https://www.sigstore.dev) with the identity of the workflow run that built the package. No long-lived signing key exists, so there is none to leak. The signature is recorded in Sigstore's public transparency log.

What this does and does not tell you:

- It tells you that the package was built by the release workflow of this repository from the tagged commit, and that it has not changed since.
- It does not tell you that the code is free of faults, and it says nothing about fitness for regulated use. See [Regulated use](compliance/README.md).
- The source archives that GitHub adds to every release ("Source code (zip)" and "(tar.gz)") are made by GitHub and are not signed by this workflow.

## Check a download

With the [GitHub CLI](https://cli.github.com):

```bash
gh attestation verify samplestead-X.Y.Z.tgz --repo labalmanac/samplestead
```

This looks up the attestation for the file's SHA-256, checks the signature, and checks that it was made by a workflow of this repository. To hold it to the release workflow and see what was signed:

```bash
gh attestation verify samplestead-X.Y.Z.tgz --repo labalmanac/samplestead \
  --signer-workflow labalmanac/samplestead/.github/workflows/release.yml
```

On a machine that cannot reach GitHub, download the `.sigstore.json` files with the package and pass one as a bundle:

```bash
gh attestation verify samplestead-X.Y.Z.tgz --repo labalmanac/samplestead \
  --bundle samplestead-X.Y.Z.provenance.sigstore.json
```

To check the bill of materials attestation, add `--predicate-type https://cyclonedx.org/bom`.

A plain checksum comparison catches a damaged download, though not a replaced release:

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

## Install from a release

You need Node.js 22.13 or newer.

```bash
npm install -g ./samplestead-X.Y.Z.tgz
samplestead demo
```

samplestead is not published to the npm registry. Installing from the release file, or building from source as the [README](../README.md#try-it-in-two-minutes) shows, are the two ways to get it.

## Make a release (maintainers)

1. Set the new version in `package.json` and `package-lock.json` (`npm version X.Y.Z --no-git-tag-version` does both).
2. In `CHANGELOG.md`, put the notes under a heading `## X.Y.Z (YYYY-MM-DD)`. If there is an "Unreleased" section, move its notes there.
3. In `CITATION.cff`, set `version` and `date-released` to match.
4. Update the supported version in `SECURITY.md` if the minor version changed.
5. Run `node .github/scripts/release-check.mjs`. It fails when those files disagree. `npm test` runs the same check.
6. Merge to `main`, then tag that commit and push the tag:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

The tag starts `.github/workflows/release.yml`. It checks the version files again, runs the type check and the tests, builds the package, writes the bill of materials, signs the attestations and publishes the release with the changelog section as its notes. If any step fails, no release is published. Fix the problem, delete the tag and push it again.

If the repository is linked to Zenodo, publishing the release also archives it there and gives it a DOI. See [Citing samplestead](citing.md).

Two things the workflow depends on:

- Artifact attestations are available to public repositories, and to private ones only on some GitHub plans. In a private repository without them, the two attest steps fail and no release is published.
- The workflow publishes with the repository's own token and needs no secret.
