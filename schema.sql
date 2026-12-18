-- Credits-based schema. Run once in Supabase SQL editor (fresh project).
create extension if not exists "pgcrypto";

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text, role text not null default 'user' check (role in ('user','admin')),
  credits int not null default 0 check (credits >= 0),
  generation_limit int,                       -- per-user daily override (null = global default)
  banned boolean not null default false, created_at timestamptz not null default now()
);
create table if not exists settings (key text primary key, value jsonb not null);
insert into settings(key,value) values
('signup_credits','5'),('credits_per_concept','1'),('max_images_per_request','4'),('daily_generation_limit','60'),
('image_provider','"kie"'),('kie_model','"seedream/4.5-text-to-image"'),('hf_model','"black-forest-labs/FLUX.1-schnell"'),
('testimonials','[]'),('support_email','"support@example.com"')
on conflict (key) do nothing;

create table if not exists credit_ledger (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  delta int not null, reason text not null, order_id uuid, created_at timestamptz not null default now()
);
-- New users get the free signup credits.
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path=public as $$
declare c int := coalesce((select (value #>> '{}')::int from settings where key='signup_credits'), 5);
begin
  insert into profiles(id,email,credits) values (new.id,new.email,c) on conflict do nothing;
  insert into credit_ledger(user_id,delta,reason) values (new.id,c,'signup_bonus');
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

create table if not exists plans (
  id text primary key, name text not null, price_cents int not null, credits int not null,
  features jsonb not null default '[]', active boolean not null default true, sort int not null default 0
);
insert into plans(id,name,price_cents,credits,features,sort) values
('starter','Starter',2000,599,'["599 credits","1 credit = 1 logo concept","High-resolution PNG downloads","Credits never expire"]',1),
('creator','Creator',5900,1000,'["1,000 credits","1 credit = 1 logo concept","High-resolution PNG downloads","Credits never expire"]',2),
('studio','Studio',10000,1599,'["1,599 credits","1 credit = 1 logo concept","High-resolution PNG downloads","Credits never expire"]',3)
on conflict (id) do nothing;

create table if not exists projects (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  name text not null, inputs jsonb not null default '{}', created_at timestamptz not null default now()
);
create table if not exists orders (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  plan_id text not null references plans(id), amount_cents int not null, currency text not null default 'usd',
  credits_total int not null, credits_revoked int not null default 0,
  status text not null default 'pending' check (status in ('pending','paid','failed','expired','refunded','partially_refunded')),
  stripe_session_id text unique, stripe_payment_intent text, failure_reason text,
  created_at timestamptz not null default now(), paid_at timestamptz
);
create index if not exists orders_pi on orders(stripe_payment_intent);
create table if not exists logos (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid references projects(id) on delete cascade, storage_path text,
  status text not null default 'ready' check (status in ('pending','ready')), task_id text,
  prompt text, style text, seed bigint, customization jsonb not null default '{}',
  showcase boolean not null default false, created_at timestamptz not null default now()
);
create index if not exists logos_user on logos(user_id, created_at desc);
create table if not exists downloads (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  logo_id uuid not null references logos(id) on delete cascade, created_at timestamptz not null default now()
);
create table if not exists generation_failures (
  id uuid primary key default gen_random_uuid(), user_id uuid, provider text, error text, payload jsonb, created_at timestamptz not null default now()
);
create table if not exists support_requests (
  id uuid primary key default gen_random_uuid(), user_id uuid, email text not null, subject text not null, message text not null,
  status text not null default 'open' check (status in ('open','in_progress','closed')), created_at timestamptz not null default now()
);
create table if not exists stripe_events (id text primary key, type text, created_at timestamptz not null default now());

-- ===== Atomic credit functions (service role only) =====
create or replace function spend_credits(p_user uuid, p_amount int, p_reason text) returns int language plpgsql security definer set search_path=public as $$
declare v int;
begin
  update profiles set credits = credits - p_amount where id = p_user and credits >= p_amount returning credits into v;
  if v is null then return null; end if;
  insert into credit_ledger(user_id,delta,reason) values (p_user,-p_amount,p_reason); return v;
end $$;
create or replace function add_credits(p_user uuid, p_amount int, p_reason text) returns int language plpgsql security definer set search_path=public as $$
declare v int;
begin
  update profiles set credits = credits + p_amount where id = p_user returning credits into v;
  insert into credit_ledger(user_id,delta,reason) values (p_user,p_amount,p_reason); return v;
end $$;
-- Called ONLY by the verified Stripe webhook. Idempotent: credits are added once per order.
create or replace function fulfill_order(p_order uuid, p_pi text, p_amount int) returns boolean language plpgsql security definer set search_path=public as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order for update;
  if not found or o.status not in ('pending','failed','expired') then return false; end if;
  update orders set status='paid', paid_at=now(), stripe_payment_intent=p_pi, amount_cents=coalesce(p_amount,amount_cents) where id=p_order;
  update profiles set credits = credits + o.credits_total where id = o.user_id;
  insert into credit_ledger(user_id,delta,reason,order_id) values (o.user_id,o.credits_total,'purchase',p_order);
  return true;
end $$;
-- Refund: claws back credits proportionally (never below 0).
create or replace function refund_order(p_pi text, p_refunded int, p_amount int) returns void language plpgsql security definer set search_path=public as $$
declare o orders%rowtype; target int; delta int;
begin
  if p_amount <= 0 then return; end if;
  select * into o from orders where stripe_payment_intent = p_pi for update;
  if not found then return; end if;
  target := round(o.credits_total::numeric * least(p_refunded,p_amount) / p_amount);
  delta := target - o.credits_revoked;
  if delta > 0 then
    update profiles set credits = greatest(0, credits - delta) where id = o.user_id;
    insert into credit_ledger(user_id,delta,reason,order_id) values (o.user_id,-delta,'refund',o.id);
  end if;
  update orders set credits_revoked = greatest(credits_revoked,target),
    status = case when p_refunded >= p_amount then 'refunded' else 'partially_refunded' end where id = o.id;
end $$;
revoke all on function spend_credits(uuid,int,text), add_credits(uuid,int,text), fulfill_order(uuid,text,int), refund_order(text,int,int) from public, anon, authenticated;
grant execute on function spend_credits(uuid,int,text), add_credits(uuid,int,text), fulfill_order(uuid,text,int), refund_order(text,int,int) to service_role;

-- ===== RLS: users read own rows; every write goes through server functions (service role) =====
alter table profiles enable row level security; alter table settings enable row level security; alter table credit_ledger enable row level security;
alter table plans enable row level security; alter table projects enable row level security; alter table orders enable row level security;
alter table logos enable row level security; alter table downloads enable row level security;
alter table generation_failures enable row level security; alter table support_requests enable row level security; alter table stripe_events enable row level security;
create policy "own profile" on profiles for select using (auth.uid() = id);
create policy "public settings" on settings for select using (key in ('testimonials','support_email','signup_credits'));
create policy "own ledger" on credit_ledger for select using (auth.uid() = user_id);
create policy "plans public" on plans for select using (active);
create policy "own projects" on projects for select using (auth.uid() = user_id);
create policy "own orders" on orders for select using (auth.uid() = user_id);
create policy "own logos" on logos for select using (auth.uid() = user_id);
create policy "own downloads" on downloads for select using (auth.uid() = user_id);

-- Private bucket: original images are only served through /api/image.
insert into storage.buckets(id,name,public) values ('logos','logos',false) on conflict do nothing;

-- After registering, make yourself admin:
-- update profiles set role='admin' where email='you@example.com';
