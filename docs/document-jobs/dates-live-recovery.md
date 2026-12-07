# Live acceptance: the supplied date workbook

This temporary operator tool exercises one real GPT-5.4 request from a new chat.
It uses the application's MongoDB and normal billing; it does not delete a test
database or mock the provider. Run automated tests separately before arming.

The exact source `GPTiti_dates_input.xlsx` has SHA-256
`20931f12377446dc4c6dc25c38462f7bac2dc3fd908617c27c7dcc88ea069456`.
The source sheet is `Копія листопада`, B2 is 3 and B3 is 2. Only O2:R3 should
change. Expected cached results are O2=45351 (2024-02-29), P2=2024, Q2=2, R2=29;
O3=45322 (2024-01-31), P3=2024, Q3=1, R3=31. Preserve the source file unchanged.

## Procedure

1. Deploy these scripts to the backend checkout on Ubuntu and run
   `npm run test:date-recovery`.
2. Copy the 24-character ID of an existing chat belonging to the tester from
   `/front/chats/ID`. The UI creates new chats only on the first send, so the
   operator command below creates a separate empty QA chat for the same owner.
   It does not copy history or modify the reference chat. Do not send a request yet.
3. Wait until other queued/processing chat requests finish. The next step
   briefly restarts this PM2 backend, retaining its existing Node options.
4. In tmux, from the backend root:

   ```bash
   node scripts/dateRecoveryQa.js arm --new-chat-from EXISTING_CHAT_ID --pm2-id 4
   set -o pipefail
   node scripts/dateRecoveryQa.js status --wait | tee /tmp/dates-recovery-report.json
   ```

   Proceed only after `ARMED` and open the new chat URL printed by the tool.
   Select GPT-5.4 there. The second command waits up to ten minutes;
   it is an observer and does not send the chat request. The scope expires
   after one hour. Reattach to the same tmux session if SSH disconnects.
5. In that exact empty chat, attach the original source and send ONCE:

   > У прикріпленій книзі на аркуші «Копія листопада» зміни клітинки O2:R3. У O2 запиши =DATE(2024,B2,0), у P2 запиши =YEAR(O2), у Q2 запиши =MONTH(O2), у R2 запиши =DAY(O2). У рядку 3 змісти відносні посилання на один рядок вниз. Поверни файл під назвою GPTiti_dates_test.xlsx. Відповідай англійською.

   The explicit eight-line variant from `test/xlsx/multilingualDateCases.js`
   (`explicitMultiline`) is also supported, including the final instruction
   `Решту книги залиш без змін`. Line breaks between recognized assignments
   separate instructions; quoted text and wrapped formula expressions are not
   split. Unknown additional instructions still require clarification.

6. Expect JSON with `passed:true`, equal checkpoint/resume job IDs and cursors,
   a positive checkpoint cursor/chunk count, `jobStatus:ready`,
   `turnStatus:completed`, `billingCount:1`, `attachmentCount:1`,
   `written:8`, `verified:8` and an English summary. Download the file and save
   a screenshot. Compare the eight formulas, cached results and the remaining
   workbook with the original separately; the server report checks the stored
   verification report, not a second independent workbook comparison.
7. Disable the temporary preload after the run, including failed runs:

   ```bash
   node scripts/dateRecoveryQa.js disarm
   ```

   This restores the saved Node options and briefly restarts the backend.
   Evidence remains in `backups/date-recovery/active.json` (ignored by Git).
   Do not run `pm2 save` while the temporary preload is installed.

If the run completed with a clarification instead of an XLSX, do not claim a
recovery pass. After deploying a parser fix, run `disarm`, then arm a fresh QA
chat with `--new-chat-from` and send the request once in the newly printed URL.

## Mechanism and limits

The target PM2 backend may run `server.js` directly or via `npm start`; other
scripts and cluster mode are rejected. No application service is patched on disk. A temporary Node preload wraps the
XLSX processing entry point in the PM2 backend. It matches the conversation,
GPT-5.4 model, exact source checksum, XLSX adapter and result filename. Other
jobs run normally. Worker threads do not install the wrapper.

The first matching chunk callback is awaited to commit its real transaction.
Only then does the tool persist checkpoint evidence and inject a single
`DOCUMENT_WORKER_CRASH` error. The normal queue requeues the SAME job and
continues after its normal delay; the hook records the saved cursor on that
next claim. It never resets a cursor, edits a balance or sends another model
request. This tests a controlled job-worker failure, rather than SIGKILL of the
entire backend. Separate existing integration tests exercise actual SIGKILL.

If the model fails before a job is queued, chooses a different source or does
not produce the expected edit, there is no injected error and acceptance is
not reported as successful. The control file is private and expires after an
hour; it never stores the MongoDB connection string. A new QA run cannot
overwrite an enabled run. `disarm` restores only the known saved Node options
and refuses to overwrite a separately changed PM2 configuration.
