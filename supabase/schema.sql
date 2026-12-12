-- ============================================================================
--  Shivyspend database
--
--  Paste this whole file into Supabase → SQL Editor → Run.
--  The last result row shows your SECRET KEY the first time. Copy it somewhere
--  safe (e.g. a locked note); the app and your Shortcuts need it.
--
--  Safe to run again after an update: it never deletes your data.
--  Lost the key?  Run:   select shivyspend.new_secret();
-- ============================================================================

create schema if not exists shivyspend;
revoke all on schema shivyspend from public;

-- ---------------------------------------------------------------- tables ----

create table if not exists shivyspend.tx (
  id          uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  kind        text not null check (kind in ('out', 'in', 'adjust')),
  amount      numeric(12,2) not null,        -- signed: money in > 0, money out < 0
  party       text not null default '',      -- merchant, or who you paid / who paid you
  category    text,                          -- null = not categorised yet
  method      text not null default 'other', -- apple_pay, fps, card, cash, other
  note        text not null default '',
  source      text not null default 'app',   -- app, shortcut, import
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint tx_sign check (
    (kind = 'out' and amount < 0) or (kind = 'in' and amount > 0) or (kind = 'adjust')
  )
);
create index if not exists tx_occurred_idx on shivyspend.tx (occurred_at desc);

create table if not exists shivyspend.sub (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  amount     numeric(12,2) not null default 0,
  currency   text not null default 'HKD',
  cycle      text not null default 'monthly' check (cycle in ('weekly', 'monthly', 'yearly')),
  next_date  date,
  emoji      text not null default '🔁',
  note       text not null default '',
  created_at timestamptz not null default now()
);

-- "Starbucks is always Food": learned from the categories you pick.
create table if not exists shivyspend.rule (
  party_norm text primary key,
  category   text not null,
  updated_at timestamptz not null default now()
);

create table if not exists shivyspend.secret (
  id         int primary key default 1 check (id = 1),
  key_hash   text not null,
  created_at timestamptz not null default now()
);

alter table shivyspend.tx     enable row level security;
alter table shivyspend.sub    enable row level security;
alter table shivyspend.rule   enable row level security;
alter table shivyspend.secret enable row level security;

-- --------------------------------------------------------------- helpers ----

create or replace function shivyspend.tz() returns text
language sql immutable as $$ select 'Asia/Hong_Kong' $$;

create or replace function shivyspend.auth(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null or not exists (
    select 1 from shivyspend.secret s
    where s.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
  ) then
    perform pg_sleep(0.4);
    raise exception 'Wrong secret key' using errcode = '28P01';
  end if;
end $$;

create or replace function shivyspend.norm(p text) returns text
language sql immutable as $$ select lower(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')) $$;

-- "HK$1,234.50" → 1234.50 (always positive)
create or replace function shivyspend.num(p text) returns numeric
language plpgsql immutable as $$
declare s text := regexp_replace(coalesce(p, ''), '[^0-9.]', '', 'g');
begin
  if s = '' or s ~ '\..*\.' then
    raise exception 'Could not read an amount from "%"', p using errcode = '22023';
  end if;
  return round(s::numeric, 2);
end $$;

create or replace function shivyspend.kind(p text) returns text
language sql immutable as $$
  select case
    when shivyspend.norm(p) in ('in', 'money in', 'received', 'income', 'got paid', '+') then 'in'
    when shivyspend.norm(p) in ('adjust', 'adjustment', 'correction') then 'adjust'
    else 'out' end
$$;

create or replace function shivyspend.money(p numeric) returns text
language sql immutable as $$
  select case when p < 0 then '−' else '' end || 'HK$' || to_char(abs(p), 'FM999,999,990.00')
$$;

create or replace function shivyspend.balance() returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(amount), 0) from shivyspend.tx
$$;

create or replace function shivyspend.new_secret() returns text
language plpgsql security definer set search_path = '' as $$
declare k text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  insert into shivyspend.secret (id, key_hash)
  values (1, encode(sha256(convert_to(k, 'UTF8')), 'hex'))
  on conflict (id) do update set key_hash = excluded.key_hash, created_at = now();
  return k;
end $$;

create or replace function shivyspend.first_secret() returns text
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from shivyspend.secret) then
    return '(already set — keep using your key; to make a new one run: select shivyspend.new_secret();)';
  end if;
  return shivyspend.new_secret();
end $$;

-- ------------------------------------------------------------ public API ----
-- Everything the app and Shortcuts can do. Each call needs your secret key.

-- Check the connection.
create or replace function public.ss_ping(key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform shivyspend.auth(ss_ping.key);
  return jsonb_build_object('ok', true, 'balance', shivyspend.balance(), 'version', 1);
end $$;

-- Everything, for the app.
create or replace function public.ss_sync(key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform shivyspend.auth(ss_sync.key);
  return jsonb_build_object(
    'balance', shivyspend.balance(),
    'server_time', now(),
    'tx', coalesce((select jsonb_agg(to_jsonb(t) - 'created_at' - 'updated_at' order by t.occurred_at desc)
                    from shivyspend.tx t), '[]'::jsonb),
    'subs', coalesce((select jsonb_agg(to_jsonb(s) - 'created_at' order by s.created_at)
                      from shivyspend.sub s), '[]'::jsonb),
    'rules', coalesce((select jsonb_object_agg(r.party_norm, r.category) from shivyspend.rule r), '{}'::jsonb)
  );
end $$;

-- Log money in or out. This is what the Shortcuts call.
--   amount: "HK$48.00", "48", 48 …  merchant: who.  kind: out (default) / in.
-- Returns { ok, duplicate, message, balance, tx }; "message" is ready for a notification.
create or replace function public.ss_log(
  key         text,
  amount      text,
  merchant    text        default '',
  kind        text        default 'out',
  method      text        default null,
  category    text        default null,
  note        text        default '',
  occurred_at timestamptz default null,
  id          uuid        default null,
  source      text        default 'shortcut'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_kind   text := shivyspend.kind(ss_log.kind);
  v_raw    text := btrim(coalesce(ss_log.amount, ''));
  v_amt    numeric;
  v_party  text := btrim(coalesce(ss_log.merchant, ''));
  v_src    text := coalesce(nullif(btrim(ss_log.source), ''), 'shortcut');
  v_method text;
  v_cat    text := nullif(btrim(coalesce(ss_log.category, '')), '');
  v_at     timestamptz := coalesce(ss_log.occurred_at, now());
  v_row    shivyspend.tx;
  v_dup    boolean := false;
begin
  perform shivyspend.auth(ss_log.key);

  v_amt := shivyspend.num(v_raw);
  if v_amt = 0 then raise exception 'Amount is zero' using errcode = '22023'; end if;
  if v_kind = 'out' then v_amt := -v_amt;
  elsif v_kind = 'adjust' and v_raw ~ '^[-−]' then v_amt := -v_amt;
  end if;

  v_method := coalesce(nullif(btrim(coalesce(ss_log.method, '')), ''),
                       case when v_src = 'shortcut' and v_kind = 'out' then 'apple_pay'
                            when v_src = 'shortcut' and v_kind = 'in'  then 'fps'
                            else 'other' end);
  v_method := lower(replace(v_method, ' ', '_'));

  if v_cat is null and v_kind = 'out' then
    select r.category into v_cat from shivyspend.rule r where r.party_norm = shivyspend.norm(v_party);
  end if;

  -- Already have it?  (same id, or the Wallet automation firing twice)
  if ss_log.id is not null then
    select * into v_row from shivyspend.tx t where t.id = ss_log.id;
    v_dup := found;
  end if;
  if not v_dup and v_src = 'shortcut' then
    select * into v_row from shivyspend.tx t
    where t.source = 'shortcut' and t.kind = v_kind and t.amount = v_amt
      and shivyspend.norm(t.party) = shivyspend.norm(v_party)
      and abs(extract(epoch from (t.occurred_at - v_at))) < 180
    limit 1;
    v_dup := found;
  end if;

  if not v_dup then
    insert into shivyspend.tx (id, occurred_at, kind, amount, party, category, method, note, source)
    values (coalesce(ss_log.id, gen_random_uuid()), v_at, v_kind, v_amt, v_party,
            case when v_kind = 'adjust' then null else v_cat end,
            v_method, btrim(coalesce(ss_log.note, '')), v_src)
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'ok', true,
    'duplicate', v_dup,
    'balance', shivyspend.balance(),
    'tx', to_jsonb(v_row) - 'created_at' - 'updated_at',
    'message', case
      when v_dup then 'Already logged: ' || shivyspend.money(abs(v_row.amount)) || ' ' || coalesce(nullif(v_row.party, ''), '')
      when v_kind = 'in' then '+' || shivyspend.money(v_amt) || coalesce(' from ' || nullif(v_party, ''), '')
      else shivyspend.money(abs(v_amt)) || coalesce(' at ' || nullif(v_party, ''), '')
    end || ' · ' || shivyspend.money(shivyspend.balance()) || ' left'
  );
end $$;

-- Edit a transaction. patch can hold: occurred_at, kind, amount, party, category, method, note.
-- Picking a category for a merchant remembers it and fills in that merchant's other
-- uncategorised payments.
create or replace function public.ss_update(key text, id uuid, patch jsonb, learn boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_row  shivyspend.tx;
  v_kind text;
  v_amt  numeric;
  v_n    int := 0;
begin
  perform shivyspend.auth(ss_update.key);
  select * into v_row from shivyspend.tx t where t.id = ss_update.id for update;
  if not found then raise exception 'No such transaction' using errcode = 'P0002'; end if;

  v_kind := case when patch ? 'kind' then shivyspend.kind(patch->>'kind') else v_row.kind end;
  if patch ? 'amount' then
    v_amt := shivyspend.num(patch->>'amount');
    if v_kind = 'adjust' and (patch->>'amount') ~ '^\s*[-−]' then v_amt := -v_amt; end if;
  else
    v_amt := abs(v_row.amount);
    if v_kind = 'adjust' then v_amt := v_row.amount; end if;
  end if;
  if v_kind = 'out' then v_amt := -abs(v_amt); elsif v_kind = 'in' then v_amt := abs(v_amt); end if;

  update shivyspend.tx t set
    kind        = v_kind,
    amount      = v_amt,
    occurred_at = case when patch ? 'occurred_at' then (patch->>'occurred_at')::timestamptz else t.occurred_at end,
    party       = case when patch ? 'party'  then btrim(coalesce(patch->>'party', ''))  else t.party end,
    method      = case when patch ? 'method' then coalesce(nullif(patch->>'method', ''), 'other') else t.method end,
    note        = case when patch ? 'note'   then coalesce(patch->>'note', '') else t.note end,
    category    = case when v_kind = 'adjust' then null
                       when patch ? 'category' then nullif(btrim(coalesce(patch->>'category', '')), '')
                       else t.category end,
    updated_at  = now()
  where t.id = ss_update.id
  returning * into v_row;

  if learn and patch ? 'category' and v_row.kind = 'out' and v_row.category is not null
     and shivyspend.norm(v_row.party) <> '' then
    insert into shivyspend.rule (party_norm, category)
    values (shivyspend.norm(v_row.party), v_row.category)
    on conflict (party_norm) do update set category = excluded.category, updated_at = now();

    update shivyspend.tx t set category = v_row.category, updated_at = now()
    where t.category is null and t.kind = 'out' and shivyspend.norm(t.party) = shivyspend.norm(v_row.party);
    get diagnostics v_n = row_count;
  end if;

  return jsonb_build_object('ok', true, 'balance', shivyspend.balance(), 'also_categorised', v_n,
                            'tx', to_jsonb(v_row) - 'created_at' - 'updated_at');
end $$;

create or replace function public.ss_delete(key text, id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform shivyspend.auth(ss_delete.key);
  delete from shivyspend.tx t where t.id = ss_delete.id;
  return jsonb_build_object('ok', true, 'balance', shivyspend.balance());
end $$;

-- "My bank says X": records the difference as a correction so the balance matches.
create or replace function public.ss_reconcile(key text, actual text, id uuid default null,
                                               note text default 'Balance check')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actual numeric := shivyspend.num(actual);
  v_diff   numeric;
  v_row    shivyspend.tx;
begin
  perform shivyspend.auth(ss_reconcile.key);
  if btrim(actual) ~ '^[-−]' then v_actual := -v_actual; end if;
  if ss_reconcile.id is not null and exists (select 1 from shivyspend.tx t where t.id = ss_reconcile.id) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'balance', shivyspend.balance());
  end if;
  v_diff := v_actual - shivyspend.balance();
  if v_diff <> 0 then
    insert into shivyspend.tx (id, kind, amount, party, method, note, source)
    values (coalesce(ss_reconcile.id, gen_random_uuid()), 'adjust', v_diff, 'Balance correction', 'other',
            coalesce(ss_reconcile.note, ''), 'app')
    returning * into v_row;
  end if;
  return jsonb_build_object('ok', true, 'diff', v_diff, 'balance', shivyspend.balance(),
                            'tx', case when v_row.id is null then null else to_jsonb(v_row) - 'created_at' - 'updated_at' end);
end $$;

-- Balance, for a "what have I got left?" Shortcut / Siri.
create or replace function public.ss_balance(key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_spent numeric; v_bal numeric;
begin
  perform shivyspend.auth(ss_balance.key);
  v_bal := shivyspend.balance();
  select coalesce(-sum(t.amount), 0) into v_spent from shivyspend.tx t
  where t.kind = 'out'
    and date_trunc('month', t.occurred_at at time zone shivyspend.tz())
      = date_trunc('month', now() at time zone shivyspend.tz());
  return jsonb_build_object('ok', true, 'balance', v_bal, 'spent_this_month', v_spent,
    'message', shivyspend.money(v_bal) || ' left · ' || shivyspend.money(v_spent) || ' spent this month');
end $$;

create or replace function public.ss_sub_save(key text, sub jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_row shivyspend.sub;
begin
  perform shivyspend.auth(ss_sub_save.key);
  insert into shivyspend.sub (id, name, amount, currency, cycle, next_date, emoji, note)
  values (coalesce((sub->>'id')::uuid, gen_random_uuid()),
          coalesce(nullif(btrim(sub->>'name'), ''), 'Subscription'),
          coalesce(shivyspend.num(nullif(sub->>'amount', '')), 0),
          upper(coalesce(nullif(sub->>'currency', ''), 'HKD')),
          coalesce(nullif(sub->>'cycle', ''), 'monthly'),
          nullif(sub->>'next_date', '')::date,
          coalesce(nullif(sub->>'emoji', ''), '🔁'),
          coalesce(sub->>'note', ''))
  on conflict (id) do update set
    name = excluded.name, amount = excluded.amount, currency = excluded.currency, cycle = excluded.cycle,
    next_date = excluded.next_date, emoji = excluded.emoji, note = excluded.note
  returning * into v_row;
  return jsonb_build_object('ok', true, 'sub', to_jsonb(v_row) - 'created_at');
end $$;

create or replace function public.ss_sub_delete(key text, id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform shivyspend.auth(ss_sub_delete.key);
  delete from shivyspend.sub s where s.id = ss_sub_delete.id;
  return jsonb_build_object('ok', true);
end $$;

-- Bulk import (from the old Shivyspend). rows: [{occurred_at, party, amount, kind, category, method, note}]
-- Rows already in the database (same time, amount and party) are skipped.
create or replace function public.ss_import(key text, rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb; v_kind text; v_amt numeric; v_at timestamptz; v_n int := 0; v_skip int := 0;
begin
  perform shivyspend.auth(ss_import.key);
  for r in select * from jsonb_array_elements(coalesce(ss_import.rows, '[]'::jsonb)) loop
    v_kind := shivyspend.kind(r->>'kind');
    v_amt  := shivyspend.num(r->>'amount');
    if v_amt = 0 then v_skip := v_skip + 1; continue; end if;
    if v_kind = 'out' then v_amt := -v_amt; end if;
    v_at := coalesce((r->>'occurred_at')::timestamptz, now());
    if exists (select 1 from shivyspend.tx t where t.occurred_at = v_at and t.amount = v_amt
               and shivyspend.norm(t.party) = shivyspend.norm(r->>'party')) then
      v_skip := v_skip + 1; continue;
    end if;
    insert into shivyspend.tx (occurred_at, kind, amount, party, category, method, note, source)
    values (v_at, v_kind, v_amt, btrim(coalesce(r->>'party', '')),
            case when v_kind = 'out' then nullif(r->>'category', '') end,
            coalesce(nullif(r->>'method', ''), 'other'), coalesce(r->>'note', ''), 'import');
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'imported', v_n, 'skipped', v_skip, 'balance', shivyspend.balance());
end $$;

-- ---------------------------------------------------------------- access ----
-- Tables are reachable only through the functions above.

revoke all on all tables    in schema shivyspend from public;
revoke all on all functions in schema shivyspend from public;

do $$
declare f text;
begin
  foreach f in array array[
    'ss_ping(text)', 'ss_sync(text)',
    'ss_log(text,text,text,text,text,text,text,timestamptz,uuid,text)',
    'ss_update(text,uuid,jsonb,boolean)', 'ss_delete(text,uuid)',
    'ss_reconcile(text,text,uuid,text)', 'ss_balance(text)',
    'ss_sub_save(text,jsonb)', 'ss_sub_delete(text,uuid)', 'ss_import(text,jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('grant execute on function public.%s to anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function public.%s to authenticated', f);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ⬇⬇⬇  Your secret key (shown once). Copy it now.  ⬇⬇⬇
select shivyspend.first_secret() as your_secret_key;
