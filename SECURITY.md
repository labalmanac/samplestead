# Security policy

## Supported versions

Security fixes go into the latest release. Older releases are not patched.

| Version | Supported |
|---|---|
| 0.8.x | Yes |
| older | No |

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. That opens a private advisory that only the maintainers can see.

Include what you can of:

- the version or commit you tested,
- how to reproduce the problem, with the smallest example you have,
- what an attacker gains: which data can be read or changed, and with which account or access.

What to expect:

- an acknowledgement within 5 working days,
- an assessment, and a plan if we confirm the problem, within 15 working days,
- a fix in a new release, an advisory that describes the problem, and credit to you if you want it.

Please give us a reasonable time to release a fix before you publish details. We will not take legal action against research done in good faith that follows this policy.

## What counts

samplestead holds a lab's records, so these matter most:

- reading or changing records, accounts or settings without a sign-in, or beyond a member's role,
- changing or removing an audit entry, a signature, a locked entry or an attachment through the application, or in a way that `samplestead verify` does not detect,
- signing as another person,
- getting the assistant to read accounts, sessions or settings, to change records without a person's confirmation, or to send record content to an address outside the configured model,
- script injection through record text, imported files, attachments or views.

Known limits, which are documented and not vulnerabilities:

- The server speaks plain HTTP and expects a TLS proxy in front of it for network use.
- Someone with write access to the data folder on the host can replace the database. The audit trail is tamper-evident, not tamper-proof. See [docs/compliance/gap-assessment.md](docs/compliance/gap-assessment.md).
- `samplestead mcp` acts for a lab member for anyone who can start it on the host.

## How the project looks after its own supply chain

- Dependencies are locked in `package-lock.json` and installed in CI with `npm ci`.
- Dependabot opens update requests for npm packages, GitHub Actions and the container base image every week.
- GitHub Actions are pinned to commit hashes, and workflows run with read-only permissions unless a job needs more.
- An OpenSSF Scorecard run checks the repository's settings and practices every week.
- Every CI run produces a CycloneDX bill of materials, and each release carries one. Make your own with `npm run sbom`.
- Releases are built by a workflow from a tagged commit, not on a maintainer's computer. The package and its bill of materials carry attestations signed through Sigstore with the identity of that workflow run. [docs/releases.md](docs/releases.md) says how to check a download.
- The runtime has seven direct dependencies and no native modules.
