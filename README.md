# samplestead

A small lab notebook and sample tracker with a data assistant. One process, one file on disk, open source under MIT.

Track samples and where they are stored, keep a dated notebook linked to those samples, import instrument results, and ask questions in plain words. The assistant answers by building a view (a table, a chart, a freezer box map, a lineage tree, a dose-response fit) out of read-only queries on your own data. Every view shows the queries behind it and can be pinned to a dashboard.

![A question answered with a fitted dose-response view](docs/img/ask-dose-response.png)

*The screenshots here come from the end-to-end test, where a scripted stand-in plays the language model. The views, the fit and the data are real output of the app.*

> **What this is not.** samplestead is not validated software. It makes no claim of compliance with GxP, 21 CFR Part 11, ISO 17025 or any other regulation, and it has no electronic signatures. It is built for research labs that today keep samples in spreadsheets. Do not use it where a regulator expects a validated system.

## Try it in two minutes

You need Node.js 22.13 or newer.

```bash
git clone <this repository> samplestead && cd samplestead
npm install
npm run build
node dist/server/cli.js demo
```

Open http://127.0.0.1:4173 and sign in as `demo` with the password `samplestead-demo`. The demo lab has cell lines with lineage, plasmids, antibodies, reagents (some expired, some running low), protocols, notebook entries and a 96-well dose-response plate.

For your own lab, run `node dist/server/cli.js serve --data ./my-lab`. The first visit creates the admin account. Everything lives in that folder: `lab.db` (SQLite) and `attachments/`. Back it up by copying it, or use Settings, Export and backup.

With Docker: `docker compose up --build`, then open the same address. Data is kept in `./samplestead-data`.

## What is in it

| Area | What you can do |
|---|---|
| **Today** | The landing page: what is expired, expiring or running low, your open drafts, entries waiting for a reviewer, open orders and recent activity. |
| **Samples** | Your own sample types with typed fields. Automatic codes (`CL-0001`). Parent and child links for aliquots and derived material. Status, quantity, lot, expiry. Bulk status changes, CSV and Excel export, QR labels. A use log per sample: amounts taken (deducted from the quantity), freeze-thaw cycles and notes. |
| **Scan** | Scan labels with a handheld scanner or the camera, or paste a list of codes. Then move the whole list into a box, set a status, record a thaw, print labels or start an entry with those samples. |
| **Storage** | A tree of rooms, freezers, racks and boxes. Boxes have a grid. One sample per slot, enforced by the database. Move a vial by clicking it and then an empty slot. |
| **Inventory** | Sample types marked as inventory get stock levels, low-stock warnings and expiry flags. Recording a use goes into the item's log. |
| **Orders** | A shared order list. Anyone requests an item, or presses "Order more" on a low reagent. Receiving a delivery books it in as a new lot. |
| **Notebook** | Markdown entries with a date, linked samples, the exact protocol version followed, and attachments. Templates for recurring entries. Paste or drop an image and it sits in the text. Locking an entry is one-way, and a second person can then sign it as reviewed. Entries print cleanly. |
| **Protocols** | Every edit is a new version. Old entries keep pointing at the version they used. |
| **Results** | Import a table of measurements or the raw grid from a plate reader. Results link to samples by code. Each result set gets a plate map and, where there are doses, a fitted curve. |
| **Import** | A wizard for spreadsheets: it proposes a sample type and a column mapping, checks every row, and imports all rows or none. |
| **Ask** | Questions in plain words, answered with views. Changes are proposed, never made, until you confirm. |
| **Dashboards** | Pin any view. A pinned view stores its queries, not its numbers, and runs again each time without the language model. Any view can be opened as its spec, edited by hand, run and pinned, so dashboards work with no model at all. |
| **History** | An append-only log of every change with before and after values. Each entry carries a hash of the one before it, and the chain can be verified. |
| **Out** | An automatic daily copy of the database (the newest 14 are kept in `<data>/backups`), a full SQLite backup on demand, a JSON export, and an `.eln` archive (RO-Crate). |
| **MCP** | `samplestead mcp` exposes the same read tools and views to MCP clients, including coding agents such as Claude Code. |

## A few more views

| | |
|---|---|
| ![Where are the vials: a freezer box with the matching slots filled in](docs/img/ask-box.png) | ![Lineage of a vial with the entries that used it](docs/img/ask-lineage.png) |
| ![A proposed change waiting for confirmation](docs/img/ask-proposal.png) | ![A dashboard of pinned views](docs/img/dashboard.png) |
| ![Storage: a box grid](docs/img/storage.png) | ![The import wizard](docs/img/import.png) |
| ![Today: what needs attention](docs/img/today.png) | ![Scan a list of samples and act on all of them](docs/img/scan.png) |
| ![The order list](docs/img/orders.png) | ![Writing a view by hand](docs/img/view-editor.png) |

## The assistant

### Connecting a model

Without a model, everything except the Ask page works. To turn Ask on, an admin picks one in Settings, or you set environment variables:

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

Tools: `lab_guide`, `run_sql`, `search_records`, `get_record`, `show_view`, `propose_change`. `show_view` is an MCP App: hosts that support MCP Apps draw the view inline with the same components as the web app, and other hosts get the rows as text. Proposals filed over MCP wait in the web app under Ask, "Waiting for you". The MCP server acts for one lab member (`--user NAME`, default the first admin) and anyone who can start it can read the lab's data, so run it only on a machine you trust.

`skills/samplestead/SKILL.md` is a skill file that teaches a coding agent how to use these tools well.

## What has been tested, and what has not

Tested in this repository (`npm test`, `npm run test:e2e`):

- 82 automated tests of the data rules, the query guard, the curve fit (it recovers the IC50 values planted in the demo plate), import and export, the API, the assistant loop, the proposal flow, the use log, orders, reviews and backups.
- A worst-case injection test: a scripted model that obeys every malicious instruction tries 18 ways to read protected tables or write, sends links and images in its reply, and files a destructive proposal. Nothing is read, nothing is written, nothing leaves, and the proposal waits for a person.
- An end-to-end run in real Chrome against the real server: 37 steps across every page, with no console errors and no content-policy violations from the app.
- The MCP server over stdio: tool listing, each tool, the view resource and the refusals.

Not tested yet, and you should know it:

- **How well a real model answers.** The checks above use scripted stand-ins for the model, so they prove the plumbing and the safety limits, not answer quality. `evals/` holds 36 questions with an answer key and 6 prompt-injection cases to measure exactly that. Run `npm run eval` with a model configured and it prints a score and saves it to `evals/results/`. No scores are published here because none have been measured.
- The MCP view inside a real MCP host. The protocol side is checked. The drawing code is the same as the web app's.
- Importing the `.eln` export into another notebook such as eLabFTW.
- The Docker image. The Dockerfile is written but was never built, because the build machine had no Docker daemon.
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
- Daily backups are written to the same disk as the data. They protect against a bad edit or a damaged file, not against a lost computer. Copy `<data>/backups` and `<data>/attachments` somewhere else on a schedule.
- The audit chain detects edits made to the log from outside samplestead. It does not stop someone with access to the file from replacing the whole database.

## Command line

```
samplestead serve   [--data DIR] [--port 4173] [--host 127.0.0.1] [--https-only] [--no-backup]
samplestead demo    start on a throwaway demo lab
samplestead mcp     [--data DIR] [--user NAME]
samplestead export  [--format json|eln] [--out FILE]
samplestead backup  write a copy of the database into <data>/backups now
samplestead verify  check the audit log
samplestead reset-password --user NAME --password NEW
```

## Development

```bash
npm run dev        # API server with reload, on :4173, data in ./data
npm run dev:web    # web app with hot reload, on :5173, proxying /api
npm run typecheck
npm test
npm run build && npm run test:e2e
```

Layout: `src/server` (data rules, API, assistant, MCP server), `src/shared/viewspec.ts` (the view catalog, shared by server and browser), `web/src` (React app; `web/src/views` is the catalog renderer), `web/mcp-app` (the same renderer packaged as one HTML file for MCP hosts), `evals` and `test`.

The look and the wording follow [docs/brand.md](docs/brand.md): colours, type, the icon set, how freezer boxes, plates and charts are drawn, and the rules a new component or a view built by the assistant has to keep. `web/src/brand` holds the design tokens and icons, and `test/brand.test.ts` checks the rules a machine can check.

Design choices worth knowing: SQLite through Node's built-in `node:sqlite` (no native module to compile); no ORM; sample type fields are a small JSON Schema subset stored per type; the assistant's model layer is two small clients (the Anthropic SDK and a plain OpenAI-compatible one) behind one interface, so a scripted model can stand in for tests.

## License

MIT. See [LICENSE](LICENSE).
