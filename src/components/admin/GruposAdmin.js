"use client";

import { useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatearDiaConNombre, horaFin } from "@/lib/fechas";
import { linkWhatsApp, mensajeConfirmada } from "@/lib/whatsapp";
import FormularioGrupo, { intervalo, IntervaloGrupo } from "./FormularioGrupo";

function describir(h) {
    return formatearDiaConNombre(h.fecha) + " · " + h.hora.slice(0,5) + " a " + horaFin(h.hora, h.duracion_minutos);
}

function FichaGrupo({ grupo, alumnos, editar, ejecutar, ocupado, hoy, ahora }) {
    const [cambio, setCambio] = useState(null);
    const [alumno, setAlumno] = useState("");
    const activas = grupo.reservas.filter(r => ["confirmado","pendiente_pago"].includes(r.estado));
    const inscriptos = [...new Map(activas.map(r => [r.alumno_id,r])).values()];
    const disponibles = alumnos.filter(a => !a.bloqueado &&
        (!grupo.autorizados || grupo.autorizados.includes(a.id)) && !inscriptos.some(r => r.alumno_id === a.id));
    const futuras = grupo.disponibilidad.filter(h => new Date(h.fecha+"T"+h.hora+"-03:00").getTime() > ahora);
    const comunes = { p_id: grupo.id, p_revision: grupo.revision };
    const libres = grupo.cupo - inscriptos.length;

    function confirmar(r) {
        const resumen = futuras.filter(h => activas.some(x => x.alumno_id === r.alumno_id &&
            x.reserva_horarios.some(rh => rh.disponibilidad_id === h.id))).map(describir).join("\n");
        return linkWhatsApp(r.telefono, mensajeConfirmada({
            nombre: r.nombre, grupo, materia: grupo.materia, resumen,
        }));
    }

    return <article className="text-sm border border-borde rounded-lg p-3 flex flex-col gap-3">
        <h4 className="font-bold">{grupo.nombre} · {grupo.virtual ? "Virtual" : "Presencial"}</h4>
        <p>{inscriptos.length} de {grupo.cupo} inscriptos · {libres} lugares restantes</p>
        <div className="flex gap-4">
            <button className="underline" disabled={ocupado} onClick={() => editar(grupo)}>Editar grupo</button>
            {!grupo.reservas.length && <button className="underline" disabled={ocupado} onClick={() => {
                if (window.confirm("¿Eliminar el grupo y liberar sus fechas?")) ejecutar("eliminar_grupo", comunes);
            }}>Eliminar grupo</button>}
        </div>
        <details>
            <summary className="cursor-pointer font-medium">Alumnos inscriptos ({inscriptos.length})</summary>
            <ul>{inscriptos.map(r => <li key={r.id} className="py-1">
                {r.apellido}, {r.nombre} · {r.manual ? "Manual" : r.estado === "confirmado" ? "Confirmado" : "Pendiente"}
                {r.estado === "confirmado" && futuras.some(h => activas.some(x => x.alumno_id === r.alumno_id &&
                    x.reserva_horarios.some(rh => rh.disponibilidad_id === h.id))) && <a className="underline ml-2"
                    target="_blank" rel="noopener noreferrer" href={confirmar(r)}>WhatsApp</a>}
            </li>)}</ul>
        </details>
        {futuras.length > 0 && libres > 0 && <div className="flex flex-col gap-2">
            <label>Inscripción manual
                <select className="block w-full bg-superficie border border-borde rounded-lg p-2"
                    value={alumno} onChange={e => setAlumno(e.target.value)}>
                    <option value="">Elegí un alumno</option>
                    {disponibles.map(a => <option key={a.id} value={a.id}>{a.texto}</option>)}
                </select>
            </label>
            <button className="vidrio py-2" disabled={ocupado || !alumno} onClick={() =>
                ejecutar("inscribir_grupo", { ...comunes, p_alumno: alumno, p_horarios: futuras.map(h => h.id) })}>
                Inscribir sin cobro · {futuras.length} clases restantes
            </button>
        </div>}
        <p className="font-medium">Clases programadas</p>
        <ul className="max-h-60 overflow-auto">{grupo.disponibilidad.map(h => <li key={h.id} className="py-1">
            {describir(h)} · {h.cupo_ocupado}/{h.cupo_maximo}
            <button className="underline ml-2" onClick={() => setCambio({ ...intervalo(h), id: h.id })}>Reprogramar</button>
        </li>)}</ul>
        {cambio && <form className="flex flex-col gap-2" onSubmit={e => {
            e.preventDefault();
            ejecutar("reprogramar_encuentro", {
                p_id: cambio.id, p_revision: grupo.revision, p_fecha: cambio.fecha,
                p_desde: cambio.desde, p_hasta: cambio.hasta,
            });
        }}>
            <IntervaloGrupo valor={cambio} cambiar={setCambio} hoy={hoy} />
            <p>Se trasladarán todas las reservas de esa clase. Avisá a los alumnos por WhatsApp.</p>
            <button className="vidrio py-2" disabled={ocupado}>Reprogramar para todos</button>
            <button type="button" className="underline" onClick={() => setCambio(null)}>Cancelar</button>
        </form>}
    </article>;
}

export default function GruposAdmin({ materia, alumnos, cerrar }) {
    const panel = useRef(null);
    const [grupos, setGrupos] = useState([]);
    const [editor, setEditor] = useState(null);
    const [version, setVersion] = useState(0);
    const [ocupado, setOcupado] = useState(false);
    const [error, setError] = useState(null);
    const [mensaje, setMensaje] = useState(null);
    const [ahora, setAhora] = useState(() => Date.now());
    const hoy = new Date(ahora).toLocaleDateString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" });
    const habilitados = alumnos.filter(a => !materia.autorizados || materia.autorizados.includes(a.id));

    useEffect(() => {
        let vigente = true;
        async function cargar() {
            const { data, error } = await supabase.from("grupos")
                .select("id,revision,nombre,materia,cupo,virtual,enlace,autorizados,disponibilidad(id,fecha,hora,duracion_minutos,cupo_maximo,cupo_ocupado),reservas(id,alumno_id,nombre,apellido,telefono,estado,manual,reserva_horarios(disponibilidad_id))")
                .eq("materia", materia.nombre).order("nombre");
            if (!vigente) return;
            if (error) setError("No se pudieron cargar los grupos.");
            else {
                for (const g of data) g.disponibilidad.sort((a,b) => a.fecha.localeCompare(b.fecha));
                setAhora(Date.now());
                setGrupos(data);
            }
        }
        cargar();
        return () => { vigente = false; };
    }, [materia.nombre, version]);

    useEffect(() => { panel.current?.scrollIntoView({ block: "start" }); }, [editor, version]);

    async function ejecutar(accion, parametros) {
        if (ocupado) return;
        setOcupado(true);
        setError(null);
        setMensaje(null);
        const { error } = await supabase.rpc(accion, parametros);
        setOcupado(false);
        if (error) {
            setError(error.code === "23505" ? "Ese nombre o fecha ya está en uso." :
                error.code === "P0001" ? error.message : "Revisá los horarios, el cupo y el enlace. Código " + error.code);
            return;
        }
        setMensaje(accion === "inscribir_grupo" ? "Inscripción confirmada sin cobro." : "Cambios guardados.");
        setEditor(null);
        setVersion(v => v + 1);
    }

    return <section ref={panel} className="flex flex-col gap-3 border-t border-borde pt-4">
        <h3 className="font-bold text-lg">Grupos · {materia.nombre}</h3>
        <p>Paquete completo · ${Number(materia.precio_paquete).toLocaleString("es-AR")}</p>
        {mensaje && <p role="status">{mensaje}</p>}
        {!editor && <div className="flex gap-4 items-center text-sm">
            <button className="vidrio px-3 py-2" onClick={() => setEditor({})}>Crear grupo</button>
            <button className="underline" onClick={() => { setError(null); setVersion(v => v+1); }}>Actualizar</button>
            <button className="underline" onClick={cerrar}>Cerrar</button>
        </div>}
        {editor ? <FormularioGrupo grupo={editor.id ? editor : null} alumnos={habilitados} hoy={hoy}
            cancelar={() => { setError(null); setEditor(null); }} ocupado={ocupado}
            guardar={datos => ejecutar("guardar_grupo", { ...datos, p_materia: materia.nombre })} /> :
            grupos.map(g => <FichaGrupo key={g.id + version} grupo={g} alumnos={habilitados} ahora={ahora} hoy={hoy}
                editar={setEditor} ocupado={ocupado} ejecutar={ejecutar} />)}
        {error && <p role="alert" className="text-red-700">{error}</p>}
    </section>;
}
