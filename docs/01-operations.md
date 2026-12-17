# Operations runbook

Commands BAM runs from the repository root. Nothing here prints a secret; values come from the
dashboards named, and this file never holds one.

## Production migrations

**Automatic (the usual way).** `.github/workflows/migrate-production.yml` runs `pnpm db:migrate:prod`
(`scripts/migrate.ts`, Drizzle's migrator over `@neondatabase/serverless`) on every push to `main` that
changes `src/db/migrations/**`, `scripts/migrate.ts` or `drizzle.config.ts`, and on demand: GitHub →
Actions → **Migrate production database** → **Run workflow** (branch `main`). It reads one repository
secret, `NEON_DIRECT_URL`, and passes it to the script as `DATABASE_URL`. Two runs never overlap
(`concurrency: migrate-production`), a missing secret fails the job with an `::error::` line naming it,
and the job summary shows the trigger, the migrate step's result, the number of rows in
`drizzle.__drizzle_migrations` before and after, the migration files in the repo and the rows in that
table. A second run applies nothing: the migrator skips every migration already recorded there.

Vercel deploys the same push in parallel, so keep migrations additive (new tables, new nullable
columns): the old code keeps working while the job runs, and pages that need a brand-new table answer
500 only until it finishes (about a minute).

**Set the secret once** (no value is pasted or printed). The Neon project is the one in the repository
variable `NEON_PROJECT_ID`: `late-thunder-54066173`. Use the branch production reads (task 01 created
separate dev and prod branches; `neon branches list --project-id late-thunder-54066173` lists them, and
the production branch's compute host, `ep-...`, is the host in Vercel's production `DATABASE_URL`). If
that branch is not called `main`, put its name in place of `main` below.

```bash
neon connection-string main --project-id late-thunder-54066173 \
  | gh secret set NEON_DIRECT_URL --repo dapperAuteur/shop-witus
```

`neon connection-string` prints the direct (unpooled) string unless `--pooled` is passed; its host has
no `-pooler` in it. Add `--database-name <name> --role-name <role>` if the project has more than one. If
the CLI says its stored session was rejected, sign in again with the command it prints.

**Manual fallback** (from the repo, Neon CLI signed in; nothing written to a file):

```bash
cd /Users/bam/Code_NOiCloud/ai-builds/claude/shop-witus
git checkout main && git pull --ff-only
export DATABASE_URL="$(neon connection-string main --project-id late-thunder-54066173)"
pnpm db:migrate:prod
unset DATABASE_URL
```

`pnpm db:migrate:prod` loads no `.env` file, so the exported `DATABASE_URL` decides which database is
migrated (`pnpm db:migrate`, without `:prod`, reads `.env.local` and is for the dev branch). Expected
output: `Applying migrations from ./src/db/migrations …`, then `Migrations applied.`, exit 0. With no
`DATABASE_URL` set it prints `DATABASE_URL is not set.` and exits 1 before connecting.

**Check by query** (read-only), the migrations Neon has recorded:

```bash
psql "$(neon connection-string main --project-id late-thunder-54066173)" -X -A -t \
  -c "select id, created_at from drizzle.__drizzle_migrations order by id"
```

The `created_at` of the last row equals the last entry's `when` in
`src/db/migrations/meta/_journal.json`.
