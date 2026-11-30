# Validation pack

Templates and reference material for a lab that wants to validate its own installation of samplestead.

**This pack is not a validation.** samplestead has not been validated by its authors for any regulated use. Validation is done by the organisation that uses a system, in the environment where it runs, against that organisation's requirements. The pack gives you a head start: a list of requirements the software is designed to support, the automated tests that check each one, and protocol templates to fill in, run and sign at your site.

Change everything that does not fit. Your requirements, your risk assessment and your quality system decide what a sufficient validation is.

## What is in the pack

| File | Use |
|---|---|
| [requirements.md](requirements.md) | The requirements the compliance controls are designed to meet, each with an id. A starting point for your own user requirements specification. |
| [traceability-matrix.md](traceability-matrix.md) | Each requirement, the regulation clauses it relates to, the automated test that checks it, and the OQ step that repeats the check by hand. |
| [iq-template.md](iq-template.md) | Installation qualification: is the right version installed correctly on a suitable host? |
| [oq-template.md](oq-template.md) | Operational qualification: do the controls work as specified on your installation? |
| [pq-template.md](pq-template.md) | Performance qualification: does the system do your work, with your data and your people? |

## A way to use it

1. **Plan.** Write down what you will use samplestead for, which records in it are subject to which rules, and who is responsible. Decide the scope: for example, notebook entries and samples in scope, the assistant out of scope and switched off.
2. **Assess risk.** Read the [gap assessment](../compliance/gap-assessment.md). For every "Missing" row decide: not needed, covered by a procedure, or a blocker.
3. **Write your requirements.** Start from [requirements.md](requirements.md). Remove what you do not need and add what is specific to your work.
4. **Fix the version.** Validate a tagged release. Record the version and the commit. Keep the SBOM of that release (see below) with your records.
5. **Run the IQ**, then **the OQ**, then **the PQ**. Record actual results, attach evidence, record deviations and how they were closed.
6. **Report.** Summarise what was run, the deviations and the decision to release the system for use. The decision is signed by your quality unit.
7. **Keep it valid.** Put upgrades, host changes and setting changes under change control. Rerun the automated tests and the affected OQ steps for every upgrade. Run `samplestead verify` on a schedule and after every restore.

## Evidence the project provides

- **Automated tests.** `npm test` runs the unit and API tests, including `test/compliance.test.ts`, where every test is named after the requirement it checks. `npm run test:e2e` drives the real web app in a browser. Both run on every change in continuous integration, and you can run them on your own host as part of the OQ.
- **A matrix that cannot drift.** `test/traceability.test.ts` fails when a requirement has no test, when a test names a requirement that does not exist, or when the matrix and the requirements list disagree.
- **A bill of materials.** Each release has a CycloneDX SBOM listing every dependency and its version. To make one for the commit you validate: `npm run sbom`.
- **Open history.** Every change to the code and to these documents is in the git history with its date and author.

## What the automated tests do not show

- That the software works on your host, with your browser, behind your proxy. The IQ and OQ are for that.
- That it fits your process. The PQ is for that.
- That your people use it as intended. Procedures and training are for that.
- Anything about the assistant's answers when a language model is connected. A model's output varies. The tests show that the model cannot change or read what it must not, and that every value in a view comes from the database. They do not show that an answer is the right one for the question. Treat an answer as a query to be checked, and look at the queries shown under each view.
