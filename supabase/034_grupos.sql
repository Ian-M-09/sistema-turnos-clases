-- 034: paquetes por materia. Aplicar una vez después de 033.
begin;

-- El arreglo vacío impide reservar un paquete por las rutas por hora de 032.
alter table materias add column precio_paquete numeric(10,2),
  add constraint tarifa_paquete check (precio_paquete is null or
    (precio_paquete>0 and precio_paquete=trunc(precio_paquete) and precio_por_hora is null
     and bloques is not distinct from '{}'::uuid[]));

create table grupos (
  id uuid primary key default gen_random_uuid(),
  materia text not null references materias(nombre),
  nombre text not null check(length(trim(nombre)) between 1 and 80),
  autorizados uuid[],
  cupo integer not null check(cupo>0),
  virtual boolean not null,
  enlace text,
  revision uuid not null default gen_random_uuid(),
  unique(materia,nombre),
  check ((virtual and enlace is not null and enlace ~ '^https://[^[:space:]]+$' and length(enlace)<=1000)
         or (not virtual and enlace is null))
);
alter table grupos enable row level security;
revoke all on grupos from public,anon,authenticated;
grant select on grupos to authenticated;
create policy "Profesor consulta sus grupos" on grupos for select to authenticated
  using (exists(select from materias m where m.nombre=grupos.materia and m.profesor_id=mi_profesor_id()));

create function proteger_tarifa_grupo() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if new.precio_paquete is null and exists(select from grupos where materia=old.nombre) then
    raise exception 'Primero eliminá los grupos de la materia.';
  end if;
  return new;
end;
$$;
revoke all on function proteger_tarifa_grupo() from public,anon,authenticated;
create trigger proteger_tarifa before update of precio_paquete on materias
  for each row execute function proteger_tarifa_grupo();

-- Cada encuentro es un intervalo completo. Se mantienen las restricciones de
-- duración y unicidad de los bloques ordinarios. Los dos canales pueden coincidir.
alter table disponibilidad add column grupo_id uuid references grupos(id),
  drop constraint disponibilidad_fecha_hora_key,
  drop constraint disponibilidad_duracion_minutos_check,
  add constraint duracion_segun_tipo check (
    (grupo_id is null and duracion_minutos in (30,60)) or
    (grupo_id is not null and apartado and duracion_minutos>=60 and duracion_minutos%30=0
      and hora+make_interval(mins=>duracion_minutos)>hora and duracion_minutos<1440
      and extract(minute from hora) in (0,30) and extract(second from hora)=0)
  );
create unique index inicio_general on disponibilidad(fecha,hora) where grupo_id is null;
create unique index encuentro_diario on disponibilidad(grupo_id,fecha) where grupo_id is not null;
alter table reservas add column grupo_id uuid references grupos(id);
create index inscriptos_grupo on reservas(grupo_id,alumno_id) where grupo_id is not null;
create index if not exists horarios_por_bloque on reserva_horarios(disponibilidad_id);
alter policy "Agenda de profesores" on disponibilidad using (
  mi_profesor_id() is not null and (grupo_id is null or exists(select from grupos g where g.id=grupo_id))
);

-- No se exponen datos de alumnos ni enlaces en el catálogo público.
create function catalogo_reservas(p_dni text)
returns table(nombre text,profesor_id smallint,descripcion text,precio_por_hora numeric,precio_paquete numeric)
language sql security definer set search_path=public as $$
  select c.nombre,c.profesor_id,c.descripcion,c.precio_por_hora,m.precio_paquete
  from catalogo_alumno(p_dni) c join materias m on m.nombre=c.nombre
  order by m.orden,m.nombre;
$$;
revoke all on function catalogo_reservas(text) from public;
grant execute on function catalogo_reservas(text) to anon,authenticated;

-- Comparación por intervalos semiabiertos, también si los inicios difieren.
create function se_pisan(a disponibilidad,b disponibilidad) returns boolean
language sql immutable set search_path=public as $$
  select a.fecha=b.fecha and (a.hora,make_interval(mins=>a.duracion_minutos))
    overlaps (b.hora,make_interval(mins=>b.duracion_minutos));
$$;
revoke all on function se_pisan(disponibilidad,disponibilidad) from public,anon,authenticated;

-- Se serializan los cambios de agenda por fecha, incluidas las altas de 011.
create function validar_encuentro() returns trigger
language plpgsql security definer set search_path=public as $$
declare
  es_virtual boolean := false;
  prof smallint;
begin
  perform pg_advisory_xact_lock(3401,new.fecha-date '2000-01-01');
  if new.grupo_id is not null then
    select g.virtual,m.profesor_id into es_virtual,prof
    from grupos g join materias m on m.nombre=g.materia where g.id=new.grupo_id;
  end if;
  if exists(
    select from disponibilidad d left join grupos g on g.id=d.grupo_id
    left join materias m on m.nombre=g.materia
    where d.id<>new.id and d.fecha=new.fecha and se_pisan(d,new)
      and (coalesce(g.virtual,false)=es_virtual or m.profesor_id=prof)
  ) then
    raise exception 'Hay otro horario en esa franja del %. Revisá también los horarios generales.',to_char(new.fecha,'DD/MM/YYYY');
  end if;
  if new.grupo_id is not null then
    perform 1 from disponibilidad d where d.fecha=new.fecha and d.id<>new.id and se_pisan(d,new) for update;
    if exists(
      select from disponibilidad d join reserva_horarios rh on rh.disponibilidad_id=d.id
      join reservas r on r.id=rh.reserva_id where d.id<>new.id and d.fecha=new.fecha
        and se_pisan(d,new) and r.estado in ('confirmado','pendiente_pago') and
        (r.profesor_id=prof or exists(
          select from reserva_horarios x join reservas y on y.id=x.reserva_id
          where x.disponibilidad_id=new.id and y.alumno_id=r.alumno_id
          and y.estado in ('confirmado','pendiente_pago')
        ))
    ) then raise exception 'Un alumno o el profesor ya tiene una clase en esa franja.'; end if;
  end if;
  return new;
end;
$$;
revoke all on function validar_encuentro() from public,anon,authenticated;
create trigger comprobar_encuentro before insert or update of fecha,hora,duracion_minutos on disponibilidad
  for each row execute function validar_encuentro();

-- Un profesor que dicta un grupo virtual no puede aceptar una reserva
-- presencial simultánea en la agenda general compartida.
create function profesor_en_grupo(h disponibilidad,prof smallint) returns boolean
language sql stable security definer set search_path=public as $$
  select exists(select from disponibilidad d join grupos g on g.id=d.grupo_id
    join materias m on m.nombre=g.materia
    where m.profesor_id=prof and d.fecha=h.fecha and se_pisan(h,d));
$$;
revoke all on function profesor_en_grupo(disponibilidad,smallint) from public,anon,authenticated;
create function comprobar_reserva_general() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if exists(select from disponibilidad d join reservas r on r.id=new.reserva_id
    where d.id=new.disponibilidad_id and
      (r.grupo_id is distinct from d.grupo_id or
       (d.grupo_id is null and profesor_en_grupo(d,r.profesor_id)))) then
    raise exception 'Horario no disponible para el profesor.';
  end if;
  return new;
end;
$$;
revoke all on function comprobar_reserva_general() from public,anon,authenticated;
create trigger validar_profesor before insert on reserva_horarios
  for each row execute function comprobar_reserva_general();


-- Las altas y ediciones completas son atómicas. Con reservas existentes,
-- se conserva cada id y se cambia la fecha desde reprogramar_encuentro.
create function guardar_grupo(p_materia text,p_nombre text,p_cupo integer,p_virtual boolean,
  p_enlace text,p_autorizados uuid[],p_clases jsonb,p_id uuid default null,p_revision uuid default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  g grupos%rowtype;
  m materias%rowtype;
  c record;
  inicio time;
  fin time;
begin
  select * into m from materias where nombre=p_materia and profesor_id=mi_profesor_id()
    and precio_paquete is not null for update;
  if not found then raise exception 'Materia no habilitada.'; end if;
  if p_autorizados is not null and (cardinality(p_autorizados)=0 or
    (select count(*) from alumnos where id=any(p_autorizados))<>cardinality(p_autorizados)
    or (m.autorizados is not null and not (p_autorizados <@ m.autorizados))) then
    raise exception 'Revisá los alumnos habilitados para esta materia.';
  end if;
  if p_id is null then
    if p_clases is null then raise exception 'Faltan las fechas.'; end if;
    insert into grupos(materia,nombre,cupo,virtual,enlace,autorizados)
    values(m.nombre,trim(p_nombre),p_cupo,p_virtual,trim(p_enlace),p_autorizados) returning id into p_id;
  else
    select * into g from grupos where id=p_id and materia=m.nombre and revision=p_revision for update;
    if not found then raise exception 'El grupo cambió. Actualizá la lista.'; end if;
    if p_clases is not null and exists(select from reservas where grupo_id=p_id) then
      raise exception 'Usá Reprogramar para trasladar las clases junto con los alumnos.';
    end if;
    if p_cupo < (select count(distinct alumno_id) from reservas where grupo_id=p_id
        and estado in ('pendiente_pago','confirmado')) then
      raise exception 'Hay más inscriptos que lugares.';
    end if;
    update grupos set nombre=trim(p_nombre),cupo=p_cupo,virtual=p_virtual,enlace=trim(p_enlace),
      autorizados=p_autorizados,revision=gen_random_uuid() where id=p_id;
    if p_clases is null then
      if g.virtual<>p_virtual then
        if exists(select from reservas where grupo_id=p_id and estado in ('confirmado','pendiente_pago')) then
          raise exception 'El grupo ya tiene inscriptos. No se puede cambiar la modalidad.';
        end if;
        update disponibilidad set hora=hora where grupo_id=p_id;
      end if;
      update disponibilidad set cupo_maximo=p_cupo where grupo_id=p_id;
      return p_id;
    end if;
    delete from disponibilidad where grupo_id=p_id;
  end if;
  if jsonb_typeof(p_clases)<>'array' or jsonb_array_length(p_clases)=0 then
    raise exception 'Seleccioná al menos una clase.';
  end if;
  for c in select * from jsonb_to_recordset(p_clases) as t(fecha date,desde time,hasta time) order by fecha loop
    inicio:=c.desde;
    fin:=c.hasta;
    if c.fecha+inicio <= (now() at time zone 'America/Argentina/Buenos_Aires')
       or fin-inicio<interval '1 hour' or extract(second from fin)<>0 or extract(minute from fin) not in (0,30) then
      raise exception 'Elegí clases futuras de al menos una hora, en punto o y media.';
    end if;
    insert into disponibilidad(fecha,hora,duracion_minutos,cupo_maximo,apartado,grupo_id)
      values(c.fecha,inicio,extract(epoch from fin-inicio)::integer/60,p_cupo,true,p_id);
  end loop;
  return p_id;
end;
$$;

create function eliminar_grupo(p_id uuid,p_revision uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
  perform 1 from grupos g join materias m on m.nombre=g.materia
    where g.id=p_id and g.revision=p_revision and m.profesor_id=mi_profesor_id() for update of g;
  if not found then raise exception 'Grupo no disponible.'; end if;
  if exists(select from reservas where grupo_id=p_id) then
    raise exception 'Este grupo tiene historial de reservas y no se puede eliminar.';
  end if;
  delete from disponibilidad where grupo_id=p_id;
  delete from grupos where id=p_id;
end;
$$;

create function reprogramar_encuentro(p_id uuid,p_revision uuid,p_fecha date,p_desde time,p_hasta time)
returns void language plpgsql security definer set search_path=public as $$
declare
  gid uuid;
  ahora timestamp := now() at time zone 'America/Argentina/Buenos_Aires';
begin
  select g.id into gid from grupos g join materias m on m.nombre=g.materia
    join disponibilidad d on d.grupo_id=g.id
    where d.id=p_id and g.revision=p_revision and m.profesor_id=mi_profesor_id()
    for update of g,d;
  if not found then raise exception 'El grupo cambió o no está disponible.'; end if;
  if p_fecha+p_desde<=ahora or p_hasta-p_desde<interval '1 hour'
     or extract(second from p_hasta)<>0 or extract(minute from p_hasta) not in (0,30) then
    raise exception 'Elegí una fecha futura y un intervalo válido.';
  end if;
  if exists(select from reserva_horarios rh join reservas r on r.id=rh.reserva_id
      where rh.disponibilidad_id=p_id and r.dada_en is not null) then
    raise exception 'La clase ya figura como dada.';
  end if;
  update disponibilidad set fecha=p_fecha,hora=p_desde,
    duracion_minutos=extract(epoch from p_hasta-p_desde)::integer/60,cupo_maximo=cupo_maximo where id=p_id;
  update grupos set revision=gen_random_uuid() where id=gid;
  update reservas set ultima_fecha_pago=greatest(ultima_fecha_pago,p_fecha)
    where grupo_id=gid and not manual;
end;
$$;

revoke all on function guardar_grupo(text,text,integer,boolean,text,uuid[],jsonb,uuid,uuid),
  eliminar_grupo(uuid,uuid),reprogramar_encuentro(uuid,uuid,date,time,time) from public,anon;
grant execute on function guardar_grupo(text,text,integer,boolean,text,uuid[],jsonb,uuid,uuid),
  eliminar_grupo(uuid,uuid),reprogramar_encuentro(uuid,uuid,date,time,time) to authenticated;

-- Clases futuras del paquete y cupo de inscripción. Una ausencia individual
-- no crea una vacante si el alumno sigue inscripto en otras fechas.
create function plazas_grupo(g grupos) returns integer language sql stable set search_path=public as $$
  select g.cupo-count(distinct r.alumno_id)::integer from reservas r
    where r.grupo_id=g.id and r.estado in ('pendiente_pago','confirmado');
$$;
revoke all on function plazas_grupo(grupos) from public,anon,authenticated;

create function grupos_alumno(p_dni text,p_materia text)
returns table(id uuid,nombre text,virtual boolean,revision uuid,ultimo boolean,inicio date,total_clases integer,clases jsonb)
language plpgsql security definer set search_path=public as $$
declare
  alumno uuid;
  ahora timestamp := now() at time zone 'America/Argentina/Buenos_Aires';
begin
  if verificar_alumno(p_dni) is null then return; end if;
  select a.id into alumno from alumnos a where a.dni=trim(p_dni) and not a.bloqueado;
  if alumno is null then return; end if;
  return query
    select g.id,g.nombre,g.virtual,g.revision,plazas_grupo(g)=1,
      (select min(x.fecha) from disponibilidad x where x.grupo_id=g.id),
      (select count(*)::integer from disponibilidad x where x.grupo_id=g.id),
      jsonb_agg(jsonb_build_object('id',d.id,'fecha',d.fecha,'hora',d.hora,'duracion_minutos',d.duracion_minutos)
        order by d.fecha)
    from grupos g join materias m on m.nombre=g.materia join disponibilidad d on d.grupo_id=g.id
    where m.nombre=p_materia and m.precio_paquete is not null and d.fecha+d.hora>ahora
      and (m.autorizados is null or alumno=any(m.autorizados))
      and (g.autorizados is null or alumno=any(g.autorizados))
      and plazas_grupo(g)>0
      and not exists(select from reservas r where r.alumno_id=alumno and r.grupo_id=g.id
        and r.estado in ('pendiente_pago','confirmado'))
      and not exists(
        select from reservas r join reserva_horarios rh on rh.reserva_id=r.id
        join disponibilidad x on x.id=rh.disponibilidad_id
        join disponibilidad y on y.grupo_id=g.id and y.fecha+y.hora>ahora and se_pisan(x,y)
        where r.alumno_id=alumno and r.estado in ('pendiente_pago','confirmado')
      )
    group by g.id
    having min(d.fecha+d.hora)>=ahora+interval '3 hours' and bool_and(d.cupo_ocupado<d.cupo_maximo)
    order by g.nombre;
end;
$$;
revoke all on function grupos_alumno(text,text) from public;
grant execute on function grupos_alumno(text,text) to anon,authenticated;


-- Una misma operación para pago online o inscripción administrativa.
-- El cliente envía la revisión y el calendario que vio, nunca el precio final
-- ni los encuentros que se van a guardar sin cotejarlos con la base.
create function inscribir_grupo(p_id uuid,p_revision uuid,p_horarios uuid[],
  p_alumno uuid default null,p_dni text default null,p_monto numeric default null,
  p_anio_cursando text default null,p_notas text default null,p_apuntes text[] default null,
  p_comprobante_url text default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  g grupos%rowtype;
  m materias%rowtype;
  a alumnos%rowtype;
  h disponibilidad%rowtype;
  ids uuid[] := '{}';
  ahora timestamp;
  rid uuid;
  bloque uuid;
  v_apuntes text[];
  v_encontrados integer;
  v_bytes bigint;
begin
  if p_alumno is not null then
    if mi_profesor_id() is null then raise exception 'Sin permiso.'; end if;
    select * into a from alumnos where id=p_alumno for update;
  else
    if verificar_alumno(p_dni) is null then return null; end if;
    select * into a from alumnos where dni=trim(p_dni) for update;
    if exists(select from reservas where alumno_id=a.id and estado='pendiente_pago') then
      raise exception 'Ya tenés una reserva pendiente de confirmación.';
    end if;
  end if;
  if a.id is null or a.bloqueado then raise exception 'Grupo no disponible.'; end if;
  select ma.* into m from materias ma join grupos gr on gr.materia=ma.nombre
    where gr.id=p_id and ma.precio_paquete is not null and (ma.autorizados is null or a.id=any(ma.autorizados))
    and (p_alumno is null or ma.profesor_id=mi_profesor_id()) for share of ma;
  if not found then raise exception 'Grupo no disponible.'; end if;
  select * into g from grupos where id=p_id and revision=p_revision and materia=m.nombre
    and (autorizados is null or a.id=any(autorizados)) for update;
  if not found then raise exception 'Grupo no disponible. Revisá el horario.'; end if;

  if p_alumno is null then
    if p_monto is distinct from m.precio_paquete then
      raise exception 'Cambió el importe del paquete. Consultá al profesor antes de transferir de nuevo.';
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
  end if;

  if plazas_grupo(g)<=0 or exists(select from reservas where grupo_id=g.id and alumno_id=a.id
    and estado in ('pendiente_pago','confirmado')) then raise exception 'Grupo completo o inscripción duplicada.'; end if;
  ahora := clock_timestamp() at time zone 'America/Argentina/Buenos_Aires';
  for h in select * from disponibilidad where grupo_id=g.id and fecha+hora>ahora order by fecha for update loop
    if p_alumno is null and h.fecha+h.hora < ahora+interval '3 hours' then
      raise exception 'La próxima clase requiere 3 horas de anticipación.';
    end if;
    if h.cupo_ocupado>=h.cupo_maximo then raise exception 'Ya no queda lugar en el grupo.'; end if;
    if exists(select from reservas r join reserva_horarios rh on rh.reserva_id=r.id
        join disponibilidad d on d.id=rh.disponibilidad_id
        where r.alumno_id=a.id and r.estado in ('pendiente_pago','confirmado') and se_pisan(d,h))
      then raise exception 'El alumno ya tiene una reserva en ese horario.'; end if;
    ids := array_append(ids,h.id);
  end loop;
  if cardinality(ids)=0 or ids is distinct from p_horarios then
    raise exception 'Cambió el horario del grupo. Volvé a elegir el paquete completo.';
  end if;
  update disponibilidad set cupo_ocupado=cupo_ocupado+1 where id=any(ids);
  if p_alumno is null then
    insert into reservas(alumno_id,profesor_id,nombre,apellido,telefono,materia,grupo_id,
      anio_cursando,notas,apuntes,comprobante_url,monto)
    values(a.id,m.profesor_id,a.nombre,a.apellido,a.telefono,m.nombre,g.id,
      nullif(trim(p_anio_cursando),''),nullif(trim(p_notas),''),v_apuntes,p_comprobante_url,m.precio_paquete)
    returning id into rid;
    insert into reserva_horarios(reserva_id,disponibilidad_id) select rid,unnest(ids);
  else
    foreach bloque in array ids loop
      insert into reservas(alumno_id,profesor_id,nombre,apellido,telefono,materia,grupo_id,manual,monto,estado)
      values(a.id,m.profesor_id,a.nombre,a.apellido,a.telefono,m.nombre,g.id,true,0,'confirmado') returning id into rid;
      insert into reserva_horarios(reserva_id,disponibilidad_id) values(rid,bloque);
    end loop;
  end if;
  return rid;
end;
$$;
revoke all on function inscribir_grupo(uuid,uuid,uuid[],uuid,text,numeric,text,text,text[],text) from public;
grant execute on function inscribir_grupo(uuid,uuid,uuid[],uuid,text,numeric,text,text,text[],text) to anon,authenticated;


-- Mantener separados los horarios generales, los grupos y sus modificaciones.


create or replace function cargar_horarios(p_fecha date, p_desde time, p_hasta time)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hora time := p_desde;      -- la hora del horario que se está armando
  v_duracion integer;          -- 60 o 30
  v_creados integer := 0;
  v_choque record;
begin

  if mi_profesor_id() is null then
    raise exception 'No tenés permiso para cargar horarios.';
  end if;

  if p_fecha is null or p_desde is null or p_hasta is null then
    raise exception 'Faltan el día o el horario.';
  end if;

  if p_fecha <= (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'Solo se pueden cargar horarios desde mañana en adelante.';
  end if;

  if p_hasta <= p_desde then
    raise exception 'El horario de fin tiene que ser después del de inicio.';
  end if;

  if extract(minute from p_desde) not in (0, 30) or extract(minute from p_hasta) not in (0, 30) then
    raise exception 'Los horarios tienen que ser en punto o y media (por ejemplo 14:00 o 14:30).';
  end if;

  if p_hasta - p_desde < interval '1 hour' then
    raise exception 'El rango tiene que ser de al menos 1 hora.';
  end if;

  while v_hora < p_hasta loop

    if p_hasta - v_hora >= interval '1 hour' then
      v_duracion := 60;
    else
      v_duracion := 30;
    end if;

    select hora, duracion_minutos into v_choque
    from disponibilidad
    where fecha = p_fecha and grupo_id is null
      and hora < v_hora + make_interval(mins => v_duracion)
      and v_hora < hora + make_interval(mins => duracion_minutos)
    limit 1;

    if found then
      if v_choque.hora <> v_hora or v_choque.duracion_minutos <> v_duracion then
        raise exception 'El % a las % se pisa con un horario que ya estaba cargado (%).',
          to_char(p_fecha, 'DD/MM'), to_char(v_hora, 'HH24:MI'), to_char(v_choque.hora, 'HH24:MI');
      end if;
    else

      insert into disponibilidad (fecha, hora, duracion_minutos)
      values (p_fecha, v_hora, v_duracion);
      v_creados := v_creados + 1;
    end if;

    v_hora := v_hora + make_interval(mins => v_duracion);
  end loop;

  return v_creados;
end;
$$;

revoke execute on function cargar_horarios(date, time, time) from public;
grant execute on function cargar_horarios(date, time, time) to authenticated;

create or replace function dar_de_baja_horario(p_id uuid)
returns void

language plpgsql
security definer
set search_path = public
as $$
begin
  if mi_profesor_id() is null then
    raise exception 'No tenés permiso para dar de baja horarios.';
  end if;

  perform 1 from disponibilidad where id = p_id and grupo_id is null for update;
  if not found then
    raise exception 'Ese horario ya no existe.';
  end if;

  if exists (
    select 1
    from reserva_horarios rh
    join reservas r on r.id = rh.reserva_id

    where rh.disponibilidad_id = p_id
      and r.estado in ('pendiente_pago', 'confirmado')
  ) then
    raise exception 'Este horario tiene reservas: no se puede dar de baja.';
  end if;

  delete from reserva_horarios where disponibilidad_id = p_id;
  delete from disponibilidad where id = p_id;
end;
$$;

revoke execute on function dar_de_baja_horario(uuid) from public;
grant execute on function dar_de_baja_horario(uuid) to authenticated;

create or replace function horarios_alumno(p_dni text,p_materia text)
returns table(id uuid,fecha date,hora time,duracion_minutos integer,cupo_ocupado integer,cupo_maximo integer)
language sql security definer set search_path=public as $$
  select d.id,d.fecha,d.hora,d.duracion_minutos,d.cupo_ocupado,d.cupo_maximo
  from catalogo_alumno(p_dni) m join disponibilidad d
    on (m.bloques is null and not d.apartado) or d.id=any(m.bloques)
  where d.grupo_id is null and not profesor_en_grupo(d,m.profesor_id) and m.nombre=p_materia and d.fecha>=current_date-1
    and exists(select from alumnos a where a.dni=trim(p_dni) and not a.bloqueado)
    and not exists (
      select from reservas r join alumnos a on a.id=r.alumno_id
      join reserva_horarios rh on rh.reserva_id=r.id
      where a.dni=trim(p_dni) and rh.disponibilidad_id=d.id
        and r.estado in ('pendiente_pago','confirmado')
    )
  order by d.fecha,d.hora;
$$;

-- Las clases manuales de un grupo se pueden cancelar individualmente,
-- pero las fechas se modifican solo desde la agenda del grupo.
create or replace function clase_manual(p_id uuid default null, p_alumno uuid default null,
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
    select * into r from reservas where id=p_id and manual and profesor_id=prof and (grupo_id is null or p_cancelar is true)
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

-- Confirmación única y cancelación por encuentro sin devolución en paquetes.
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
          anio_cursando,notas,apuntes,comprobante_url,monto,estado,creado_en,pago_origen,ultima_fecha_pago,grupo_id)
        values(v_reserva.alumno_id,v_reserva.profesor_id,v_reserva.nombre,v_reserva.apellido,
          v_reserva.telefono,v_reserva.materia,v_reserva.anio_cursando,v_reserva.notas,
          v_reserva.apuntes,v_reserva.comprobante_url,parte,'confirmado',v_reserva.creado_en,
          p_reserva_id,clase.ultima,v_reserva.grupo_id) returning id into nueva;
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

    v_devolucion := v_reserva.grupo_id is null and coalesce(v_inicio - now() > interval '24 hours', false);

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
commit;
