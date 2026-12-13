alter table public.photos
  drop constraint if exists photos_contributor_check;

alter table public.photos
  add constraint photos_contributor_check
  check (char_length(contributor) between 1 and 254);
