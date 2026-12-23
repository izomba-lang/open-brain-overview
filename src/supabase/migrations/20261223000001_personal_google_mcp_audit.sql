-- Аудит-лог personal-google-mcp: какой тул, когда, успех/ошибка, длительность.
-- Содержимое писем и файлов сюда не пишется. Нужен, только если ставишь второй
-- Google-аккаунт по PERSONAL-GOOGLE-MCP-SETUP.md; без него таблица просто пустая.
create schema if not exists personal_google_mcp;

create table if not exists personal_google_mcp.tool_calls (
  id uuid primary key default gen_random_uuid(),
  ts timestamptz not null default now(),
  tool_name text not null,
  status text not null,
  duration_ms integer,
  error_message text,
  resource_id text,
  result_count integer,
  confirmation_token_hash text
);

alter table personal_google_mcp.tool_calls enable row level security;
create index if not exists idx_pgm_tool_calls_ts on personal_google_mcp.tool_calls (ts desc);

grant usage on schema personal_google_mcp to service_role;
grant select, insert, delete on personal_google_mcp.tool_calls to service_role;

-- Чистка записей старше 90 дней, если pg_cron включён.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('personal-google-mcp-prune', '20 3 * * *',
      $c$delete from personal_google_mcp.tool_calls where ts < now() - interval '90 days'$c$);
  end if;
end $$;
