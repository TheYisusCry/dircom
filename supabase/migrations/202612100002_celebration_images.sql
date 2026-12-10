begin;

-- ASCII Storage ID, with the requested display name. Files are served by the
-- authenticated /api/celebrations/[id]/image route; only the backend writes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('imagenes-cumpleanos', 'Imagenes cumpleaños', false, 3145728, array['image/webp'])
on conflict (id) do update set
  name = excluded.name,
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
