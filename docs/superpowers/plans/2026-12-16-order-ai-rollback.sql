-- Rollback of 20261217000200_order_ai_usage.sql (only the counter table and its two functions).
drop function if exists public.order_ai_take(uuid, integer);
drop function if exists public.order_ai_refund(uuid);
drop table if exists public.order_ai_usage;
