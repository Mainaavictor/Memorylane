alter table public.photos
  add column contributor_name text
  check (contributor_name is null or char_length(contributor_name) between 1 and 100);
