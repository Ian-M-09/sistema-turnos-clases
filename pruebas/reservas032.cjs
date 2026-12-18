// Solo PostgreSQL en memoria. No usa .env ni conexiones externas.
const { PGlite } = require("@electric-sql/pglite");
const { readFileSync, readdirSync } = require("node:fs");
const assert = require("node:assert/strict");

async function probar() {
    const db = new PGlite();
    const ejecutar = sql => db.exec(sql);
    const valor = async sql => Object.values((await db.query(sql)).rows[0])[0];
    await ejecutar(`
        create role anon; create role authenticated; create role service_role;
        create schema auth; create table auth.users(id uuid primary key);
        create function auth.uid() returns uuid language sql as $$
          select nullif(current_setting('prueba.usuario',true),'')::uuid $$;
        create schema storage;
        create table storage.objects(bucket_id text,name text,metadata jsonb,created_at timestamptz);
        create policy "anon sube comprobantes" on storage.objects for insert with check(true);
        create policy "anon sube apuntes" on storage.objects for insert with check(true);
    `);
    for (const n of [1,2,3,4,8,9,10,11,12,13,14,15,16,17,18,21,23,24,27,30,32,33,34]) {
        const archivo = readdirSync("supabase").find(f => Number(f.slice(0,3)) === n);
        let sql = readFileSync("supabase/" + archivo, "utf8");
        if (n === 16) sql = sql.split("create extension")[0];
        if (n === 18) sql = sql.replace("create extension if not exists pg_net;", "");
        try { await ejecutar(sql); }
        catch (e) { console.error(archivo,sql.slice(e.position-70,Number(e.position)+70)); throw e; }
    }
    // PGlite no carga safeupdate. Verificar también el predicado de la función instalada.
    const aviso = () => valor("select revision from aviso_cupos where id=true");
    assert.match(await valor("select pg_get_functiondef('notificar_cupos()'::regprocedure)"),
        /update public\.aviso_cupos[^;]*where id\s*=\s*true/i);
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    await ejecutar(`
        insert into auth.users values ('${a}'),('${b}');
        insert into usuarios_profesores values ('${a}',1),('${b}',2);
        set prueba.usuario='${a}';
        insert into alumnos(id,dni,nombre,apellido,telefono) values
          ('${a}','11111111','A','Prueba','1111111111'),('${b}','22222222','B','Prueba','2222222222');
        insert into disponibilidad(fecha,hora,cupo_maximo)
          select current_date+i,'10:00',1 from generate_series(2,5) i;
        grant select on disponibilidad, materias to authenticated;
        set role authenticated;
    `);
    const antesDeApartar = await aviso();
    await ejecutar(`
        insert into materias(nombre,profesor_id,orden,precio_por_hora,autorizados,bloques)
          values ('Privada',1,100,123,array['${a}']::uuid[],(select array_agg(id) from disponibilidad where fecha<current_date+4)),
                 ('Comun',1,101,null,null,null) returning nombre,autorizados,bloques;
    `);
    assert.notEqual(await aviso(), antesDeApartar);
    await ejecutar(`
        reset role;
        insert into storage.objects(bucket_id,name) values ('comprobantes','test'),('comprobantes','otro');
        grant select on materias,disponibilidad to anon;
        set role anon;
    `);
    assert.equal(await valor("select count(*)::int from materias where nombre='Privada'"),0);
    assert.equal(await valor("select count(*)::int from disponibilidad"),2);
    assert.equal(await valor("select count(*)::int from horarios_alumno('22222222','Privada')"),0);
    const ids = "(select array_agg(id order by fecha) from horarios_alumno('11111111','Privada'))";
    const pago = (dni, materia, monto) => `select crear_reserva_alumno(${ids},'${dni}','${materia}',null,null,'{}','test',${monto})`;
    await assert.rejects(ejecutar("select clase_manual()"),/permission denied/);
    await assert.rejects(ejecutar(pago("22222222","Privada",246)),/válida/);
    await assert.rejects(ejecutar(pago("11111111","Comun",246)),/habilitado/);
    await assert.rejects(ejecutar(pago("11111111","Privada",300)),/importe/);
    const id = await valor(pago("11111111","Privada",246));
    await ejecutar("reset role");
    assert.equal(await valor("select sum(cupo_ocupado)::int from disponibilidad"),2);
    await ejecutar(`select cambiar_estado_reserva('${id}','confirmar')`);
    assert.equal(await valor("select count(*)::int from reservas where monto=123 and estado='confirmado'"),2);
    await ejecutar(`select cambiar_estado_reserva('${id}','cancelar')`);
    assert.equal(await valor("select sum(cupo_ocupado)::int from disponibilidad"),1);
    const dia = n => `array(select id from disponibilidad where fecha=current_date+${n})`;
    await ejecutar("set role authenticated");
    const antesDeReservar = await aviso();
    const manual = await valor(`select clase_manual(null,'${b}','Comun',${dia(5)})`);
    assert.notEqual(await aviso(), antesDeReservar);
    await ejecutar("reset role");
    await assert.rejects(ejecutar(`select crear_reserva(${dia(4)}||${dia(5)},'11111111','Comun',null,null,'{}','otro')`),/lugar/);
    assert.equal(await valor("select cupo_ocupado from disponibilidad where fecha=current_date+4"),0);
    await ejecutar(`select clase_manual('${manual}','${b}','Comun',${dia(4)})`);
    await assert.rejects(ejecutar(`select clase_manual('${manual}','${b}','Privada',${dia(2)})`),/habilitada/);
    await ejecutar(`set prueba.usuario='${b}'`);
    await assert.rejects(ejecutar(`select clase_manual('${manual}',p_cancelar=>true)`),/modificar/);
    await ejecutar(`set prueba.usuario='${a}'; select clase_manual('${manual}',p_cancelar=>true)`);
    assert.equal(await valor("select sum(cupo_ocupado)::int from disponibilidad"),1);
    // Caso de cinco horas, tarifa general y dos devoluciones independientes.
    await ejecutar(`
        insert into disponibilidad(fecha,hora,cupo_maximo)
          values(current_date+4,'11:00',3),(current_date+5,'11:00',3),(current_date+6,'16:00',3);
        update disponibilidad set cupo_maximo=3 where fecha>=current_date+4;
        insert into storage.objects(bucket_id,name) values ('comprobantes','cinco'),('comprobantes','simple');
    `);
    const cinco = await valor(`select crear_reserva_alumno(
        array(select id from disponibilidad where fecha>=current_date+4),
        '22222222','Comun',null,null,'{}','cinco',75000)`);
    assert.equal(await valor("select count(*)::int from reservas where estado='pendiente_pago'"),1);
    await ejecutar(`select cambiar_estado_reserva('${cinco}','confirmar')`);
    assert.equal(await valor("select sum(monto)::int from reservas where comprobante_url='cinco'"),75000);
    assert.equal(await valor("select count(*)::int from reservas where comprobante_url='cinco'"),3);
    await assert.rejects(ejecutar(`select clase_manual(null,'${b}','Comun',${dia(6)})`),/ya tiene/);
    assert.equal(await valor(`select cambiar_estado_reserva('${cinco}','cancelar')`),true);
    const simple = await valor(`select crear_reserva(${dia(4)},'11111111','Comun',null,null,'{}','simple')`);
    await ejecutar(`update reservas set creado_en=now()-interval '31 minutes' where id='${simple}'`);
    assert.equal(await valor("select vencer_reservas_pendientes()"),1);
    assert.equal(await valor("select sum(cupo_ocupado)::int from disponibilidad where fecha=current_date+4"),0);
    await ejecutar(`insert into materias(nombre,profesor_id,orden,autorizados) values
        ('Solo',1,102,array['${a}']::uuid[]);
        insert into materias(nombre,profesor_id,orden,bloques) values ('Horario',1,103,${dia(4)});`);
    assert.equal(await valor("select count(*)::int from horarios_alumno('22222222','Horario')"),2);
    assert.equal(await valor("select count(*)::int from horarios_alumno('22222222','Solo')"),0);
    assert.equal(await valor("select count(*)::int from horarios_alumno('11111111','Solo')"),3);
    await assert.rejects(ejecutar(`update materias set bloques=${dia(4)} where nombre='Solo'`),/apartado/);
    await ejecutar("delete from materias where nombre='Horario'");
    assert.equal(await valor("select count(*)::int from horarios_alumno('11111111','Solo')"),5);
    // 034: grupos, simultaneidad entre modalidades y pago por paquete.
    await ejecutar(`
        insert into materias(nombre,profesor_id,orden,precio_paquete,bloques)
        values ('Intensivo',1,110,80000,'{}'),('Otro',2,110,50000,'{}');
        insert into storage.objects(bucket_id,name) values ('comprobantes','promo');
        grant select on reservas,reserva_horarios to authenticated;
        set role authenticated;
    `);
    const fechas = "jsonb_build_array(jsonb_build_object('fecha',current_date+10,'desde','10:00','hasta','12:00'),jsonb_build_object('fecha',current_date+12,'desde','10:00','hasta','12:00'))";
    const crear = (materia,nombre,virtual,lista="null") =>
        `select guardar_grupo('${materia}','${nombre}',2,${virtual},${virtual ? "'https://meet.example/a'" : "null"},${lista},${fechas})`;
    const ga = await valor(crear("Intensivo","A",true,`array['${a}']::uuid[]`));
    await assert.rejects(ejecutar(crear("Intensivo","B",false)),/otro horario/);
    await ejecutar(`set prueba.usuario='${b}'`);
    assert.equal(await valor("select count(*)::int from grupos"),0);
    await assert.rejects(ejecutar(crear("Otro","B",true)),/otro horario/);
    const gb = await valor(crear("Otro","B",false));
    const version = g => valor(`select revision from grupos where id='${g}'`);
    const bloques = g => `array(select id from disponibilidad where grupo_id='${g}' order by fecha)`;
    const vb = await version(gb);
    await ejecutar(`set prueba.usuario='${a}'`);
    const va = await version(ga);
    const idsGrupo = await valor(`select ${bloques(ga)}`);
    const lista = `array['${idsGrupo.join("','")}']::uuid[]`;
    const inscribir = (ids,importe) => `select inscribir_grupo('${ga}','${va}',${ids},null,'11111111',${importe},null,null,'{}','promo')`;
    await ejecutar("reset role; set role anon");
    await assert.rejects(ejecutar("select enlace from grupos"),/permission denied/);
    assert.equal(await valor("select count(*)::int from grupos_alumno('22222222','Intensivo')"),0);
    assert.equal(await valor("select jsonb_array_length(clases) from grupos_alumno('11111111','Intensivo')"),2);
    await assert.rejects(ejecutar(inscribir(lista,1)),/importe/);
    await assert.rejects(ejecutar(inscribir(`array['${idsGrupo[0]}']::uuid[]`,80000)),/completo/);
    await assert.rejects(ejecutar(`select crear_reserva(${lista},'11111111','Intensivo',null,null,'{}','promo')`),/habilitado/);
    const pagoGrupo = await valor(inscribir(lista,80000));
    await ejecutar(`reset role; set role authenticated; select cambiar_estado_reserva('${pagoGrupo}','confirmar')`);
    assert.equal(await valor(`select sum(monto)::int from reservas where grupo_id='${ga}'`),80000);
    assert.equal(await valor(`select count(*)::int from reservas where grupo_id='${ga}'`),2);
    await ejecutar(`set prueba.usuario='${b}'`);
    const alta = alumno => `select inscribir_grupo('${gb}','${vb}',${bloques(gb)},'${alumno}')`;
    await assert.rejects(ejecutar(alta(a)),/ya tiene/);
    await ejecutar(alta(b));
    assert.equal(await valor(`select count(*)::int from reservas where grupo_id='${gb}' and manual and monto=0`),2);
    const mover = `select reprogramar_encuentro('${idsGrupo[0]}','${va}',current_date+11,'14:00','16:30')`;
    await assert.rejects(ejecutar(mover),/disponible/);
    await ejecutar(`set prueba.usuario='${a}'; ${mover}`);
    assert.equal(await valor(`select duracion_minutos from disponibilidad where id='${idsGrupo[0]}' and cupo_ocupado=1`),150);
    assert.equal(await valor(`select cambiar_estado_reserva('${pagoGrupo}','cancelar')`),false);
    assert.equal(await valor(`select cupo_ocupado from disponibilidad where id='${idsGrupo[0]}'`),0);
    // Simular el transcurso del tiempo manteniendo el mismo grupo.
    await ejecutar(`reset role; insert into storage.objects(bucket_id,name) values ('comprobantes','tarde');
        update disponibilidad set fecha=current_date-1 where id='${idsGrupo[0]}';
        set role authenticated;`);
    const revisionNueva = await version(ga);
    assert.notEqual(revisionNueva,va);
    await ejecutar(`update materias set descripcion='Curso' where nombre='Intensivo';
        select guardar_grupo('Intensivo','A',2,true,'https://meet.example/a',null,null,'${ga}','${revisionNueva}');`);
    const versionFinal = await version(ga);
    await ejecutar("reset role; set role anon");
    // El segundo alumno todavía tiene una clase presencial a esa hora.
    assert.equal(await valor("select count(*)::int from grupos_alumno('22222222','Intensivo')"),0);
    await ejecutar(`reset role; set role authenticated; set prueba.usuario='${b}';
        select clase_manual(p_id=>r.id,p_cancelar=>true) from reservas r
        join reserva_horarios rh on rh.reserva_id=r.id join disponibilidad d on d.id=rh.disponibilidad_id
        where r.grupo_id='${gb}' and d.fecha=current_date+12;
        reset role; set role anon;`);
    const tarde = await valor("select clases from grupos_alumno('22222222','Intensivo')");
    assert.equal(tarde.length,1);
    const inscripcionTardia = importe => `select inscribir_grupo('${ga}','${versionFinal}',
        array['${tarde[0].id}']::uuid[],null,'22222222',${importe},null,null,'{}','tarde')`;
    await assert.rejects(ejecutar(inscripcionTardia(40000)),/importe/);
    const tardeId = await valor(inscripcionTardia(80000));
    await ejecutar("reset role");
    assert.equal(await valor(`select monto::int from reservas where id='${tardeId}'`),80000);
    assert.equal(await valor(`select count(*)::int from reserva_horarios where reserva_id='${tardeId}'`),1);
    assert.equal(await valor("select count(*)::int from grupos_alumno('22222222','Intensivo')"),0);
    await db.close();
    console.log("OK 032–034");
}
probar().catch(e => { console.error(e.message,e.where,e.detail); process.exitCode=1; });
