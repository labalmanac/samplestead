# Backup and restore

A lab is one database file, a folder of attached files, and a folder of anchor proofs. A **full backup** puts all three into one archive, with a fingerprint of every file and of the audit trail, and reads the archive back to check it. A **restore** checks the archive again before it touches anything, and checks the audit trail once more on the restored lab.

```bash
samplestead backup --full --data ./my-lab                      # into ./my-lab/backups/
samplestead backup --full --data ./my-lab --out /mnt/nas/lab/  # into another folder, with a dated name
samplestead backup --verify /mnt/nas/lab/samplestead-backup-2026-12-01-031500.tar
samplestead restore /mnt/nas/lab/samplestead-backup-2026-12-01-031500.tar --data ./restored-lab
```

With Docker, the same commands run in the container: see [Docker](docker.md).

## What a full backup holds

One plain tar archive, `samplestead-backup-<date>-<time>.tar`. `tar -tf` lists it and `tar -xf` unpacks it, so it can be read without samplestead.

| In the archive | What it is |
|---|---|
| `lab.db` | A consistent copy of the database, written by SQLite itself (`VACUUM INTO`). It can be taken while the server runs and people work. |
| `attachments/<sha256>` | Every attached file, under the SHA-256 it is stored under. |
| `anchors/…` | The timestamp proofs of the audit trail, if anchoring is used. |
| `manifest.json` | The samplestead and schema version, the time, the number of entries in the audit trail and the hash of its newest entry, and the size and SHA-256 of every file above. |

The archive is not encrypted and it holds everything, including password hashes and a saved model key. It is written readable by its owner only. Treat it like the data folder, and encrypt it yourself before it goes to a place you do not control.

## What "checked" means

`backup --full` checks the archive it has just written. `backup --verify FILE` checks any archive, on any machine, without a lab. `restore` runs the same checks first. The archive is unpacked into a scratch folder and then:

1. Every file is compared with its size and SHA-256 in the manifest. A file that is missing, changed or not named in the manifest fails the check.
2. SQLite's own integrity check runs on the database.
3. **The audit trail is recomputed from its first entry.** Each entry carries the hash of the one before it, so an entry that was changed, removed or inserted breaks the chain at that point.
4. **The newest hash is compared with the manifest.** This catches a trail whose newest entries were cut off: what is left is a whole chain, and it no longer ends where it ended when the backup was taken.
5. Every signature is compared with the record it was made on, every attached file with its fingerprint, and every anchor with the audit trail.

The command prints one line per check and ends with `The backup is good.` or `The backup is NOT good.` Its exit status is 0 or 1, for scripts.

What the check cannot tell you: whether someone replaced the whole archive with a different, self-consistent one. Against that, keep the archives where few people can write, and use [anchoring](../../README.md#anchoring-the-audit-trail): an anchor proof kept elsewhere shows whether a restored audit trail is the one that existed at the time.

## Restoring

```bash
samplestead restore FILE --data DIR
```

- **Stop the server first.** A restore into a data folder that a running server has open is not safe.
- The archive is unpacked next to the target and checked. If any check fails, nothing is restored and the data folder is left exactly as it was.
- If `DIR` already holds a lab, the restore refuses. With `--force` the existing database, attachments and anchors are moved into `DIR/before-restore-<date>-<time>/`, not deleted, and the backup takes their place. Remove that folder yourself once you are sure.
- The restored database is the archived one byte for byte. It is then brought to the schema of the samplestead version you are running, exactly as at an upgrade. A backup made by a newer version than the one you run is refused.
- The audit trail is checked again and must end in the hash the manifest names. Then one entry is added: `restore`, by `command line`, with the name and time of the backup. The trail of a restored lab therefore shows that it was restored, and from what.
- Sessions that were open when the backup was taken are ended. Everyone signs in again.

Afterwards, `samplestead verify --data DIR` runs the usual checks on the restored lab.

With Docker:

```bash
docker compose down
docker compose run --rm samplestead restore /backups/FILE.tar --force
docker compose up -d
```

## Scheduling

Pick one.

**Let the server do it.** Start it with `SAMPLESTEAD_FULL_BACKUP_DIR=/path/to/folder`. Once a day it writes a full backup there, checks it, and keeps the newest `SAMPLESTEAD_FULL_BACKUP_KEEP` (default 7). The backup runs as a separate process, so people are not held up, and its result is in the server log. The Docker compose file switches this on, with `./backups`.

**Or use cron**, which also works while the server is stopped:

```cron
15 3 * * *  samplestead backup --full --data /srv/lab --out /mnt/nas/lab/ --keep 30 || echo "samplestead backup failed" | mail -s "lab backup" you@example.org
```

`--keep N` removes older full backups from the folder written to, never anything else, and only after the new one passed its check.

Either way, the folder should be on another disk, or be copied to one. A backup on the same disk protects against a bad edit or a damaged file, not against a lost computer. And test a restore now and then, into a spare folder: it takes one command.

## The other copies

- The server also writes a copy of the **database alone** into `<data>/backups` once a day and keeps 14 (`lab-<date>.db`). It is quick insurance against a damaged database file. It holds no attached files and is not checked, and copying it over `lab.db` by hand records nothing in the audit trail. Prefer full backups.
- Settings, Export and backup, offers a full backup as a download, the same archive as `backup --full`.
- An [export](export-formats.md) is for reading and moving data. It leaves out accounts and settings, and it cannot be restored.

## What has been tried

Backups and restores are covered by automated tests (`test/backup.test.ts`, and URS-RI-10 and URS-RI-11 in `test/compliance.test.ts`): round trips with large, empty and many files, archives with a changed, missing or added file, a changed audit entry, a truncated audit trail, a changed signed record, a cut-off archive, hostile file names, a backup from a newer and from an older version. They were run by hand on Linux, natively and in Docker. They have not been tried on Windows, on labs larger than a few hundred megabytes, or on network file systems. A single file in an archive can be at most 8 GB.
