# Instructions for coding agents

This repository holds a gig booking website for one musician (piano only). Milestones 1 to 13 are built; see `PROGRESS.md` for the current state.

## Source of truth

`IMPLEMENTATION_PLAN.md` is the full specification. Read all of it before changing anything. If this file and the plan disagree, the plan wins.

## How to work

1. Work on one milestone at a time, in the order given in section 17 of the plan. Check `PROGRESS.md` to see which milestone is next.
2. Before writing code for a milestone, state what you will create and what you need from the owner.
3. When the milestone is finished, run every test, show the milestone's "done when" check passing, tick it in `PROGRESS.md`, commit, and stop. Do not start the next milestone until the owner approves.
4. Record every decision you make that the plan does not cover in `README.md` under "Decisions".
5. Do not build anything listed under "Out of scope" in the plan, and do not add features the plan does not mention. Suggest them to the owner instead.

## Rules that must never be broken

- Never print, log, commit or copy the contents of `.env.local`. Read variable names from `.env.example`.
- Never commit a Google service account JSON file or any other key.
- Do not delete or overwrite `IMPLEMENTATION_PLAN.md`, `BUILD_GUIDE.md`, `PROGRESS.md`, `AGENTS.md`, `CLAUDE.md` or `supabase/migrations/0001_init.sql`.
- Do not edit `0001_init.sql` or any applied migration. Schema changes go in a new numbered migration file, applied with `npm run db:migrate`.
- Change the database only through the scripts in the plan's "Database automation" section. Never drop tables, truncate, or bulk-delete rows in the database behind `DATABASE_URL`, and never point tests at it.
- In milestone 1, build those scripts first and run `npm run db:setup` yourself. The owner does not run SQL by hand.
- All slot logic lives in one pure function with no I/O (plan section 6.1). Keep it that way.
- The public site may only ever receive free start times, never busy intervals or calendar details.

## Starting the project (milestone 1)

`create-next-app` refuses to run in a folder that already contains files. Scaffold Next.js in a temporary folder and move the result here, merging `.gitignore` and `README.md` instead of replacing them. Confirm `.env.local` is ignored by Git before the first commit.

## Commands

| Task | Command |
| --- | --- |
| Install dependencies | `npm install` (first time for end-to-end tests: `npx playwright install chromium`) |
| Dev server | `npm run dev` (http://localhost:3000/mk) |
| Unit and integration tests | `npm test` (Vitest; uses `TEST_DATABASE_URL` or in-memory PGlite, never `DATABASE_URL`) |
| End-to-end test | `npm run test:e2e` (Playwright; starts the dev server; set `E2E_BASE_URL` to test a deployed site) |
| Lint | `npm run lint` |
| Type check | `npm run typecheck` |
| Build | `npm run build` (runs `npm run db:migrate`, then `next build`) |
| Database setup | `npm run db:setup` (idempotent: migrations, admin user, `gallery` bucket, seed check) |
| Apply migrations | `npm run db:migrate` |
| Migration status | `npm run db:status` (read-only) |

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
