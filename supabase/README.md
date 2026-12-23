# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## AI (Claude)

`studio-api` gọi Claude qua secret `STUDIO_ANTHROPIC_KEY` (bắt buộc). Tên model đổi bằng secret `STUDIO_CLAUDE_MODEL` (mặc định `claude-sonnet-5-5`).

## studio-api and several shops

`functions/studio-api` serves any shop the signed-in user belongs to: `writer()` looks the user up in `studio_members` for the shop in the request and answers 403 when there is no row (decision in `functions/_shared/studio_scope.mjs`, covered by `tests/studio-scope.test.mjs`). Two things stay tied to the single shop in env `STUDIO_WORKSPACE_ID`:

- `javis_ingest` (the shared Javis key) only writes drafts into that shop. The key is shared, so it is not opened to every shop. If the env is empty it refuses.
- The Google Sheets and Telegram bridge (`tick`/`drain`) only claims posts of that shop. A post saved in another shop is kept but never synced, and `approve_post` says so (`synced: false`); `read` returns `sync_enabled` for the page. The Sheets side is an Apps Script web app (`google-apps-script/`), not n8n; Telegram reminders do not wait for it. Separate Sheets or Telegram per shop would need per-shop settings and Vault secrets, which is not built.

The owner orders page (`don-hang-staging/`) is multi-shop and stores the active shop in `localStorage['codi_active_workspace']`. Studio staging still honours it only when it equals the configured `CODI_CLOUD.workspaceId`; the shop picker for Studio is the next step (GĐ3).
