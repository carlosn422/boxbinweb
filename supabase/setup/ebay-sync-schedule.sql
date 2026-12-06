-- Optional installation AFTER approving/deploying this feature.
-- Requires pg_cron, pg_net, and Vault. Do not put secret literals in this file.
-- First create Vault secrets named boxbin_ebay_function_url and boxbin_ebay_sync_secret.
-- The URL is the deployed /functions/v1/boxbin-ebay-sync endpoint.
-- The secret must match the Edge Function's EBAY_SYNC_SECRET.
-- The scheduler credential is not the Supabase service-role key.
do $$
begin
 if (select count(*) from vault.decrypted_secrets where name in ('boxbin_ebay_function_url','boxbin_ebay_sync_secret')) <> 2 then
   raise exception 'Configure the two eBay scheduler Vault secrets first';
 end if;
 if exists(select 1 from cron.job where jobname='boxbin-ebay-orders') then
   perform cron.unschedule('boxbin-ebay-orders');
 end if;
 perform cron.schedule('boxbin-ebay-orders','*/5 * * * *', $job$
   select net.http_post(
     url := (select decrypted_secret from vault.decrypted_secrets where name='boxbin_ebay_function_url'),
     headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(select decrypted_secret from vault.decrypted_secrets where name='boxbin_ebay_sync_secret')),
     body := '{}'::jsonb,
     timeout_milliseconds := 120000
   );
 $job$);
end $$;
