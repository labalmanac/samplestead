# samplestead

[![CI](https://github.com/labalmanac/samplestead/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/labalmanac/samplestead/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/labalmanac/samplestead/branch/main/graph/badge.svg)](https://codecov.io/gh/labalmanac/samplestead)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/labalmanac/samplestead/badge)](https://scorecard.dev/viewer/?uri=github.com/labalmanac/samplestead)
[![License: MIT](https://img.shields.io/badge/license-MIT-black)](LICENSE)

A small lab notebook and sample tracker with a data assistant. One process, one file on disk, open source under MIT.

Track samples and where they are stored, keep a dated notebook linked to those samples, import instrument results, and ask questions in plain words. The assistant answers by building a view (a table, a chart, a freezer box map, a lineage tree, a dose-response fit) out of read-only queries on your own data. Every view shows the queries behind it and can be pinned to a dashboard.

![A question answered with a fitted dose-response view](docs/img/ask-dose-response.png)

*The screenshots here come from the end-to-end test, where a scripted stand-in plays the language model. The views, the fit and the data are real output of the app.*

> **What this is not.** samplestead has not been validated for regulated use, and no regulator or accreditation body has assessed it. It has an audit trail, electronic signatures and write-protected records that are designed to support labs working under 21 CFR Part 11, ALCOA+ or ISO/IEC 17025, and [docs/compliance](docs/compliance/README.md) says clause by clause what it does and what it leaves to you. Meeting those rules takes validation, procedures and training at your site. The software cannot do that part.

## Try it in two minutes

You need Node.js 22.13 or newer.

```bash
git clone <this repository> samplestead && cd samplestead
npm install
npm run build
node dist/server/cli.js demo
```

Open http://127.0.0.1:4173 and sign in as `demo` with the password `samplestead-demo`. No API key is needed, for the demo lab or for its Ask page.

The demo lab has data on every screen:

- 69 samples of six types: cell lines with three levels of lineage (a master stock, the vials frozen from it, and a stable pool derived from one of those vials), plasmids, antibodies, mouse tissue with pieces and lysates, compounds, and reagents of which some are expired, some expire soon and some are running low.
- Two freezers, a fridge and a cabinet, with five boxes that have slot grids.
- 11 notebook entries by three people, 3 protocols (one with two versions), templates and a signed review.
- Three result sets: a viability log, a 96-well dose-response plate with known midpoints, and a protein assay plate as it comes off a reader.
- An order list with a requested, an ordered and a received item, a use log with thaws, and a starter dashboard.

### Ask in the demo, without a model

With no model connected, the Ask page of the demo lab runs in demo mode. It offers eight questions and answers them from recordings: where the HEK293 vials are (a box map), the dose-response fit, the lineage of a vial, expiring reagents, viability by passage, recent activity, the order list, and a change that becomes a proposal.

A recording holds only what a model would have said: its tool calls and its closing sentences. On replay those tool calls go through the normal assistant loop, so the queries run again on the demo database, the server validates and fills every view, the curve fit is computed by samplestead, and a proposed change still waits for you to confirm it. A question that has no recording gets a plain "no recorded answer" and nothing is made up.

The eight built-in answers were written by hand in the recording format. They are not the output of a model, and they say nothing about how well a real model answers. To replace them with real ones, connect a model once, record, and replay from then on with no key:

```bash
# ask the questions in the browser while a model is connected; each answer is written to the file
SAMPLESTEAD_LLM_PROVIDER=anthropic SAMPLESTEAD_LLM_API_KEY=sk-ant-... node dist/server/cli.js demo --record my-answers.json

# later, with no model and no key
node dist/server/cli.js demo --answers my-answers.json
```

Recordings refer to records by code and id, so they fit the lab they were recorded on. That is why replay is offered for the demo lab only. As soon as a model is connected, in Settings or through the environment, the demo lab uses it instead.

For your own lab, run `node dist/server/cli.js serve --data ./my-lab`. The first visit creates the admin account. Everything lives in that folder: `lab.db` (SQLite) and `attachments/`. Back it up with `samplestead backup --full`, which writes one archive and checks it.

### With Docker

```bash
docker compose up -d
```

Then open the same address. The lab is kept in a Docker volume, and one full, checked backup a day is written to `./backups`. The same image backs up, verifies and restores:

```bash
docker compose exec samplestead samplestead backup --full --out /backups/
docker compose run --rm samplestead restore /backups/FILE.tar --force
```

See [Docker](docs/admin/docker.md) for HTTPS, settings and upgrades.

### Running it for a lab

| | |
|---|---|
| [Docker](docs/admin/docker.md) | One command, where the data lives, HTTPS in front, upgrades. |
| [Backup and restore](docs/admin/backup-and-restore.md) | Full backups that are checked, and a restore that checks the audit trail before and after. |
| [Single sign-on](docs/admin/single-sign-on.md) | Sign-in through your organisation's OpenID Connect provider. Optional, off by default. |
| [The HTTP API](docs/admin/api.md) | An OpenAPI 3.1 description at `/api/openapi.json` and a reference page at `/api/docs`. |
| [Export formats](docs/admin/export-formats.md) | Everything out in open formats: RO-Crate, CSV with a data package, Markdown, JSON, `.eln`. |

## What is in it

| Area | What you can do |
|---|---|
| **Today** | The landing page: what is expired, expiring or running low, equipment that is due for calibration or maintenance, your open actions, training that runs out soon, your open drafts, entries waiting for a reviewer, open orders and recent activity. |
| **Samples** | Your own sample types with typed fields. Automatic codes (`CL-0001`). Parent and child links for aliquots and derived material. Status, quantity, lot, expiry. Bulk status changes, CSV and Excel export, QR labels. A use log per sample: amounts taken (deducted from the quantity), freeze-thaw cycles and notes. |
| **Scan** | Scan labels with a handheld scanner or the camera, or paste a list of codes. Then move the whole list into a box, set a status, record a thaw, print labels or start an entry with those samples. |
| **Storage** | A tree of rooms, freezers, racks and boxes. Boxes have a grid. One sample per slot, enforced by the database. Move a vial by clicking it and then an empty slot. |
| **Inventory** | Sample types marked as inventory get stock levels, low-stock warnings and expiry flags. Recording a use goes into the item's log. |
| **Orders** | A shared order list. Anyone requests an item, or presses "Order more" on a low reagent. Receiving a delivery books it in as a new lot. |
| **Notebook** | Markdown entries with a date, linked samples, the exact protocol version followed, and attachments. Templates for recurring entries. Paste or drop an image and it sits in the text. Locking an entry is one-way and is an electronic signature: you give your password again, and your name, the time and the meaning are kept with the entry. A second person can then sign it as reviewed. Entries print cleanly, signatures included. An attached file, such as a report or a certificate, can be signed on its own as author, reviewer or approver. |
| **Protocols** | Every edit is a new version. Old entries keep pointing at the version they used. An admin approves a version by signing it, and a lab can require that entries follow approved versions only. |
| **Equipment** | A record per instrument with schedules for calibration, verification and maintenance, and a log that can only grow. Logging the work moves the due date on. A failed calibration takes the instrument out of service, and an entry names the equipment it used. |
| **Training** | Who is trained on which protocol, signed by the admin who recorded it, with an expiry date. Training carries over to new versions until a change asks for retraining. A lab can require current training to write, lock or review an entry that follows a protocol. |
| **Deviations** | What did not go as the procedure says, pointed at the entry, instrument, protocol or sample it concerns, with corrective and preventive actions that have an owner and a due date. An admin closes a deviation by signing, and a closed one cannot be changed. |
| **Change control** | A change request proposes the next text of a protocol with the reason and the impact. An admin other than the person who asked approves it by signing, which writes the new version. A lab can make this the only way to change a protocol. |
| **Instrument files** | On a notebook entry, "Add instrument file" attaches a plate reader export as the instrument wrote it and reads every plate grid in it into a result set that points back at the entry, the file and the instrument. |
| **Results** | Import a table of measurements or the raw grid from a plate reader. Results link to samples by code. Each result set gets a plate map and, where there are doses, a fitted curve. |
| **Import** | A wizard for spreadsheets: it proposes a sample type and a column mapping, checks every row, and imports all rows or none. |
| **Ask** | Questions in plain words, answered with views. Changes are proposed, never made, until you confirm. |
| **Dashboards** | Pin any view. A pinned view stores its queries, not its numbers, and runs again each time without the language model. Any view can be opened as its spec, edited by hand, run and pinned, so dashboards work with no model at all. |
| **History** | An append-only log of every change with before and after values, the reason where one was given, and every sign-in. Each entry carries a hash of the one before it. One check verifies the chain, every signature and every attached file. Admins can download the whole log. |
| **Out** | Full backups in one checked archive, and a restore that checks the audit trail. An automatic daily copy of the database. Exports in open formats: an RO-Crate with every table as CSV, entries as Markdown and the attached files, an `.eln` archive, and JSON. |
| **Sign-in** | Usernames and passwords, or single sign-on through an OpenID Connect provider (optional, off by default). |
| **API** | Everything the web app does, described as OpenAPI 3.1 at `/api/openapi.json` and as a page at `/api/docs`. |
| **MCP** | `samplestead mcp` exposes the same read tools and views to MCP clients, including coding agents such as Claude Code. |

## A few more views

| | |
|---|---|
| ![Where are the vials: a freezer box with the matching slots filled in](docs/img/ask-box.png) | ![Lineage of a vial with the entries that used it](docs/img/ask-lineage.png) |
| ![A proposed change waiting for confirmation](docs/img/ask-proposal.png) | ![A dashboard of pinned views](docs/img/dashboard.png) |
| ![Storage: a box grid](docs/img/storage.png) | ![The import wizard](docs/img/import.png) |
| ![Today: what needs attention](docs/img/today.png) | ![Scan a list of samples and act on all of them](docs/img/scan.png) |
| ![The order list](docs/img/orders.png) | ![Writing a view by hand](docs/img/view-editor.png) |
| ![Equipment with calibration and maintenance due dates](docs/img/equipment.png) | ![Who is trained on which protocol](docs/img/training.png) |

## The assistant

### Connecting a model

Without a model, everything except the Ask page works, and in the demo lab Ask replays recorded answers (see above). There are two ways to ask your own questions:

- **Inside samplestead**, on the Ask page. This needs a model that samplestead can call: a hosted one through an API key, or one running on your own machine. It is set up below.
- **From an assistant you already use**, through the MCP server. samplestead then needs no model and no API key of its own, because the assistant on the other end does the thinking under whatever plan you have for it. See [Using it from an MCP client](#using-it-from-an-mcp-client).

To turn the Ask page on, an admin picks a model in Settings, or you set environment variables:

```bash
# A hosted model, through the Anthropic API
SAMPLESTEAD_LLM_PROVIDER=anthropic SAMPLESTEAD_LLM_API_KEY=sk-ant-... node dist/server/cli.js serve

# A model on your own machine, through Ollama (nothing leaves the computer)
SAMPLESTEAD_LLM_PROVIDER=ollama SAMPLESTEAD_LLM_MODEL=qwen3:14b node dist/server/cli.js serve

# Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp)
SAMPLESTEAD_LLM_PROVIDER=openai_compatible SAMPLESTEAD_LLM_BASE_URL=http://localhost:1234/v1 SAMPLESTEAD_LLM_MODEL=... node dist/server/cli.js serve
```

With the Anthropic provider, your questions and the query results the assistant reads are sent to Anthropic's API. With a local model they go only to the address you configured. The model must support tool calling.

### How an answer is made

1. The model gets your question, the table layout and your lab's sample types. It never gets the database file.
2. It explores with read-only SQL and full-text search.
3. It writes a **view spec**: a small JSON document that names components from a fixed catalog and binds them to columns of its queries. It never writes HTML, chart code or data values.
4. The server validates the spec, runs the queries itself and fills the components. If something is wrong (a missing column, a failed query) the model is told why and tries again. The view is shown only when it is sound.
5. The model adds one to three sentences. Links and markup in that text are stripped. Record references such as `CL-0001` are checked against the database before they become links.

The catalog: `table`, `chart` (bar, line, point, area, boxplot, heatmap, with optional error bars and facets), `stats`, `plate`, `box`, `lineage`, `timeline`, `record`, `history`, `dose_response`, `callout`. Charts are compiled to Vega-Lite by samplestead. Dose-response curves are fitted by samplestead (four-parameter logistic, Levenberg-Marquardt), and a fit is refused when the data cannot support one (too few doses, no plateau, flat response).

### What the assistant cannot do

These hold whatever the model does, because none of them depend on the model behaving:

- **It cannot write.** Queries run on a separate read-only SQLite connection. There is no write tool. To change records the model files a *proposal*, which is checked with a dry run and shown to you as a before-and-after table. It is applied only when you press Confirm, and it is recorded in the history as made through the assistant.
- **It cannot read sign-in data or settings.** Accounts, sessions and the saved API key live in tables the query guard refuses by name. The guard also refuses anything that is not a single `SELECT`.
- **It cannot run away.** Queries stop after 5 seconds and 2,000 rows. An answer stops after 12 rounds of tool calls.
- **It cannot send data out through its reply.** Web links, images and HTML are removed from its text. The page's content security policy allows scripts and connections only from samplestead itself.

Text stored in your records (notes, entries, file names, imported cells) is treated as data. The prompt tells the model so, and the limits above mean that a model which is fooled anyway can at most file a proposal that you will see and can discard.

What it *can* get wrong: it can misread a question, write a query that answers a slightly different one, or pick a poor chart. That is why every view carries its queries under "Show them". Read them for anything that matters.

## Using it from an MCP client

`samplestead mcp` gives an MCP client the same read tools and views as the built-in assistant. The client brings its own model, so this is the way to ask free questions without giving samplestead an API key: a desktop assistant or a coding agent that you already pay for by subscription can do it. samplestead itself calls no model in this mode and sends nothing anywhere. What the client does with the rows it reads is up to that client and its provider.

Build once (`npm install && npm run build`), and point the server at a lab folder. For the demo lab that is the folder the `demo` command made, `samplestead-demo-data`, so run `node dist/server/cli.js demo` once first. Use absolute paths, because the client starts the server from its own working directory.

**Claude Desktop.** Open Settings, Developer, Edit Config, add the block below to `claude_desktop_config.json` and restart the app. On macOS the file is in `~/Library/Application Support/Claude/`, on Windows in `%APPDATA%\Claude\`.

**Claude Code.** Register it from a terminal:

```bash
claude mcp add samplestead -- node /absolute/path/to/samplestead/dist/server/cli.js mcp --data /absolute/path/to/samplestead/samplestead-demo-data
```

**Any other MCP client** that starts servers over stdio takes the same command and arguments, usually in this shape:

```json
{
  "mcpServers": {
    "samplestead": {
      "command": "node",
      "args": ["/absolute/path/to/samplestead/dist/server/cli.js", "mcp", "--data", "/absolute/path/to/my-lab"]
    }
  }
}
```

Then ask in the client, for example "Use samplestead: where are the HEK293 vials, and which are still available?". The web app can run at the same time on the same folder.

Tools: `lab_guide`, `run_sql`, `search_records`, `get_record`, `show_view`, `propose_change`. `show_view` is an MCP App: hosts that support MCP Apps draw the view inline with the same components as the web app, and other hosts get the rows as text. Proposals filed over MCP wait in the web app under Ask, "Waiting for you". The MCP server acts for one lab member (`--user NAME`, default the first admin) and anyone who can start it can read the lab's data, so run it only on a machine you trust.

`skills/samplestead/SKILL.md` is a skill file that teaches a coding agent how to use these tools well.

## What has been tested, and what has not

Tested in this repository (`npm test`, `npm run test:e2e`):

- 214 automated tests of the data rules, the query guard, the curve fit (it recovers the IC50 values planted in the demo plate), import and export, the API and its description, the assistant loop, the proposal flow, the use log, orders, reviews, signatures, anchoring, backup and restore, and single sign-on against a stand-in identity provider.
- Full backups and restores, including archives with a changed file, a changed or shortened audit trail, a changed signed record, a cut-off archive and hostile file names. Each is caught, and nothing is restored from it.
- The Docker image, built and run on Linux amd64: first start, a full backup to a folder on the host, a restore, the daily backup and the health check. CI repeats this for amd64 and arm64.
- The open-format export of the demo lab, checked by hand with the `frictionless` validator (the data package and its keys) and loaded with `ro-crate-py`.
- Every recorded demo answer is replayed against a freshly seeded demo lab: each tool call must succeed, each view must hold rows, and the proposal must wait. Recording a model and replaying the file is tested with a scripted model.
- A worst-case injection test: a scripted model that obeys every malicious instruction tries 18 ways to read protected tables or write, sends links and images in its reply, and files a destructive proposal. Nothing is read, nothing is written, nothing leaves, and the proposal waits for a person.
- An end-to-end run in real Chrome against the real server: 37 steps across every page, with no console errors and no content-policy violations from the app.
- A second run in real Chrome on the demo lab with no model: 8 steps through demo mode on the Ask page (box map, curve fit, lineage, proposal, and a question with no recording).
- The MCP server over stdio: tool listing, each tool, the view resource and the refusals.

Not tested yet, and you should know it:

- **How well a real model answers.** The checks above use scripted stand-ins for the model, so they prove the plumbing and the safety limits, not answer quality. `evals/` holds 36 questions with an answer key and 6 prompt-injection cases to measure exactly that. Run `npm run eval` with a model configured and it prints a score and saves it to `evals/results/`. No scores are published here because none have been measured.
- The MCP server inside a real desktop assistant or coding agent, including the inline view. The protocol side is checked over stdio, and the drawing code is the same as the web app's, but the set-up steps above were written from those clients' documentation and not run against them here.
- Recording a real model. The recorder is tested with a scripted model only, and the built-in demo answers are hand-written.
- Importing the `.eln` export into another notebook such as eLabFTW.
- Single sign-on against a real identity provider. The flow is tested against a stand-in that signs real tokens, not against Keycloak, Entra ID or any other product. Try it on a test lab first.
- The image published to the container registry. The workflow that builds and pushes it on a release has not run yet, so until the first release with it, build the image from the repository (`docker compose up -d --build`).
- Backups of labs larger than a few hundred megabytes, and backups on network file systems.
- Windows. Development and tests ran on Linux.
- The camera scanner with a real camera and real labels. The scan list and its batch actions are tested with typed codes, which is also what a handheld scanner sends. Camera reading uses the browser's `BarcodeDetector`, which Chrome and Edge have and Firefox and Safari do not.
- Printing. The print layout for entries and labels was not checked on paper.
- Many people editing at once. SQLite handles a small lab comfortably, and writes are serialised, but this has not been load tested.
- Local models. The OpenAI-compatible client is exercised by the end-to-end test, but no specific local model has been evaluated. Expect small models to make more query mistakes.

## Security notes for whoever runs it

- By default the server listens on `127.0.0.1` only. To share it on a network use `--host 0.0.0.0` and put it behind HTTPS (a reverse proxy such as Caddy), then add `--https-only` so the session cookie is marked Secure.
- Passwords are stored with scrypt. Sign-in attempts are rate limited per username. Sessions last 30 days and end when a password changes.
- Requests that change anything need a custom header and a matching origin, so another website cannot act for a signed-in user.
- Uploaded files are served with a sandbox policy, and anything a browser could run (HTML, SVG) is always sent as a download.
- The saved API key is kept in the lab database in plain form. Protect the data folder like any file that holds a secret, or pass the key as an environment variable instead.
- Backups written to the same disk as the data protect against a bad edit or a damaged file, not against a lost computer. Write full backups to another disk (`samplestead backup --full --out /another/disk/`), or copy them there on a schedule. A full backup holds everything, password hashes and a saved model key included, and is not encrypted.
- Single sign-on is off until an admin sets it up. With it on, the server asks the identity provider you name for its configuration and keys, and nothing else. Signing a record still asks for the account's own password.
- The audit chain detects edits made to the log from outside samplestead. It does not stop someone with access to the file from replacing the whole database. To be able to show that afterwards, switch on anchoring: see below.

## Command line

```
samplestead serve   [--data DIR] [--port 4173] [--host 127.0.0.1] [--https-only] [--no-backup]
samplestead demo    start on a throwaway demo lab [--answers FILE] [--record FILE]
samplestead mcp     [--data DIR] [--user NAME]
samplestead export  [--format json|eln|crate|folder] [--out FILE]
samplestead backup  write a copy of the database into <data>/backups now
samplestead backup --full [--out FILE or FOLDER/] [--keep N]   everything in one archive, checked after writing
samplestead backup --verify FILE                               check a full backup, no lab needed
samplestead restore FILE [--data DIR] [--force]                bring a full backup back, checking the audit trail
samplestead verify  check the audit log
samplestead anchor  timestamp the audit log with an outside service
samplestead reset-password --user NAME --password NEW
```

## Regulated use, security and citing

samplestead is not validated software, and nothing here claims that it meets a regulation. What it offers a regulated lab is a set of controls with tests, and plain documents about their limits.

| | |
|---|---|
| [Regulated use](docs/compliance/README.md) | The controls in one page, and what you must add yourself. |
| [Gap assessment](docs/compliance/gap-assessment.md) | The code audited against 21 CFR Part 11 and ALCOA+: present, added, missing. |
| [Part 11 mapping](docs/compliance/part11-mapping.md) and [ISO/IEC 17025 mapping](docs/compliance/iso17025-mapping.md) | Clause by clause: what the software is designed to support, the test that checks it, and what stays with the lab. |
| [Validation pack](docs/validation/README.md) | Requirements, a requirements-to-tests traceability matrix, and IQ, OQ and PQ templates to run at your site. |
| [Security policy](SECURITY.md) | How to report a vulnerability, and how the project looks after its dependencies. |
| [Releases](docs/releases.md) | What a release holds, how to check that a download is the file the release workflow built, and how to make one. |
| [Citing](docs/citing.md) | How to cite samplestead, and the state of its DOI and paper. |
| [Changelog](CHANGELOG.md) | What changed in each release, and what to know before an upgrade. |

Check a lab at any time with `node dist/server/cli.js verify --data ./my-lab`. It recomputes the audit chain, compares every signed entry with its signature, re-hashes every attached file, and exits with a non-zero status if anything does not match.

### Anchoring the audit trail

The audit trail is a hash chain, so one hash stands for the whole history up to that point. An admin can have samplestead send that hash once a day to an outside timestamping service and keep the proof (Settings, People, Anchoring the history). Two kinds are supported, and both are off until an address is entered:

- **OpenTimestamps** commits the hash to the Bitcoin block chain through a public calendar server such as `https://a.pool.opentimestamps.org`. It needs no wallet, coins or fees. The proof is a standard `.ots` file.
- **RFC 3161** asks a timestamp authority of your choice for a signed timestamp. The proof is a standard timestamp response.

Only the 32-byte hash leaves the server, never a record. Proofs are stored in the database, written to `anchors/` in the data folder, and listed on the History page. Copy them somewhere the server cannot write to. Later, `samplestead anchor --check audit-123.ots --data ./my-lab` tells you whether the audit trail still holds the entry that was timestamped. An anchor covers the history up to the entry it was taken on, so anything written since the last anchor is not covered yet.


`npm run sbom` writes a CycloneDX bill of materials for the installed dependency tree. To cite samplestead, use [CITATION.cff](CITATION.cff) or the "Cite this repository" button on GitHub.

The same documents are built into a site with `npm run docs:build`, and published at https://labalmanac.github.io/samplestead/ once GitHub Pages is switched on for the repository.

## Development

```bash
npm run dev        # API server with reload, on :4173, data in ./data
npm run dev:web    # web app with hot reload, on :5173, proxying /api
npm run typecheck
npm test
npm run test:coverage   # the same tests with a coverage report and a floor
npm run build && npm run test:e2e
npm run docs:build      # the documentation site, into ./_site
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

Layout: `src/server` (data rules, API and its description, backup, single sign-on, assistant, MCP server), `docker` and `docs/admin` (running it for a lab), `src/shared/viewspec.ts` (the view catalog, shared by server and browser), `web/src` (React app; `web/src/views` is the catalog renderer), `web/mcp-app` (the same renderer packaged as one HTML file for MCP hosts), `evals` and `test`.

The look and the wording follow [docs/brand.md](docs/brand.md): colours, type, the icon set, how freezer boxes, plates and charts are drawn, and the rules a new component or a view built by the assistant has to keep. `web/src/brand` holds the design tokens and icons, and `test/brand.test.ts` checks the rules a machine can check.

Design choices worth knowing: SQLite through Node's built-in `node:sqlite` (no native module to compile); no ORM; sample type fields are a small JSON Schema subset stored per type; the assistant's model layer is two small clients (the Anthropic SDK and a plain OpenAI-compatible one) behind one interface, so a scripted model can stand in for tests.

## License

MIT. See [LICENSE](LICENSE).
