"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatearDia, formatearFechasEnMensaje, horaFin } from "@/lib/fechas";

export default function ClaseManual({ profesorId, reserva, horarios, fecha, ahora, cerrar, actualizar }) {
    const [alumnos, setAlumnos] = useState([]);
    const [materias, setMaterias] = useState([]);
    const [alumno, setAlumno] = useState(reserva.alumno_id ?? "");
    const [nombre, setNombre] = useState(reserva.materia ?? "");
    const [error, setError] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const propios = reserva.reserva_horarios?.map(r => r.disponibilidad_id) ?? [];
    const originales = horarios.filter(h => propios.includes(h.id));
    const [inicio, setInicio] = useState(originales[0]?.id ?? "");
    const [fin, setFin] = useState(originales.at(-1)?.id ?? "");

    useEffect(() => {
        async function cargar() {
            const [a, m] = await Promise.all([
                supabase.from("alumnos").select("id, nombre, apellido, dni").eq("bloqueado", false).order("apellido"),
                supabase.from("materias").select("nombre, autorizados, bloques").eq("profesor_id", profesorId).is("precio_paquete", null).order("orden"),
            ]);
            if (a.error || m.error) {
                setError("No se pudieron cargar los alumnos y materias.");
                return;
            }
            setAlumnos(a.data);
            setMaterias(m.data);
        }
        cargar();
    }, [profesorId]);

    const opciones = materias.filter(m => !m.autorizados || m.autorizados.includes(alumno));
    const materia = opciones.find(m => m.nombre === nombre);
    const libres = horarios.filter(h => h.fecha === fecha && materia &&
        new Date(h.fecha + "T" + h.hora + "-03:00").getTime() > ahora &&
        (materia.bloques ? materia.bloques.includes(h.id) : !h.apartado) &&
        (h.cupo_ocupado < h.cupo_maximo || propios.includes(h.id)));
    const inicios = libres.filter(h => h.duracion_minutos === 60);
    const cadena = [];
    let actual = inicios.find(h => h.id === inicio);
    while (actual) {
        cadena.push(actual);
        if (actual.duracion_minutos === 30) break;
        const siguiente = horaFin(actual.hora, actual.duracion_minutos);
        actual = libres.find(h => h.hora.slice(0, 5) === siguiente);
    }
    const bloques = cadena.slice(0, cadena.findIndex(h => h.id === fin) + 1);

    async function guardar(e) {
        e.preventDefault();
        if (!bloques.length || guardando) return;
        setGuardando(true);
        const { error } = await supabase.rpc("clase_manual", {
            p_id: reserva.id ?? null, p_alumno: alumno, p_materia: nombre,
            p_horarios: bloques.map(h => h.id),
        });
        setGuardando(false);
        if (error) setError(formatearFechasEnMensaje(error.message));
        else actualizar();
    }

    const estilo = "block w-full border border-borde rounded-lg p-2 bg-superficie";
    return <form onSubmit={guardar} className="flex flex-col gap-3 border border-borde rounded-lg p-4 text-sm">
        <h3 className="font-bold">{reserva.id ? "Editar clase" : "Clase manual"} · {fecha ? formatearDia(fecha) : "Elegí una fecha en la agenda"}</h3>
        <label>Alumno<select className={estilo} required value={alumno} onChange={e => {
            setAlumno(e.target.value);
            setNombre("");
            setInicio("");
            setFin("");
        }}>
            <option value="">Elegí un alumno</option>
            {alumnos.map(a => <option key={a.id} value={a.id}>{a.apellido}, {a.nombre} · {a.dni}</option>)}
        </select></label>
        <label>Materia<select className={estilo} required value={nombre} onChange={e => {
            setNombre(e.target.value);
            setInicio("");
            setFin("");
        }}>
            <option value="">Elegí una materia</option>
            {opciones.map(m => <option key={m.nombre}>{m.nombre}</option>)}
        </select></label>
        <div className="flex gap-4">
            <label>Inicio<select className={estilo} required value={inicio} onChange={e => {
                setInicio(e.target.value);
                setFin(e.target.value);
            }}>
                <option value="">Elegí</option>
                {inicios.map(h => <option key={h.id} value={h.id}>{h.hora.slice(0,5)}</option>)}
            </select></label>
            <label>Fin<select className={estilo} required value={fin} onChange={e => setFin(e.target.value)}>
                <option value="">Elegí</option>
                {cadena.map(h => <option key={h.id} value={h.id}>{horaFin(h.hora,h.duracion_minutos)}</option>)}
            </select></label>
        </div>
        {materia && fecha && !inicios.length && <p>Sin horarios disponibles para esa materia.</p>}
        {error && <p className="text-red-700" role="alert">{error}</p>}
        <button className="vidrio px-4 py-2 disabled:opacity-60" disabled={guardando || !bloques.length}>Guardar sin cobro</button>
        <button type="button" className="underline" disabled={guardando} onClick={cerrar}>Cerrar</button>
    </form>;
}
