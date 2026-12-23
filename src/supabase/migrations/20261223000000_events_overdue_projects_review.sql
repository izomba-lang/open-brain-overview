-- Время встреч отдельно от дедлайнов, одно определение «просрочено», агрегаты
-- статистики в SQL, проекты / области / цели, снимок для разбора, телеметрия MCP.
--
-- Эта схема нужна open-brain-mcp начиная с версии от 23.12.2026. Миграция
-- идемпотентна: на базе, поднятой по более старому гайду, её можно просто накатить.

-- ── Таймзона владельца ─────────────────────────────────────────────────────
-- ПОМЕНЯЙ 'UTC' на свою таймзону (например 'Europe/Berlin') и поставь ту же
-- в секрет OWNER_TZ: по ней решается, когда закончился «сегодня».
create or replace function public.owner_tz()
returns text language sql immutable as $$ select 'UTC'::text $$;

grant execute on function public.owner_tz() to anon, authenticated, service_role;

-- ── Проекты, области, цели ─────────────────────────────────────────────────
-- project имеет конец (срок, следующий шаг), area поддерживается постоянно и
-- имеет только ритм ревизии, goal — горизонт в год-два, которому служит проект.
-- reviewed_at — когда владелец последний раз ПОДТВЕРДИЛ карточку, не то же
-- самое, что updated_at.
do $$
begin
  -- В старом SETUP-GUIDE deadline был text; сравнивать со временем его нельзя.
  if (select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'projects' and column_name = 'deadline') = 'text' then
    alter table public.projects
      alter column deadline type timestamptz using nullif(btrim(deadline), '')::timestamptz;
  end if;
end $$;

alter table public.projects
  add column if not exists created_at timestamptz default now(),
  add column if not exists next_action text,
  add column if not exists next_action_thought_id uuid,
  add column if not exists reviewed_at timestamptz,
  add column if not exists kind text not null default 'project',
  add column if not exists review_every_days int,
  add column if not exists parent_id uuid references public.projects(id) on delete set null;

alter table public.projects drop constraint if exists projects_kind_check;
alter table public.projects
  add constraint projects_kind_check check (kind in ('project', 'area', 'goal'));

update public.projects set reviewed_at = updated_at where reviewed_at is null;

create index if not exists idx_projects_kind_review
  on public.projects (kind, reviewed_at nulls first) where status = 'active';
create index if not exists idx_projects_parent
  on public.projects (parent_id) where parent_id is not null;

-- ── Имя → карточка человека ────────────────────────────────────────────────
create or replace function resolve_person_id(p_name text)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select a.person_id from person_aliases a
      where a.alias_raw = p_name or a.alias_normalized = lower(trim(p_name))
      order by (select count(*) from person_aliases b where b.person_id = a.person_id) desc
      limit 1),
    (select p.id from people p
      where p.name = p_name or p.normalized_name = lower(trim(p_name))
      order by (select count(*) from person_aliases b where b.person_id = p.id) desc
      limit 1)
  );
$$;
revoke all on function resolve_person_id(text) from public, anon, authenticated;
grant execute on function resolve_person_id(text) to service_role;

-- Зеркало normalizeAlias() из open-brain-mcp/handlers/people.ts. Править синхронно.
create or replace function public.ob_normalize_alias(raw text)
returns text
language sql
immutable
as $$
  select btrim(regexp_replace(translate(lower(raw), 'ё', 'е'), '\s+', ' ', 'g'));
$$;

-- ── Просрочено: одно определение на всю систему ────────────────────────────
-- Через PostgREST функции от строки доступны как вычисляемые поля:
-- .eq("is_overdue", true).
create or replace function public.is_open_action(t public.thoughts)
returns boolean
language sql
stable
as $$
  select coalesce(t.metadata->>'type', '') in ('task', 'action-item', 'commitment')
     and coalesce(t.metadata->>'status', 'open') not in ('done', 'cancelled', 'completed', 'canceled');
$$;

-- Дедлайн-дата без времени хранится как 00:00 UTC и просрочена только после
-- конца того дня в таймзоне владельца. Встречи сюда не попадают: у них время,
-- а не дедлайн.
create or replace function public.is_overdue(t public.thoughts)
returns boolean
language sql
stable
as $$
  select public.is_open_action(t)
     and t.due_date is not null
     and case
           when (t.due_date at time zone 'UTC')::time = time '00:00'
             then (t.due_date at time zone 'UTC')::date < (now() at time zone public.owner_tz())::date
           else t.due_date < now()
         end;
$$;

grant execute on function public.is_open_action(public.thoughts) to anon, authenticated, service_role;
grant execute on function public.is_overdue(public.thoughts) to anon, authenticated, service_role;

-- ── Время встречи — metadata.event_at, а не due_date ───────────────────────
create or replace function public.event_at(t public.thoughts)
returns timestamptz
language sql
stable
as $$
  select case
           when t.metadata->>'event_at' ~ '^\d{4}-\d{2}-\d{2}'
             then (t.metadata->>'event_at')::timestamptz
         end;
$$;


grant execute on function public.event_at(public.thoughts) to anon, authenticated, service_role;

create or replace function public.thoughts_event_time_not_deadline()
returns trigger
language plpgsql
as $$
begin
  if new.metadata->>'type' = 'event' and new.due_date is not null then
    -- При вставке явный event_at главнее: due_date у нового события —
    -- побочный, «по привычке» переданный источник. При обновлении у события
    -- due_date уже null, поэтому новое значение — это намерение перенести
    -- встречу (update_thought(deadline)), и оно выигрывает.
    if tg_op = 'UPDATE' or not (new.metadata ? 'event_at') then
      new.metadata := jsonb_set(new.metadata, '{event_at}', to_jsonb(new.due_date));
    end if;
    new.due_date := null;
  end if;
  return new;
end;
$$;

drop trigger if exists thoughts_event_time_not_deadline on public.thoughts;
create trigger thoughts_event_time_not_deadline
  before insert or update of due_date, metadata on public.thoughts
  for each row execute function public.thoughts_event_time_not_deadline();

-- Перенос уже сохранённых событий делает триггер: update по due_date его запускает.
update public.thoughts set due_date = due_date
 where metadata->>'type' = 'event' and due_date is not null;

-- ── Агрегаты thought_stats ─────────────────────────────────────────────────
-- В SQL, а не в функции: PostgREST отдаёт не больше max-rows (1000) строк, и
-- счёт в коде молча врёт, как только мыслей становится больше.
CREATE OR REPLACE FUNCTION public.thought_stats_agg()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
with
pronouns as (
  select array[
    'я','ты','он','она','оно','мы','вы','они',
    'меня','мне','мной','мною','тебя','тебе','тобой','тобою',
    'его','него','ему','нему','им','ним',
    'её','ее','неё','нее','ей','ней','ею',
    'нас','нам','нами','вас','вам','вами','их','них','ими','ними',
    'себя','себе','собой','собою',
    'i','me','you','he','she','it','we','they','him','her','them','us'
  ]::text[] as list
),

canon as (
  select distinct on (key) key, name
  from (
    select public.ob_normalize_alias(p.name) as key, p.name, 1 as prio
      from people p
     where p.name is not null and btrim(p.name) <> ''
    union all
    select pa.alias_normalized as key, pe.name, 2 as prio
      from person_aliases pa
      join people pe on pe.id = pa.person_id
     where pa.alias_normalized is not null and pa.alias_normalized <> ''
       and pe.name is not null
  ) t
  where t.key is not null and t.key <> ''
  order by key, prio desc
),

scalars as (
  select
    count(*) as total,
    count(*) filter (where created_at >= now() - interval '7 days') as last_7_days,
    count(*) filter (where public.is_overdue(t)) as overdue_tasks,
    count(*) filter (
      where public.is_open_action(t)
        and t.due_date >= now()
        and t.due_date <= now() + interval '3 days'
    ) as upcoming_deadlines_3d
  from thoughts t
),

types as (
  select jsonb_object_agg(t, c) as obj
  from (
    select metadata->>'type' as t, count(*) as c
      from thoughts
     where coalesce(metadata->>'type', '') <> ''
     group by 1
  ) x
),

topics as (
  select coalesce(jsonb_agg(jsonb_build_object('topic', t, 'count', c) order by c desc, t), '[]'::jsonb) as arr
  from (
    select metadata->>'topic' as t, count(*) as c
      from thoughts
     where coalesce(metadata->>'topic', '') <> ''
     group by 1
     order by c desc, 1
     limit 10
  ) x
),

people_raw as (
  select case
           when jsonb_typeof(el) = 'string' then btrim(el #>> '{}')
           when jsonb_typeof(el) = 'object' and jsonb_typeof(el->'name') = 'string'
             then btrim(el->>'name')
           else null
         end as nm
    from thoughts t
    cross join lateral jsonb_array_elements(t.metadata->'people') el
   where jsonb_typeof(t.metadata->'people') = 'array'
),

people_named as (
  select coalesce(c.name, r.nm) as person
    from people_raw r
    cross join pronouns p
    left join canon c on c.key = public.ob_normalize_alias(r.nm)
   where r.nm is not null
     and char_length(r.nm) >= 2
     and lower(r.nm) <> all (p.list)
),

top_people as (
  select coalesce(jsonb_agg(jsonb_build_object('person', person, 'count', c) order by c desc, person), '[]'::jsonb) as arr
  from (
    select person, count(*) as c
      from people_named
     group by 1
     order by c desc, 1
     limit 10
  ) x
)

select jsonb_build_object(
  'total', s.total,
  'types', coalesce(ty.obj, '{}'::jsonb),
  'top_topics', tp.arr,
  'top_people', pe.arr,
  'last_7_days', s.last_7_days,
  'overdue_tasks', s.overdue_tasks,
  'upcoming_deadlines_3d', s.upcoming_deadlines_3d
)
from scalars s, types ty, topics tp, top_people pe;
$function$;

grant execute on function public.thought_stats_agg() to service_role;
revoke execute on function public.thought_stats_agg() from public, anon, authenticated;

-- ── Снимок всего, что ждёт решения владельца (тул review_context) ──────────
CREATE OR REPLACE FUNCTION public.review_context(p_limit integer DEFAULT 8)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
select jsonb_build_object(
  'cards', (
    select coalesce(jsonb_agg(x order by x->>'sort_key'), '[]'::jsonb) from (
      select jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'kind', p.kind,
        'deadline', p.deadline::date,
        'next_action', p.next_action,
        'days_unconfirmed', coalesce(extract(day from now() - p.reviewed_at)::int, 9999),
        -- Отдельным флагом: чаще всего проект жив, а протух именно шаг, и
        -- «подтвердить актуальность» такую карточку не чинит.
        'next_action_stale', (
          p.kind = 'project'
          and p.next_action is not null
          and p.next_action ~ '\d{2}[.,]\d{2}|\d{4}-\d{2}-\d{2}'
        ),
        'reasons', array_remove(array[
          case when p.kind='project' and p.deadline is not null and p.deadline < now() then 'дедлайн в прошлом' end,
          case when p.kind='project' and nullif(btrim(coalesce(p.next_action,'')),'') is null then 'нет следующего шага' end,
          case when p.reviewed_at is null then 'никогда не подтверждали'
               when p.reviewed_at < now() - make_interval(days => coalesce(p.review_every_days, 14)) then 'пора пересмотреть' end
        ], null),
        'sort_key', lpad((9999 - coalesce(extract(day from now() - p.reviewed_at)::int, 9999))::text, 5, '0')
      ) as x
      from projects p
      where p.status='active'
        and (p.reviewed_at is null
             or p.reviewed_at < now() - make_interval(days => coalesce(p.review_every_days, 14))
             or (p.kind='project' and p.deadline is not null and p.deadline < now())
             or (p.kind='project' and nullif(btrim(coalesce(p.next_action,'')),'') is null))
      limit p_limit
    ) s
  ),

  'overdue_tasks', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id,
      'text', left(t.content, 160),
      'due', t.due_date::date,
      'overdue_days', extract(day from now() - t.due_date)::int
    ) order by t.due_date), '[]'::jsonb)
    from (
      select * from thoughts th
      where public.is_overdue(th)
      order by due_date limit p_limit
    ) t
  ),

  'waiting', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id,
      'owner', t.metadata->>'owner',
      'text', left(t.content, 160),
      'quiet_days', extract(day from now() - t.created_at)::int
    ) order by t.created_at), '[]'::jsonb)
    from (
      select * from thoughts
      where metadata->>'status' = 'waiting'
      order by created_at limit p_limit
    ) t
  ),

  'decisions_due', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id,
      'text', left(t.content, 220),
      'why', t.metadata->>'decision_why',
      'age_days', extract(day from now() - t.created_at)::int
    ) order by t.created_at), '[]'::jsonb)
    from (
      select * from thoughts
      where metadata->>'type' = 'decision'
        and (metadata->>'decision_review_at') < now()::text
        and (metadata->>'decision_outcome') is null
      order by created_at limit p_limit
    ) t
  ),

  -- Сколько осталось за пределами показанного. Молчать об этом нельзя: иначе
  -- разбор читается как «всё», когда это верхушка.
  'beyond', jsonb_build_object(
    'cards', greatest(0, (
      select count(*)::int - p_limit
        from projects p
       where p.status = 'active'
         and (
           p.reviewed_at is null
           or p.reviewed_at < now() - make_interval(days => coalesce(p.review_every_days, 14))
           or (p.kind = 'project' and p.deadline is not null and p.deadline < now())
           or (p.kind = 'project' and nullif(btrim(coalesce(p.next_action, '')), '') is null)
         )
    )),
    'overdue_tasks', greatest(0, (
      select count(*)::int - p_limit
        from thoughts th
       where public.is_overdue(th)
    )),
    'decisions', greatest(0, (
      select count(*)::int - p_limit
        from thoughts
       where metadata->>'type' = 'decision'
         and (metadata->>'decision_review_at') < now()::text
         and (metadata->>'decision_outcome') is null
    ))
  )
);
$function$;

grant execute on function public.review_context(int) to service_role;
revoke execute on function public.review_context(int) from public, anon, authenticated;

-- ── Телеметрия вызовов MCP ─────────────────────────────────────────────────
-- Аргументы НЕ хранятся: в них тексты мыслей и имена людей. Только размер.
create table if not exists mcp_tool_calls (
  id uuid primary key default gen_random_uuid(),
  tool_name text not null,
  status text not null,                      -- success | error | unknown_tool
  duration_ms integer,
  error_message text,
  result_count integer,                      -- длина массива, если ответ — массив
  result_bytes integer,                      -- размер сериализованного ответа
  args_bytes integer,                        -- размер аргументов, БЕЗ их содержимого
  client text,                               -- из user-agent / x-client, иначе 'unknown'
  created_at timestamptz not null default now()
);

alter table mcp_tool_calls enable row level security;

-- Основной запрос будущего отчёта — «что вызывалось за период, сгруппировать
-- по инструменту», поэтому индекс по времени, а не по имени.
create index if not exists idx_mcp_tool_calls_created
  on mcp_tool_calls (created_at desc);

-- Второй паттерн — «когда этот инструмент вызывали в последний раз» (поиск
-- мёртвых инструментов).
create index if not exists idx_mcp_tool_calls_tool_created
  on mcp_tool_calls (tool_name, created_at desc);
