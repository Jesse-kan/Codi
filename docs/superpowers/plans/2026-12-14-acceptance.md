# Acceptance walkthrough: shared orders and customer link

Plan reference: Task 11, Step 2. Run on two devices with both owners, plus a third phone for the customer.

| # | Step | Result | Date | Notes |
|---|------|--------|------|-------|
| 1 | Log in | | | |
| 2 | In Cài đặt, enter the shop's Telegram chat and press "Gửi tin thử" | | | |
| 3 | Import old orders from the device that has them | | | |
| 4 | Create an order in CNY | | | |
| 5 | Send the link to a third phone | | | |
| 6 | On the third phone, choose 70% and report the transfer | | | |
| 7 | On device 2, see the card (and the Telegram message, if the new token is in place) | | | |
| 8 | Confirm 600.000đ: must be refused with the shortfall | | | |
| 9 | Confirm the right amount | | | |
| 10 | Move the order to step 4 with the shipping fee | | | |
| 11 | See the settlement QR on the customer's phone | | | |
| 12 | Confirm the settlement and complete the order | | | |
| 13 | Check the `Orders` tab in the test Sheet shows the final state | | | |

## Known open items

- The n8n Sheets branch is not built (the `Orders` tab sync runs through the orders-sync function only).
- Member invite is not built; Cài đặt tells the owner to invite members via Studio.
- The Telegram bot token must be replaced (spec section 9).
- studio-api serves a single workspace (`STUDIO_WORKSPACE_ID`); Studio staging ignores any other stored active shop.
- The old app's QR URL is a latent 404.
- The "Chị" wording decision is pending.
- Migrations were applied through the Management API, so there are no `schema_migrations` rows. Run `supabase migration repair` before any `supabase db push`.
