# Export formats

Nothing is locked in. An admin can take everything out at any time, in formats that other programs read, from Settings, Export and backup, or from the command line:

```bash
samplestead export --format crate  --data ./my-lab   # one zip: RO-Crate with CSV tables, Markdown and the attached files
samplestead export --format folder --data ./my-lab --out ./lab-export   # the same, as a folder
samplestead export --format eln    --data ./my-lab   # .eln archive, the exchange format of the ELN Consortium
samplestead export --format json   --data ./my-lab   # every record as one JSON document
```

| Format | Use it to |
|---|---|
| **Open formats (RO-Crate)** | Read, archive or publish the data without samplestead. Deposit it in a repository. Load the tables into R, Python or a spreadsheet. |
| **`.eln`** | Move notebook entries and samples to another electronic lab notebook that reads the ELN Consortium format. |
| **JSON** | Process everything with a script. |
| **Samples as CSV or Excel**, **result sets as CSV**, **the audit trail as CSV** | Hand one table to someone. Available to every member from the pages themselves (the audit trail to admins). |
| **Full backup** | Bring the lab back as it was. Not an export: see [backup and restore](backup-and-restore.md). |

An export leaves out passwords, sessions, single sign-on identities, settings (including a saved model key) and conversations with the assistant.

## The open-format export

```
ro-crate-metadata.json     an RO-Crate 1.1 description of every file below
ro-crate-preview.html      the same as a page: open it in a browser
datapackage.json           a Frictionless Data Package: columns, types and keys of every table
README.md
tables/sample.csv          every table of the lab, one CSV each
tables/entry.csv
tables/audit.csv           the audit trail, with its hash chain
tables/…
samples-overview.csv       samples with their type's fields as columns, for a spreadsheet
entries/12.md              notebook entries as Markdown
protocols/3-v2.md          every protocol version as Markdown
attachments/7-gel.png      attached files, as uploaded, named by attachment id
anchors/audit-188-1.ots    timestamp proofs of the audit trail
samplestead-export.json    everything again as one JSON document
```

- **[RO-Crate](https://www.researchobject.org/ro-crate/) 1.1.** `ro-crate-metadata.json` is JSON-LD with schema.org terms. It names every file with its media type, size and SHA-256, and the people of the lab as authors. Research data repositories and tools such as `rocrate` (Python) and `ro-crate-js` read it.
- **CSV** as in RFC 4180: UTF-8, comma separated, one header row, quotes doubled. Each table is written as it is stored, so nothing is lost: ids link the tables, and a column that holds structured data (a sample's own fields, a view's definition) is JSON text in its cell. Binary columns are base64.
- **[Frictionless Data Package](https://specs.frictionlessdata.io/).** `datapackage.json` gives each CSV's columns with their types, the primary key and the foreign keys, so the tables can be validated and loaded with their relations (`frictionless validate datapackage.json`).
- **Markdown** for entries and protocol versions, as written, with a short header (date, status, linked samples).
- The list of tables is read from the database when the export is made, so tables added by later versions are included without anyone remembering to.

Taking a full export through the web app is written to the audit trail.

## What has been tried

The structure of the export is covered by automated tests (`test/crate.test.ts`): every file is named in the RO-Crate description with the right size and fingerprint, every table has as many rows as the lab, the data package matches the CSV headers, and no sign-in data or secret leaves. The export of the demo lab was also checked by hand with outside tools: `frictionless validate datapackage.json` reports every table valid, keys included, and `ro-crate-py` loads the crate and finds every file. Those two checks are not part of the automated tests. Importing the `.eln` file into other notebooks has not been tried. A full export is built in memory, which is fine for labs up to some hundreds of megabytes of attached files. For larger labs use `--format folder`, which copies attached files one at a time.
