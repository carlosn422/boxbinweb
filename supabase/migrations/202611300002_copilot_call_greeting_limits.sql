-- Call greetings/farewells remain visible in history without using a conversation slot.
-- Keep a hard storage cap independently of the plan's substantive message limit.
create or replace function public.copilot_count_conversation_messages(p_messages jsonb)
returns integer language sql immutable set search_path = public, pg_temp as $$
  select count(*)::integer from jsonb_array_elements(p_messages) as m
  where not (
    coalesce(m->>'sender', '') = 'copilot'
    and (coalesce(m->>'id', '') like 'welcome-%' or coalesce(m->>'id', '') like 'voice-greet-%')
  );
$$;

alter table public.copilot_chats drop constraint if exists copilot_chat_messages;
alter table public.copilot_chats add constraint copilot_chat_messages
  check (jsonb_typeof(messages) = 'array' and jsonb_array_length(messages) <= 151 and octet_length(messages::text) <= 1000000);

create or replace function public.copilot_chat_limit() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_message_count integer;
  v_old_message_count integer := 0;
  v_max_chats integer := 10;
  v_max_messages integer := 20;
  v_effective_max_messages integer := 20;
begin
  if TG_OP = 'UPDATE' and new."userId" <> old."userId" then raise exception 'COPILOT_UNAUTHORIZED'; end if;
  perform pg_advisory_xact_lock(hashtextextended('copilot-chat:' || new."userId"::text, 0));
  select max_chats, max_messages_per_chat into v_max_chats, v_max_messages
    from public.copilot_entitlements where actor = new."userId";
  v_max_chats := coalesce(v_max_chats, 10);
  v_max_messages := coalesce(v_max_messages, 20);
  if TG_OP = 'INSERT' and not exists (select 1 from public.copilot_chats where id = new.id)
     and (select count(*) from public.copilot_chats where "userId" = new."userId") >= v_max_chats then
    raise exception 'COPILOT_CHAT_LIMIT';
  end if;
  v_message_count := public.copilot_count_conversation_messages(new.messages);
  if TG_OP = 'UPDATE' then
    v_old_message_count := public.copilot_count_conversation_messages(old.messages);
  end if;
  v_effective_max_messages := v_max_messages;
  if v_message_count > v_max_messages then
    -- Token holders can extend existing chats up to 50 messages even while current-cycle deletion is locked.
    if public.billing_token_balance(new."userId") >= 50 then
      v_effective_max_messages := 50;
    end if;
  end if;
  if v_message_count > v_effective_max_messages then
    if TG_OP = 'INSERT' or v_message_count > v_old_message_count then
      raise exception 'COPILOT_MESSAGE_LIMIT';
    end if;
  end if;
  new."messageCount" := v_message_count;
  new."updatedAt" := now();
  return new;
end $$;
