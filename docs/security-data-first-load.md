# Security data: the first load

Kandryn keeps its own copy of public vulnerability data (SD-1a). A job inside
the app (dispatcher step 11) refreshes it every day. Before that can happen,
the data has to be loaded once.

Four of the five advisory ecosystems (NuGet, Maven, PyPI, Go), the exploited
list, the lifecycle dates and the exploit scores **load themselves**: step 11
picks them up within the first two or three cron ticks after deploy, about
fifteen minutes. **npm does not.** Its export is 224 MB, which is too large to
download inside the app, so npm stays empty until someone runs the load below.
Until then the operator report shows `osv:npm` as `unavailable`.

You do this **once**. You can run it again at any time. It skips what is
already loaded and is never harmful.

## What you need

- Admin access to the GitHub repository (to add a secret and run a workflow).
- Access to the Supabase project (to copy the database connection string).

## Steps

1. **Check the tables exist.** In Supabase, open the SQL editor and run:
   `SELECT count(*) FROM security_data_state;`
   Any number, including 0, is fine. If it says the table does not exist,
   apply `docs/db/0059_security_data.sql` and
   `docs/db/0063_security_data_alerts.sql` first, then come back.
2. **Copy the connection string.** In Supabase, open **Project Settings**,
   then **Database**, then **Connection string**. Choose
   **Transaction pooler**, the same one the app uses as `DATABASE_URL` in
   Vercel. Copy it and put the database password in place of
   `[YOUR-PASSWORD]`. Do not paste it anywhere except the next step.
3. **Add it as a GitHub secret.** In GitHub, open the repository, then
   **Settings**, **Secrets and variables**, **Actions**, and choose
   **New repository secret**.
   - Name: `SECURITY_DATA_DATABASE_URL`
   - Secret: the connection string from step 2.
   Choose **Add secret**. GitHub never shows it again, and hides it in every log.
4. **Run the load.** In GitHub, open the **Actions** tab. In the list on the
   left choose **Security data first load**, then **Run workflow**. Leave
   "What to load" on **all** and choose the green **Run workflow** button.
5. **Wait for it to finish.** Open the run that appears. It usually takes
   five to fifteen minutes. A green tick means every source loaded. The log
   lists each source with lines like `osv:npm: done in 35 s` and ends with
   `All requested sources loaded.`
6. **If it is red,** open the log and find the line with `FAILED`. It names the
   source, for example `osv:npm: FAILED`. Run the workflow again (step 4),
   choosing that source in "What to load" instead of **all**. Stored data is
   never removed by a failure. A run that stopped part-way picks up where it
   left off.
7. **Check it in Supabase.** Run this in the SQL editor:

   ```sql
   SELECT source, record_count, last_success_at, last_error_code
   FROM security_data_state ORDER BY source;
   ```

   Every row should have a `last_success_at` and an empty `last_error_code`.
   `osv:npm` should hold over 200,000 records.

After this, nothing else is needed. The daily refresh keeps every source up to
date, including npm.

## Optional: remove the secret afterwards

The workflow only runs when someone starts it, so the secret can stay. If you
would rather not keep a database credential in GitHub, delete
`SECURITY_DATA_DATABASE_URL` after step 7, and add it again whenever you next
need to run the load.

## For developers

The same load runs from a terminal:

```sh
cd artifacts/api-server
DATABASE_URL=... pnpm exec tsx scripts/security-data/seed.ts all   # or npm, NuGet, kev, ...
```

It downloads only from the four public hosts in
`src/services/securityData/sources.ts`, sends nothing from any customer, takes
the same per-source claim as step 11 so the two never load one source at once,
and never prints the connection string. On a local Postgres a full load took
51 seconds and used 199 MB.
