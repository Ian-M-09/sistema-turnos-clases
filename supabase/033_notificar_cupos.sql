-- Aplicar después de 032. La tabla de avisos tiene una única fila (id = true).
-- Limitar el UPDATE a esa fila también permite ejecutarlo con safe updates.
begin;

create or replace function public.notificar_cupos() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.aviso_cupos
  set revision = gen_random_uuid()
  where id = true;
  return null;
end;
$$;

revoke all on function public.notificar_cupos() from public, anon, authenticated;
commit;
