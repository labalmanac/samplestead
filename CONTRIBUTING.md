# Contributing

Thank you for looking. Issues and pull requests are welcome.

## Reporting a problem

- A bug or an idea: open an issue. Say what you did, what you expected and what happened, with the version (`samplestead --version`).
- A security problem: do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Making a change

You need Node.js 22.13 or newer.

```bash
npm ci
npm run typecheck
npm test
npm run build && npm run test:e2e   # needs Chrome; set CHROME_PATH if it is not found
```

The anchoring tests sign timestamps with the `openssl` command, so it has to be on your path.

What a pull request needs:

1. **Tests.** New behaviour comes with a test. A bug fix comes with a test that fails without the fix. Coverage must stay above the floor in `vitest.config.ts`.
2. **The audit trail.** Every change to a record calls `audit()` inside the same transaction. If you add a kind of record or a way to change one, add the audit call and a test for it.
3. **The compliance documents, when you touch a control.** If you change the audit trail, signatures, write protection or sign-in, update `docs/validation/requirements.md` and `docs/validation/traceability-matrix.md`, and name the test after the requirement id. `test/traceability.test.ts` fails when they disagree. Keep the wording honest: say what the code does, and never write that samplestead meets a regulation.
4. **The brand rules.** The look and the wording follow [docs/brand.md](docs/brand.md), and `test/brand.test.ts` checks what a machine can check.
5. **A schema change is a new migration.** Add it to the end of `MIGRATIONS` in `src/server/db.ts`. Never edit a migration that has been released.
6. **A line in `src/server/openapi.ts`** for a new API route, so it is described at `/api/docs`. A route without one still appears there, marked as not described.
7. **A line in `CHANGELOG.md`** when someone running samplestead would notice the change. Put it under "Unreleased" at the top.
8. **Documentation next to the code.** The documentation site is built from `README.md` and the Markdown under `docs/`, so a new `.md` file there becomes a page. `npm run docs:build` writes the site to `_site/` and fails on a broken link or anchor, and `npm test` runs the same check.

Keep pull requests small enough to review, and say in the description what you tested.

## Releases

Maintainers make a release by pushing a version tag. The steps, and the files that must agree on the version, are in [docs/releases.md](docs/releases.md).

## Code of conduct

Be kind and assume good faith. Harassment and personal attacks are not accepted in issues, pull requests or any other project space.

## License

By contributing you agree that your contribution is licensed under the [MIT license](LICENSE).
