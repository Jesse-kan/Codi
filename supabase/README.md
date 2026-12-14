# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## AI (Claude)

`studio-api` gọi Claude qua secret `STUDIO_ANTHROPIC_KEY` (bắt buộc). Tên model đổi bằng secret `STUDIO_CLAUDE_MODEL` (mặc định `claude-sonnet-5-5`).

## Known limit: studio-api is single-shop

`functions/studio-api` accepts only the one workspace in env `STUDIO_WORKSPACE_ID` (and claims jobs for it). The owner orders page (`don-hang-staging/`) is multi-shop and stores the active shop in `localStorage['codi_active_workspace']`, which Studio staging honours only when it equals the configured `CODI_CLOUD.workspaceId` (otherwise the configured shop is used, so a stale key or second shop cannot break Studio). Generalise studio-api to check membership per request before a second shop is onboarded, otherwise a user on shop B gets 403 from Studio.
