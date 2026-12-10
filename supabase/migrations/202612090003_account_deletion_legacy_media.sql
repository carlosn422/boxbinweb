begin;
-- Older processing services wrote outside owner-prefixed folders. Their trusted
-- job IDs identify the owner without guessing from a filename or email address.
insert into public.account_legacy_storage(bucket_id,name,owner_id)
select distinct o.bucket_id,o.name,j."userId"
from storage.objects o join public.video_processing_jobs j on j.id=split_part(o.name,'/',2)
where o.bucket_id='binventory-storage' and split_part(o.name,'/',1)='video_processing'
  and nullif(j."userId",'') is not null
on conflict do nothing;

-- Another retained frame in the same historical processing job is authoritative
-- for sibling frames. Multiple owners are kept; deletion preserves shared files.
insert into public.account_legacy_storage(bucket_id,name,owner_id)
select distinct o.bucket_id,o.name,m.owner_id
from storage.objects o join public.account_legacy_storage m
  on m.bucket_id=o.bucket_id and split_part(m.name,'/',1)='video_processing'
    and split_part(m.name,'/',2)=split_part(o.name,'/',2)
where o.bucket_id='binventory-storage' and split_part(o.name,'/',1)='video_processing'
  and split_part(o.name,'/',2)<>''
on conflict do nothing;
commit;
