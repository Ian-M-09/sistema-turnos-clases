"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatearDiaConNombre, horaFin } from "@/lib/fechas";

function seleccionar(clases) {
    return clases.map(h => ({
        fecha: h.fecha,
        minutos: h.duracion_minutos,
        bloques: [h],
        resumen: "de " + h.hora.slice(0, 5) + " a " + horaFin(h.hora, h.duracion_minutos),
    }));
}

export default function GruposAlumno({ alumno, onElegir }) {
    const [grupos, setGrupos] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        let vigente = true;
        let consulta = 0;
        async function cargar() {
            const actual = ++consulta;
            const { data, error } = await supabase.rpc("grupos_alumno", {
                p_dni: alumno.dni, p_materia: alumno.materia,
            });
            if (!vigente || actual !== consulta) return;
            setError(!!error);
            setGrupos(data ?? []);
        }
        cargar();
        const canal = supabase.channel("grupos-disponibles")
            .on("postgres_changes", { event: "UPDATE", schema: "public", table: "aviso_cupos" }, cargar)
            .subscribe();
        const reloj = setInterval(cargar, 15000);
        return () => {
            vigente = false;
            clearInterval(reloj);
            supabase.removeChannel(canal);
        };
    }, [alumno]);

    if (error) return <p role="alert">No se pudieron cargar los grupos. Reintentando…</p>;
    if (!grupos) return <p>Cargando grupos…</p>;
    if (!grupos.length) return <p>No hay grupos disponibles para esta materia en este momento.</p>;

    return <section className="w-full max-w-md flex flex-col gap-4 text-left">
        <h2 className="text-xl font-bold">Elegí un grupo</h2>
        <p className="text-sm">Se reservan todas las clases que quedan. El precio del paquete se mantiene aunque el curso haya empezado. Las cancelaciones e inasistencias del alumno no tienen devolución.</p>
        {grupos.map(g => {
            const dias = seleccionar(g.clases);
            const minutos = dias.reduce((s, d) => s + d.minutos, 0);
            return <article key={g.id} className="bg-superficie border border-borde rounded-lg p-4 flex flex-col gap-2">
                <h3 className="font-bold">{g.nombre} · {g.virtual ? "Virtual" : "Presencial"}</h3>
                {g.total_clases > dias.length && <p className="text-sm">Curso iniciado el {formatearDiaConNombre(g.inicio)}. Quedan {dias.length} de {g.total_clases} clases al precio completo.</p>}
                <p>{dias.length} {dias.length === 1 ? "clase" : "clases"} · {(minutos / 60).toLocaleString("es-AR")} h · ${alumno.precio.toLocaleString("es-AR")}</p>
                <ul className="text-sm max-h-60 overflow-auto">
                    {dias.map(d => <li key={d.fecha}>{formatearDiaConNombre(d.fecha)} · {d.resumen}</li>)}
                </ul>
                {g.ultimo && <p className="text-sm text-aviso">¡Último lugar!</p>}
                <button className="vidrio px-4 py-2" onClick={() => onElegir(dias, g)}>Elegir {g.nombre}</button>
            </article>;
        })}
    </section>;
}
