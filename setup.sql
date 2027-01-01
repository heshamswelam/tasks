-- Maintenance Tasks app: run this once in Supabase > SQL Editor.
-- Before running, put your own email on the last line (you become the admin).

create table if not exists public.members (
  email text primary key,
  is_admin boolean not null default false,
  added_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null,
  email text
);

create table if not exists public.machines (
  no text primary key,
  name text not null default '',
  station text not null default ''
);

create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  mno text, mach text, station text,
  date date not null default current_date,
  pr text not null default 'n',
  descr text,
  need jsonb not null default '[]',
  photos jsonb not null default '[]',
  status text not null default 'open',
  by uuid references auth.users on delete set null default auth.uid(),
  at timestamptz not null default now(),
  closed_by uuid references auth.users on delete set null,
  closed_at timestamptz,
  action text,
  parts jsonb not null default '[]',
  ss text not null default 'pending'
);
create index if not exists tickets_at on public.tickets (at desc);

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where lower(email) = lower(auth.jwt() ->> 'email'))
$$;
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where lower(email) = lower(auth.jwt() ->> 'email') and is_admin)
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name, email)
  values (new.id, coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), split_part(new.email, '@', 1)), new.email)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.members  enable row level security;
alter table public.profiles enable row level security;
alter table public.machines enable row level security;
alter table public.tickets  enable row level security;

create policy "members read"   on public.members  for select using (is_member());
create policy "members admin"  on public.members  for all    using (is_admin()) with check (is_admin());
create policy "profiles read"  on public.profiles for select using (is_member());
create policy "profiles own"   on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy "machines read"  on public.machines for select using (is_member());
create policy "machines admin" on public.machines for all    using (is_admin()) with check (is_admin());
create policy "tickets read"   on public.tickets  for select using (is_member());
create policy "tickets add"    on public.tickets  for insert with check (is_member());
create policy "tickets edit"   on public.tickets  for update using (is_member()) with check (is_member());
create policy "tickets delete" on public.tickets  for delete using (is_admin());

-- Photos bucket (public links, uploads only by team members)
insert into storage.buckets (id, name, public) values ('photos', 'photos', true)
  on conflict (id) do nothing;
create policy "photos upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.is_member());
create policy "photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.is_admin());

-- Live updates
alter publication supabase_realtime add table public.tickets, public.machines, public.profiles;

-- YOU as admin: change the email below to yours, then run.
insert into public.members (email, is_admin) values ('YOUR-EMAIL@example.com', true)
  on conflict (email) do update set is_admin = true;
