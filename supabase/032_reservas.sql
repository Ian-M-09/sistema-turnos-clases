-- Aplicar después de 030. 031 es una reversión y no se ejecuta.
begin;

-- NULL conserva el comportamiento general. Una lista vacía no habilita a nadie.
alter table materias add column autorizados uuid[], add column bloques uuid[];
alter table disponibilidad add column apartado boolean not null default false;
alter policy "Lectura pública de disponibilidad" on disponibilidad using (not apartado);
create policy "Agenda de profesores" on disponibilidad for select to authenticated
  using (mi_profesor_id() is not null);

-- Se bloquean las filas reales para que dos materias no aparten el mismo
-- horario y una reserva general no pueda entrar durante la asignación.
create function apartar_horarios() returns trigger
language plpgsql security definer set search_path=public as $$
declare
  anteriores uuid[] := '{}';
  nuevos uuid[] := '{}';
  h record;
begin
  if tg_op <> 'INSERT' then anteriores := coalesce(old.bloques,'{}'); end if;
  if tg_op <> 'DELETE' then
    nuevos := coalesce(new.bloques,'{}');
    if new.autorizados is not null and (cardinality(new.autorizados)=0 or
       (select count(*) from alumnos where id=any(new.autorizados)) <> cardinality(new.autorizados))
    then raise exception 'Elegí alumnos registrados.'; end if;
  end if;
  for h in select * from disponibilidad where id=any(anteriores || nuevos)
    order by fecha,hora for update loop
    if h.id=any(nuevos) and not h.id=any(anteriores) then
      if h.apartado or h.cupo_ocupado>0 then
        raise exception 'El horario ya está apartado o tiene reservas.';
      end if;
      update disponibilidad set apartado=true where id=h.id;
    elsif not h.id=any(nuevos) then
      update disponibilidad set apartado=false where id=h.id;
    end if;
  end loop;
  if (select count(*) from disponibilidad where id=any(nuevos)) <> cardinality(nuevos)
  then raise exception 'Revisá los horarios seleccionados.'; end if;
  return null;
end;
$$;
revoke all on function apartar_horarios() from public,anon,authenticated;
create trigger asignar_horarios after insert or update or delete on materias
  for each row execute function apartar_horarios();

-- La raíz de cada pago sigue siendo única. Las clases confirmadas
-- comparten sus archivos hasta 30 días después de la última fecha.
alter table reservas add column pago_origen uuid references reservas(id),
  add column ultima_fecha_pago date,
  drop constraint reservas_comprobante_url_key;
create unique index comprobante_por_pago on reservas(comprobante_url) where pago_origen is null;
alter table reservas add column manual boolean not null default false,
  alter column comprobante_url drop not null,
  drop constraint reservas_monto_check,
  add constraint reservas_importe_check check (
    (manual and comprobante_url is null and monto = 0 and estado in ('confirmado','cancelado'))
    or (not manual and comprobante_url is not null and monto > 0)
  );

alter policy "Lectura pública de materias" on materias using (autorizados is null);
create policy "Profesor consulta sus materias privadas" on materias
  for select to authenticated using (profesor_id = mi_profesor_id());

-- No se devuelven identificadores personales ni códigos al alumno.
create function catalogo_alumno(p_dni text)
returns table(nombre text, profesor_id smallint, descripcion text, precio_por_hora numeric, bloques uuid[])
language plpgsql security definer set search_path = public as $$
declare
  a alumnos%rowtype;
begin
  if dni_bloqueado_por_intentos() then
    raise exception 'Hubo demasiados intentos. Esperá 15 minutos.';
  end if;
  select * into a from alumnos where dni = trim(p_dni);
  if not found then
    perform anotar_intento_fallido();
    return;
  end if;
  return query
    select m.nombre, m.profesor_id, m.descripcion, coalesce(m.precio_por_hora,p.precio_por_hora), m.bloques
    from materias m join profesores p on p.id=m.profesor_id
    where m.autorizados is null or (not a.bloqueado and a.id=any(m.autorizados))
    order by m.orden,m.nombre;
end;
$$;
revoke all on function catalogo_alumno(text) from public;
grant execute on function catalogo_alumno(text) to anon, authenticated;

create function horarios_alumno(p_dni text,p_materia text)
returns table(id uuid,fecha date,hora time,duracion_minutos integer,cupo_ocupado integer,cupo_maximo integer)
language sql security definer set search_path=public as $$
  select d.id,d.fecha,d.hora,d.duracion_minutos,d.cupo_ocupado,d.cupo_maximo
  from catalogo_alumno(p_dni) m join disponibilidad d
    on (m.bloques is null and not d.apartado) or d.id=any(m.bloques)
  where m.nombre=p_materia and d.fecha>=current_date-1
    and exists(select from alumnos a where a.dni=trim(p_dni) and not a.bloqueado)
    and not exists (
      select from reservas r join alumnos a on a.id=r.alumno_id
      join reserva_horarios rh on rh.reserva_id=r.id
      where a.dni=trim(p_dni) and rh.disponibilidad_id=d.id
        and r.estado in ('pendiente_pago','confirmado')
    )
  order by d.fecha,d.hora;
$$;
revoke all on function horarios_alumno(text,text) from public;
grant execute on function horarios_alumno(text,text) to anon,authenticated;

-- El llamador bloquea al alumno y la materia. Cada bloque se toma en orden
-- cronológico, antes de incrementar los contadores de toda la operación.
create function ocupar_bloques(ids uuid[], alumno uuid, permitidos uuid[], es_manual boolean)
returns integer language plpgsql set search_path = public as $$
declare
  h disponibilidad%rowtype;
  dia date;
  fin time;
  media boolean;
  cantidad integer := 0;
  minutos integer := 0;
begin
  if coalesce(cardinality(ids),0)=0 or
     (select count(distinct i) from unnest(ids) i) <> cardinality(ids) then
    raise exception 'Elegí horarios sin repetir.';
  end if;
  if permitidos is not null and not (ids <@ permitidos) then
    raise exception 'Horario no habilitado para la materia.';
  end if;
  for h in select * from disponibilidad where id=any(ids) order by fecha,hora for update loop
    if h.apartado <> (permitidos is not null) then
      raise exception 'Horario no habilitado para la materia.';
    end if;
    cantidad := cantidad+1;
    if dia is distinct from h.fecha then
      if es_manual and dia is not null then raise exception 'Elegí una sola fecha.'; end if;
      if h.duracion_minutos <> 60 then raise exception 'Cada día debe empezar con una hora completa.'; end if;
      if h.fecha+h.hora < (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')
          + (case when es_manual then interval '0 hours' else interval '3 hours' end) then
        raise exception 'Horario vencido o sin las 3 horas de anticipación para reservas online.';
      end if;
      dia := h.fecha;
    elsif media or h.hora <> fin then
      raise exception 'Elegí horarios seguidos con media hora solo al final de cada día.';
    end if;
    if h.cupo_ocupado >= h.cupo_maximo then
      raise exception 'Ya no queda lugar el % a las %.', h.fecha,h.hora;
    end if;
    if exists (
      select 1 from reservas r join reserva_horarios rh on rh.reserva_id=r.id
      join disponibilidad d on d.id=rh.disponibilidad_id
      where r.alumno_id=alumno and r.estado in ('pendiente_pago','confirmado')
        and (d.fecha+d.hora,make_interval(mins=>d.duracion_minutos))
            overlaps (h.fecha+h.hora,make_interval(mins=>h.duracion_minutos))
    ) then raise exception 'El alumno ya tiene una reserva en ese horario.'; end if;
    fin := h.hora + make_interval(mins=>h.duracion_minutos);
    media := h.duracion_minutos=30;
    minutos := minutos+h.duracion_minutos;
  end loop;
  if cantidad <> cardinality(ids) then raise exception 'Algún horario ya no existe.'; end if;
  update disponibilidad set cupo_ocupado=cupo_ocupado+1 where id=any(ids);
  return minutos;
end;
$$;
revoke all on function ocupar_bloques(uuid[],uuid,uuid[],boolean) from public,anon,authenticated;

-- Conservar la firma anterior para clientes de materias generales.
create or replace function crear_reserva_alumno(
  p_horarios uuid[],
  p_dni text,
  p_materia text,
  p_anio_cursando text,
  p_notas text,
  p_apuntes text[],
  p_comprobante_url text,
  p_monto numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_alumno record;
  v_profesor_id smallint;
  v_bloques uuid[];
  v_minutos integer := 0;
  v_precio numeric(10, 2);
  v_reserva_id uuid;
  v_apuntes text[];
  v_encontrados integer;
  v_bytes bigint;
begin
  if dni_bloqueado_por_intentos() then
    raise exception 'Hubo demasiados intentos con DNIs que no están registrados. Esperá 15 minutos y probá de nuevo.';
  end if;

  if p_horarios is null or cardinality(p_horarios) = 0 then
    raise exception 'Elegí al menos un horario.';
  end if;

  if (select count(distinct x) from unnest(p_horarios) as x) <> cardinality(p_horarios) then
    raise exception 'Hay un horario repetido.';
  end if;

  select id, nombre, apellido, telefono, bloqueado into v_alumno
  from alumnos
  where dni = trim(p_dni)
  for update;

  if not found then
    perform anotar_intento_fallido();
    return null;
  end if;

  if v_alumno.bloqueado then
    raise exception 'Ya no queda lugar en los horarios elegidos. Elegí otro horario.';
  end if;

  if exists (
    select 1 from reservas
    where alumno_id = v_alumno.id and estado = 'pendiente_pago'
  ) then
    raise exception 'Ya tenés una reserva esperando que el profesor la confirme. Cuando la confirme o la rechace vas a poder hacer otra.';
  end if;

  select m.profesor_id, coalesce(m.precio_por_hora, p.precio_por_hora), m.bloques
  into v_profesor_id, v_precio, v_bloques
  from materias m
  join profesores p on p.id = m.profesor_id
  where m.nombre = p_materia and (m.autorizados is null or
    (v_alumno.id=any(m.autorizados)))
  for share of m,p;

  if not found then
    raise exception 'La materia no es válida.';
  end if;

  if coalesce(trim(p_comprobante_url), '') = '' then
    raise exception 'Falta el comprobante.';
  end if;

  if not exists (
    select 1 from storage.objects
    where bucket_id = 'comprobantes' and name = p_comprobante_url
  ) then
    raise exception 'No se encontró el comprobante. Volvé a subirlo.';
  end if;

  if exists (select 1 from reservas where comprobante_url = p_comprobante_url) then
    raise exception 'Ese comprobante ya se usó en otra reserva.';
  end if;

  v_apuntes := coalesce(array_remove(p_apuntes, null), '{}');

  if cardinality(v_apuntes) > 0 then
    if (select count(distinct x) from unnest(v_apuntes) as x) <> cardinality(v_apuntes) then
      raise exception 'Hay un archivo de apuntes repetido.';
    end if;

    select count(*), coalesce(sum((metadata->>'size')::bigint), 0)
    into v_encontrados, v_bytes
    from storage.objects
    where bucket_id = 'apuntes' and name = any(v_apuntes);

    if v_encontrados <> cardinality(v_apuntes) then
      raise exception 'No se encontró alguno de los apuntes. Volvé a subirlos.';
    end if;

    if v_bytes > 3 * 1024 * 1024 then
      raise exception 'Los apuntes no pueden sumar más de 3 MB.';
    end if;

    if exists (select 1 from reservas where apuntes && v_apuntes) then
      raise exception 'Alguno de los apuntes ya se usó en otra reserva.';
    end if;
  end if;

  v_minutos := ocupar_bloques(p_horarios,v_alumno.id,v_bloques,false);
  if p_monto is not null and p_monto <> round(v_precio*v_minutos/60) then
    raise exception 'Cambió el importe. Consultá al profesor antes de volver a transferir.';
  end if;

  insert into reservas (
    alumno_id, profesor_id, nombre, apellido, telefono, materia,
    anio_cursando, notas, apuntes, comprobante_url, monto
  )
  values (
    v_alumno.id, v_profesor_id, v_alumno.nombre, v_alumno.apellido, v_alumno.telefono, p_materia,
    nullif(trim(p_anio_cursando), ''), nullif(trim(p_notas), ''),
    v_apuntes, trim(p_comprobante_url),
    round(v_precio * v_minutos / 60)
  )
  returning id into v_reserva_id;

  insert into reserva_horarios (reserva_id, disponibilidad_id)
  select v_reserva_id, unnest(p_horarios);

  return v_reserva_id;
end;
$$;

revoke all on function crear_reserva_alumno(uuid[], text, text, text, text, text[], text,numeric) from public;
grant execute on function crear_reserva_alumno(uuid[], text, text, text, text, text[], text,numeric) to anon,authenticated;

create or replace function crear_reserva(
  p_horarios uuid[], p_dni text, p_materia text, p_anio_cursando text,
  p_notas text, p_apuntes text[], p_comprobante_url text
) returns uuid language sql set search_path = public as $$
  select crear_reserva_alumno($1,$2,$3,$4,$5,$6,$7,null);
$$;

create function clase_manual(p_id uuid default null, p_alumno uuid default null,
  p_materia text default null, p_horarios uuid[] default null, p_cancelar boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  prof smallint := mi_profesor_id();
  a alumnos%rowtype;
  m materias%rowtype;
  r reservas%rowtype;
begin
  if prof is null then raise exception 'Sin permiso.'; end if;
  if p_id is not null then
    select * into r from reservas where id=p_id and manual and profesor_id=prof
      and estado='confirmado' and dada_en is null for update;
    if not found then raise exception 'La clase no se puede modificar.'; end if;
  end if;
  if p_cancelar is true and p_id is null then raise exception 'Falta la reserva.'; end if;
  if p_cancelar is not true then
    select * into a from alumnos where id=p_alumno and not bloqueado for update;
    if not found then raise exception 'Alumno no habilitado.'; end if;
    select * into m from materias where nombre=p_materia and profesor_id=prof
      and (autorizados is null or a.id=any(autorizados)) for share;
    if not found then raise exception 'Materia no habilitada.'; end if;
  end if;
  if p_id is not null then
    perform 1 from disponibilidad where id=any(p_horarios) or id in
      (select disponibilidad_id from reserva_horarios where reserva_id=p_id)
      order by fecha,hora for update;
    update disponibilidad set cupo_ocupado=cupo_ocupado-1 where id in
      (select disponibilidad_id from reserva_horarios where reserva_id=p_id);
    if p_cancelar then
      update reservas set estado='cancelado',cancelado_en=now(),devolucion=false where id=p_id;
      return p_id;
    end if;
    delete from reserva_horarios where reserva_id=p_id;
  end if;

  perform ocupar_bloques(p_horarios,a.id,m.bloques,true);
  if p_id is null then
    insert into reservas(alumno_id,profesor_id,nombre,apellido,telefono,materia,manual,monto,estado)
    values(a.id,prof,a.nombre,a.apellido,a.telefono,m.nombre,true,0,'confirmado')
    returning id into p_id;
  else
    update reservas set alumno_id=a.id,nombre=a.nombre,apellido=a.apellido,
      telefono=a.telefono,materia=m.nombre where id=p_id;
  end if;
  insert into reserva_horarios(reserva_id,disponibilidad_id) select p_id,unnest(p_horarios);
  return p_id;
end;
$$;
revoke all on function clase_manual(uuid,uuid,text,uuid[],boolean) from public,anon;
grant execute on function clase_manual(uuid,uuid,text,uuid[],boolean) to authenticated;

create or replace function cambiar_estado_reserva(p_reserva_id uuid, p_accion text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reserva record;
  v_inicio timestamptz;
  v_devolucion boolean;
  clase record;
  parte numeric;
  repartido numeric := 0;
  nueva uuid;
begin
  select * into v_reserva
  from reservas
  where id = p_reserva_id and not manual
  for update;

  if not found or v_reserva.profesor_id is distinct from mi_profesor_id() then
    raise exception 'No se encontró la reserva.';
  end if;

  if p_accion = 'confirmar' then
    if v_reserva.estado <> 'pendiente_pago' then
      raise exception 'Solo se puede confirmar una reserva pendiente.';
    end if;
    -- Las diferencias de redondeo se distribuyen por acumulación.
    for clase in
      with dias as (
        select d.fecha,sum(d.duracion_minutos) minutos,array_agg(d.id) ids
        from reserva_horarios rh join disponibilidad d on d.id=rh.disponibilidad_id
        where rh.reserva_id=p_reserva_id group by d.fecha
      )
      select *,sum(minutos) over(order by fecha) acumulado,sum(minutos) over() total,
        max(fecha) over() ultima from dias order by fecha
    loop
      parte := round(v_reserva.monto * clase.acumulado / clase.total, 2) - repartido;
      if repartido=0 then
        update reservas set estado='confirmado',monto=parte,ultima_fecha_pago=clase.ultima
          where id=p_reserva_id;
      else
        insert into reservas(alumno_id,profesor_id,nombre,apellido,telefono,materia,
          anio_cursando,notas,apuntes,comprobante_url,monto,estado,creado_en,pago_origen,ultima_fecha_pago)
        values(v_reserva.alumno_id,v_reserva.profesor_id,v_reserva.nombre,v_reserva.apellido,
          v_reserva.telefono,v_reserva.materia,v_reserva.anio_cursando,v_reserva.notas,
          v_reserva.apuntes,v_reserva.comprobante_url,parte,'confirmado',v_reserva.creado_en,
          p_reserva_id,clase.ultima) returning id into nueva;
        update reserva_horarios set reserva_id=nueva
          where reserva_id=p_reserva_id and disponibilidad_id=any(clase.ids);
      end if;
      repartido := repartido+parte;
    end loop;
    return null;
  end if;

  if p_accion = 'rechazar' then
    if v_reserva.estado <> 'pendiente_pago' then
      raise exception 'Solo se puede rechazar una reserva pendiente.';
    end if;
    update reservas set estado = 'rechazado' where id = p_reserva_id;
  elsif p_accion = 'cancelar' then
    if v_reserva.estado <> 'confirmado' then
      raise exception 'Solo se puede cancelar una reserva confirmada.';
    end if;

    -- NUEVO EN 018: una clase marcada como dada ya pasó; cancelarla
    -- liberaría lugares de un horario viejo. Primero hay que desmarcarla.
    if v_reserva.dada_en is not null then
      raise exception 'Esta clase está marcada como dada: no se puede cancelar.';
    end if;

    select min((d.fecha + d.hora) at time zone 'America/Argentina/Buenos_Aires')
    into v_inicio
    from reserva_horarios rh
    join disponibilidad d on d.id = rh.disponibilidad_id
    where rh.reserva_id = p_reserva_id;

    v_devolucion := coalesce(v_inicio - now() > interval '24 hours', false);

    update reservas
    set estado = 'cancelado', cancelado_en = now(), devolucion = v_devolucion
    where id = p_reserva_id;
  else
    raise exception 'Acción no válida.';
  end if;

  update disponibilidad
  set cupo_ocupado = cupo_ocupado - 1
  where id in (select disponibilidad_id from reserva_horarios where reserva_id = p_reserva_id);

  return v_devolucion;
end;
$$;

revoke execute on function cambiar_estado_reserva(uuid, text) from public;
grant execute on function cambiar_estado_reserva(uuid, text) to authenticated;


create or replace function avisar_reserva_nueva()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text;
  v_clases text;
  v_vence text;

  v_texto text;
begin
  if new.estado <> 'pendiente_pago' then return null; end if;
  -- BEGIN ... EXCEPTION: si falla el aviso, la reserva se guarda igual.
  begin
    select valor into v_url from ajustes where clave = 'url_panel';

    select string_agg(to_char(fecha,'DD/MM') || ', ' || to_char(desde,'HH24:MI') ||
        ' a ' || to_char(hasta,'HH24:MI'), chr(10) order by fecha) into v_clases
    from (
      select d.fecha,min(d.hora) desde,max(d.hora+make_interval(mins=>d.duracion_minutos)) hasta
      from reserva_horarios rh join disponibilidad d on d.id=rh.disponibilidad_id
      where rh.reserva_id=new.id group by d.fecha
    ) dias;

    -- Los mismos 30 minutos que vencer_reservas_pendientes (016).
    v_vence := to_char(
      (new.creado_en + interval '30 minutes') at time zone 'America/Argentina/Buenos_Aires',
      'HH24:MI'
    );

    v_texto :=
      'Nueva reserva para confirmar' || chr(10) || chr(10) ||
      'Alumno: ' || new.nombre || ' ' || new.apellido || chr(10) ||
      'Materia: ' || new.materia || chr(10) ||
      'Clase: ' || coalesce(v_clases,'?') || chr(10) ||
      'Monto: $' || coalesce(replace(to_char(new.monto, 'FM999,999,990'), ',', '.'), '?') || chr(10) || chr(10) ||
      'Revisá que la plata haya llegado y confirmá antes de las ' || v_vence ||
      ' (si no, la reserva vence sola).' ||
      coalesce(chr(10) || chr(10) || 'Panel: ' || v_url, '');

    -- PERFORM: llama a la función y descarta lo que devuelve.
    perform enviar_telegram(new.profesor_id, v_texto);
  exception when others then
    raise warning 'No se pudo mandar el aviso de Telegram: %', sqlerrm;
  end;

  return null;
end;
$$;

create or replace function reservas_para_limpiar()
returns table (reserva_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select r.id
  from reservas r
  left join reserva_horarios rh on rh.reserva_id = r.id
  left join disponibilidad d on d.id = rh.disponibilidad_id
  where r.archivos_borrados_en is null
    -- Las pendientes nunca (igual vencen a los 30 minutos).
    and r.estado <> 'pendiente_pago'
    -- Una vencida que todavía no se devolvió se guarda hasta devolverla.
    and not (r.vencida and r.devuelto_en is null)
  group by r.id
  having coalesce(r.ultima_fecha_pago,max(d.fecha), max(r.creado_en)::date)
    < (now() at time zone 'America/Argentina/Buenos_Aires')::date - 30;
    -- max(r.creado_en): dentro de un grupo hay que usar una función de
    -- grupo (max) aunque todas las filas tengan el mismo valor.
$$;
-- Solo se publica una señal de cambio. La consulta de horarios vuelve
-- a aplicar los permisos del DNI, sin publicar reservas ni datos privados.
create table aviso_cupos(id boolean primary key check(id), revision uuid not null);
insert into aviso_cupos values(true,gen_random_uuid());
alter table aviso_cupos enable row level security;
revoke all on aviso_cupos from public,anon,authenticated;
grant select on aviso_cupos to anon,authenticated;
create policy "Consultar revisión" on aviso_cupos for select to anon,authenticated using(true);

create function notificar_cupos() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  update aviso_cupos set revision=gen_random_uuid();
  return null;
end;
$$;
revoke all on function notificar_cupos() from public,anon,authenticated;
create trigger notificar_cupos after update of cupo_ocupado,cupo_maximo,apartado or insert or delete
  on disponibilidad for each statement execute function notificar_cupos();
do $$
begin
  if exists(select from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table aviso_cupos;
  end if;
end;
$$;

-- La baja normal de un bloque sin reservas tampoco deja referencias
-- a fechas inexistentes dentro de una configuración personalizada.
create function retirar_bloque() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if old.apartado then
    update materias set bloques=array_remove(bloques,old.id) where old.id=any(bloques);
  end if;
  return null;
end;
$$;
revoke all on function retirar_bloque() from public,anon,authenticated;
create trigger retirar_bloque after delete on disponibilidad for each row execute function retirar_bloque();

commit;
