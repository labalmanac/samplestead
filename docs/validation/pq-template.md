# Performance qualification (PQ) template

Shows that samplestead does your work, in your environment, with your data and your people, following your procedures. The scenarios below are examples. Replace them with the processes you will really run: a PQ copied from a template proves little.

This is a template. Running it does not by itself make an installation validated.

| | |
|---|---|
| Protocol id and version | |
| samplestead version and commit | |
| Environment | |
| Period of execution | |
| Executed by | |
| Reviewed by, date | |

## Prerequisites

- The IQ and OQ are complete and approved.
- Your procedures for the system are approved: account management, signing, audit trail review, backup and restore, change control.
- The people taking part are trained on those procedures, and the training is recorded.
- Your own sample types, storage layout and protocols are set up.

## Scenarios

For each scenario record who did it, when, the record ids, the actual result and the evidence.

| Id | Scenario | Acceptance criteria | Actual result | Pass or fail | Initials, date |
|---|---|---|---|---|---|
| PQ-1 | **Sample receipt to storage.** Register a batch of real samples the way your lab will (by hand or by import from your own spreadsheet), print labels, and place them in storage. | Every sample has a unique code, the right type and fields, and a storage position. The import reports and refuses bad rows. A second person finds each sample by scanning its label. | | | |
| PQ-2 | **An experiment, start to finish.** Write a notebook entry for a real piece of work: link the samples, the protocol version followed, and the raw files. Lock and sign it. A second person reviews and signs. | The entry is complete by your own procedure. Both signatures show name, time and meaning. The printed entry matches the screen. | | | |
| PQ-3 | **Results from your instrument.** Import an output file from each instrument type you will use. Compare the imported values with the source file. | Every value matches the source. The raw file is kept with the result set. Samples are linked by code. | | | |
| PQ-4 | **A calculation you rely on.** For each derived value you will use from samplestead (for example a fitted midpoint), compare it with an independent calculation on the same data. | Agreement within the tolerance set in your requirements. | | | |
| PQ-5 | **A correction.** Correct a mistake in a draft entry and in a sample record, giving the reason your procedure asks for. Correct a mistake found after locking, following your procedure for that. | The audit trail shows the old and new values, the person and the time. The locked entry is unchanged and the correction is traceable to it. | | | |
| PQ-6 | **Audit trail review.** Carry out your periodic review for the PQ period: export the trail, verify it, and look for the events your procedure names (failed sign-ins, refused signatures, deletions, account changes). | The reviewer can find every event listed, and the review is recorded as your procedure says. | | | |
| PQ-7 | **People come and go.** Issue an account to a new person by your procedure, change a role, and withdraw an account. | The account list matches your records. The withdrawn account cannot sign in. Earlier records still show the person's name. | | | |
| PQ-8 | **Backup and restore.** Restore last night's backup of the database and the attachments to a separate host or folder, run `samplestead verify`, and compare a sample of records with production. | The restore verifies and the records match. The time needed is within your recovery target. | | | |
| PQ-9 | **Inspection copy.** Produce, for one study or batch, the records an inspector would ask for: the entries with signatures, the linked samples, the results with raw files, and the audit trail for those records. | Complete, legible, and produced within the time your procedure allows. | | | |
| PQ-10 | **Routine load.** Use the system for normal work for the PQ period with the expected number of people and records. | No data loss, no unexplained errors in the server log, response times acceptable to the users. | | | |
| PQ-11 | **The assistant, if used.** For a set of questions typical of your work, compare each answer with the records, and check the queries shown under each view. | Every value shown comes from the database and the queries match the question. Proposed changes are applied only after a person confirms them. Your procedure says how answers are checked before they are relied on. | | | |

## Deviations

| No. | Scenario | What happened | Assessment | Resolution | Closed by, date |
|---|---|---|---|---|---|
| | | | | | |

## Conclusion

| | |
|---|---|
| All scenarios passed or all deviations closed | Yes / No |
| System released for use | Yes / No |
| Conditions or limits on use | |
| Approved by quality unit (name, role), date | |
