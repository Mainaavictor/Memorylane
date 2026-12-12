create table public.albums (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  category text not null,
  event_date date not null,
  upload_deadline timestamptz not null,
  retention_days integer check (retention_days is null or retention_days > 0),
  invite_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

create table public.photos (
  id uuid primary key default gen_random_uuid(),
  album_id uuid not null references public.albums(id) on delete cascade,
  contributor text not null check (char_length(contributor) between 1 and 60),
  file_name text not null check (char_length(file_name) between 1 and 255),
  path text not null unique,
  file_type text not null check (file_type in ('image/jpeg', 'image/png', 'image/webp')),
  file_size integer not null check (file_size between 1 and 10485760),
  created_at timestamptz not null default now()
);

create index albums_owner_created_idx on public.albums(owner_id, created_at desc);
create index photos_album_created_idx on public.photos(album_id, created_at desc);

alter table public.albums enable row level security;
alter table public.photos enable row level security;

create policy "Owners manage their albums"
  on public.albums for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

create policy "Owners read album photos"
  on public.photos for select to authenticated
  using (exists (
    select 1 from public.albums
    where albums.id = photos.album_id and albums.owner_id = auth.uid()
  ));

create policy "Owners delete album photos"
  on public.photos for delete to authenticated
  using (exists (
    select 1 from public.albums
    where albums.id = photos.album_id and albums.owner_id = auth.uid()
  ));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "Album owners read stored photos"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'photos'
    and exists (
      select 1 from public.albums
      where albums.id::text = (storage.foldername(name))[1]
        and albums.owner_id = auth.uid()
    )
  );

create policy "Album owners delete stored photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'photos'
    and exists (
      select 1 from public.albums
      where albums.id::text = (storage.foldername(name))[1]
        and albums.owner_id = auth.uid()
    )
  );
