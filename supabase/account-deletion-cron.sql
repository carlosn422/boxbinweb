-- Apply after deploying boxbin-delete-account and putting its dedicated random
-- ACCOUNT_DELETION_WORKER_SECRET into Vault as account_deletion_worker_secret.
-- No service-role key is put in cron.job or in the HTTP request queue.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.schedule('boxbin-account-deletion-cleanup','* * * * *',$job$
  select net.http_post(
    url := 'https://xfqmknrtozlxoscotcqa.supabase.co/functions/v1/boxbin-delete-account',
    headers := jsonb_build_object('Content-Type','application/json','Authorization',
      'Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='account_deletion_worker_secret')),
    body := '{"operation":"work"}'::jsonb,
    timeout_milliseconds := 45000
  ) where exists(select 1 from public.account_deletion_tasks where next_attempt_at<=now()
    and (lease_until is null or lease_until<now()));
$job$);
commit;
