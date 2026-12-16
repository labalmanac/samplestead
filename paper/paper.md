---
title: 'samplestead: a single-file lab notebook and sample tracker with a query-backed data assistant'
tags:
  - electronic lab notebook
  - LIMS
  - sample tracking
  - data integrity
  - audit trail
  - TypeScript
authors:
  - name: First Author
    orcid: 0000-0000-0000-0000
    corresponding: true
    affiliation: 1
affiliations:
  - index: 1
    name: Institution, Country
date: 1 December 2026
bibliography: paper.bib
---

<!--
DRAFT. Not ready to submit. Before submission the authors must:

1. Replace the author, ORCID and affiliation placeholders above, and the date.
2. Write the "AI usage disclosure" section themselves. JOSS requires it to be complete and accurate.
3. Replace the "Research impact statement" with real evidence of research use once there is some.
   JOSS desk-rejects submissions without it, and requires more than six months of public history.
4. Check every entry of paper.bib against the source.
5. Fill in the acknowledgements, including any funding.

docs/citing.md has the full list. This comment is not printed in the PDF.
-->

# Summary

`samplestead` is an electronic lab notebook and sample tracker for a small research group. It records samples with user-defined types, their parent and child relations (a stock, the aliquots frozen from it, material derived from an aliquot), where each one is stored down to the slot of a freezer box, a dated notebook whose entries link to the samples and to the exact protocol version that was followed, instrument results such as plate reader output, reagent stock and orders. It runs as one process and keeps a lab's records in one SQLite file and a folder of attachments, so installing it, backing it up and moving it are file operations.

Two parts go beyond record keeping. First, every change is written to an append-only, hash-chained audit trail, finished entries are signed and write-protected in the database, and one command re-checks the chain, every signature and every attached file. Second, a data assistant answers questions asked in plain language, such as where the vials of a cell line are or what the fitted midpoint of a dose-response plate is. It does so by composing read-only queries into a view (a table, a chart, a box map, a lineage tree, a curve fit) that the server validates and fills, and that shows the queries behind it. The assistant cannot change a record: it can only file a proposal that a person confirms.

# Statement of need

Small academic groups often track samples in spreadsheets and keep paper or free-form notebooks, and the link between an experiment and the physical material it used is the first thing to be lost [@kanza2017; @higgins2022]. Funders and journals increasingly expect data to be findable and reusable [@wilkinson2016], and groups that work under quality rules such as ISO/IEC 17025 or 21 CFR Part 11 need to show who changed a record, when and why [@iso17025; @cfr11].

Established open-source systems address this for organisations that can operate a server stack. A group of five without an IT department faces a different trade: a database server, a web server and their upgrades on one side, a spreadsheet on the other. `samplestead` targets that group. Its intended users are bench scientists and lab managers in small labs, core facilities and teaching labs who need sample lineage, storage positions and a notebook in one place, with an audit trail they can verify themselves, and who can run one command on a workstation or a small server.

The same users increasingly want to ask questions of their records through a language model. Doing that safely on a system of record is a research software problem in its own right: text in records can carry instructions aimed at the model [@greshake2023], and a model can state numbers that no query produced. `samplestead` is built so that these failures are bounded by the architecture and not by the model's behaviour, and so that every answer can be checked against its queries.

# State of the field

eLabFTW [@carpi2017] is a widely used open-source notebook with inventory, timestamping and a large community; it needs a PHP and MySQL deployment. openBIS [@bauch2011] is a flexible framework for sample and data management at institute scale. Chemotion [@tremouilhac2017] serves chemistry with structure-aware records and repository integration. Baobab LIMS [@bendou2017] and SENAITE [@senaite] cover biobank and accredited testing workflows on the Plone stack. These are more complete than `samplestead` in multi-site use, permissions, integrations and community, and a group that can run them should consider them first.

`samplestead` was built as a separate project, not as a contribution to one of these, for two reasons that follow from its design goals. The first is the deployment model: one process with an embedded database and no native modules is a property of the whole architecture and cannot be added to a client-server system as a feature. The second is that the assistant's safety limits depend on the storage layer (a separate read-only connection, a query guard that knows the schema, proposals applied in the same transaction as their audit rows) and on a fixed catalogue of view components shared by server and browser. Retrofitting these to an existing data model would have meant changing that model. `samplestead` does interoperate where a standard exists: it exports a lab as an `.eln` archive [@elnformat], which is an RO-Crate [@soilandreyes2022], and exposes its read tools over the Model Context Protocol [@mcp].

# Software design

**One file, no services.** Records live in SQLite [@gaffney2022] through the SQLite module built into Node.js, so the runtime has no compiled dependency. The cost is that `samplestead` is a single-node system: writes are serialised and it is not designed for many concurrent writers or for more than one site. For the target group that trade is deliberate, since a lab's whole state can be copied, verified and archived as files.

**Integrity is enforced in the database.** Audit rows cannot be updated or deleted (triggers), and each carries a SHA-256 of the previous row, so an edit made behind the application breaks the chain. Locked entries, protocol versions, signatures, attachments and result values are write-protected in the same way. A hash chain cannot detect someone who replaces the whole file and rebuilds the chain, so an administrator can have the newest hash timestamped by an outside service, through OpenTimestamps [@opentimestamps] or an RFC 3161 authority [@rfc3161]; only the hash leaves the server. The audit trail is therefore tamper-evident, not tamper-proof, and the documentation says so.

**The assistant writes specifications, not output.** The model receives the schema and the question. It explores with read-only SQL and then writes a small JSON view specification that names components from a fixed catalogue and binds them to columns of its queries. The server validates the specification, runs the queries itself and fills the components; charts are compiled to Vega-Lite [@satyanarayan2017]. The model never writes markup or data values, so a number in a view always comes from a query that the user can read. Dose-response curves are fitted by `samplestead` (four-parameter logistic, Levenberg–Marquardt), and a fit is refused when the data cannot support one [@sebaugh2011].

**Limits that do not depend on the model.** Queries run on a read-only connection behind a guard that accepts a single `SELECT` and refuses the tables holding accounts, sessions and settings; they stop after five seconds or 2,000 rows. There is no write tool. Links, images and HTML are stripped from the model's text, and the page's content security policy allows connections only to `samplestead` itself. A model that follows an injected instruction can at most file a proposal, which a person sees as a before-and-after table.

**Claims are tested, and limits are stated.** Each requirement in the validation pack is tied to a named automated test, and a test fails when the requirements list, the traceability matrix and the test names disagree, or when a document claims that the software meets a regulation. `samplestead` has not been validated for regulated use and no regulator or accreditation body has assessed it; its controls are designed to support labs that carry out their own validation.

# Research impact statement

`samplestead` is new, and at the time of writing the authors know of no publication, preprint or research group that has used it. This section therefore reports readiness and not impact, and must be replaced with evidence of use before the paper is submitted.

What exists today is reproducible material that lets others evaluate it: a demo lab seeded with samples, lineage, storage, notebook entries and three result sets, including a dose-response plate with planted midpoints that the curve fit is tested to recover; a test suite that runs the application in a real browser and replays every recorded demo answer; an adversarial test in which a scripted model obeys every malicious instruction and still reads no protected table and writes nothing; and a set of evaluation questions with an answer key for measuring answer quality with a real model. No answer-quality scores are reported, because none have been measured. The repository lists further things that have not been tested, among them concurrent use by many people, Windows, and import of the `.eln` export into another notebook.

# AI usage disclosure

*To be written by the authors before submission.* JOSS requires this section to state whether generative AI tools were used in creating the software, its documentation or this paper; which tools and versions, and for what; and to confirm that the authors reviewed and validated the output and made the core design decisions.

Separately from how it was developed, the software itself can call a language model at run time, as described under Software design. That use is optional and off until a lab configures a model.

# Acknowledgements

*To be completed by the authors: contributors who are not authors, and any financial support.*

# References
