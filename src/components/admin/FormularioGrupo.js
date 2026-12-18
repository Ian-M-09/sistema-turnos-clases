"use client";

import { useState } from "react";
import { DIAS, formatearDiaConNombre, horaFin, sumarDias } from "@/lib/fechas";

const campo = "block w-full min-w-0 border border-borde rounded-lg p-2 bg-superficie";

export function IntervaloGrupo({ valor, cambiar, hoy, obligatorio = true }) {
    const editar = campo => e => cambiar({ ...valor, [campo]: e.target.value });
    return <div className="flex flex-wrap gap-2">
        <label>Fecha<input className={campo} type="date" min={hoy} required={obligatorio} value={valor.fecha} onChange={editar("fecha")} /></label>
        <label>Inicio<input className={campo} type="time" step="1800" required={obligatorio} value={valor.desde} onChange={editar("desde")} /></label>
        <label>Fin<input className={campo} type="time" step="1800" required={obligatorio} value={valor.hasta} onChange={editar("hasta")} /></label>
    </div>;
}

export function intervalo(h) {
    return { fecha: h.fecha, desde: h.hora.slice(0,5), hasta: horaFin(h.hora, h.duracion_minutos) };
}

export default function FormularioGrupo({ grupo, alumnos, guardar, cancelar, ocupado, hoy }) {
    const [nombre, setNombre] = useState(grupo?.nombre ?? "");
    const [virtual, setVirtual] = useState(grupo?.virtual ?? false);
    const [enlace, setEnlace] = useState(grupo?.enlace ?? "");
    const [cupo, setCupo] = useState(grupo?.cupo ?? 5);
    const [autorizados, setAutorizados] = useState(() => grupo?.autorizados?.filter(id => alumnos.some(a => a.id === id)) ?? null);
    const [inicio, setInicio] = useState({ fecha: "", desde: "", hasta: "" });
    const [hasta, setHasta] = useState("");
    const [dias, setDias] = useState([]);
    const [clases, setClases] = useState(() => grupo?.disponibilidad.map(intervalo) ?? []);
    const [error, setError] = useState("");
    const fijo = !!grupo?.reservas.length;
    const conInscriptos = grupo?.reservas.some(r => r.estado === "pendiente_pago" || r.estado === "confirmado");
    const alternar = (lista, id) => lista.includes(id) ? lista.filter(x => x !== id) : [...lista, id];

    function agregar(repetir) {
        const { fecha, desde, hasta: fin } = inicio;
        if (!fecha || fecha < hoy || !desde || !fin || fin < horaFin(desde,60) ||
            ![desde,fin].every(t => /:(00|30)$/.test(t))) {
            setError("Elegí una fecha y al menos una hora, con inicio y fin en punto o y media.");
            return;
        }
        if (repetir && (!dias.length || !hasta || hasta < fecha)) {
            setError("Elegí los días de la semana y el final del período.");
            return;
        }
        const nuevas = new Map(clases.map(c => [c.fecha, c]));
        let cantidad = 0;
        const ultima = repetir ? hasta : fecha;
        for (let d = fecha; d <= ultima; d = sumarDias(d, 1)) {
            if (!repetir || dias.includes((new Date(d + "T00:00").getDay() + 6) % 7)) {
                nuevas.set(d, { fecha: d, desde, hasta: fin });
                cantidad++;
            }
            if (d === ultima) break;
        }
        setError(cantidad ? "" : "No hay fechas que coincidan con los días elegidos.");
        setClases([...nuevas.values()].sort((a,b) => a.fecha.localeCompare(b.fecha)));
    }

    function enviar(e) {
        e.preventDefault();
        if (!clases.length || !nombre.trim() || autorizados?.length === 0) {
            setError("Revisá el nombre, las fechas y los alumnos seleccionados.");
            return;
        }
        setError("");
        const sinCambios = grupo && JSON.stringify(clases) === JSON.stringify(grupo.disponibilidad.map(intervalo));
        guardar({
            p_id: grupo?.id ?? null, p_revision: grupo?.revision ?? null,
            p_nombre: nombre.trim(), p_virtual: virtual, p_enlace: virtual ? enlace.trim() : null,
            p_cupo: Number(cupo), p_autorizados: autorizados, p_clases: fijo || sinCambios ? null : clases,
        });
    }

    return <form onSubmit={enviar} className="text-sm flex flex-col gap-3 border border-borde rounded-lg p-3">
        <label>Nombre del grupo<input className={campo} required maxLength={80} placeholder="Grupo A"
            value={nombre} onChange={e => setNombre(e.target.value)} /></label>
        <div className="flex gap-3">
            <label>Cupo del grupo<input type="number" min="1" required value={cupo} className={campo}
                onChange={e => setCupo(e.target.value)} /></label>
            <label>Modalidad<select disabled={conInscriptos} className={campo} value={virtual ? "virtual" : "presencial"}
                onChange={e => setVirtual(e.target.value === "virtual")}>
                <option value="presencial">Presencial</option><option value="virtual">Virtual</option>
            </select></label>
        </div>
        {virtual && <label>Enlace para WhatsApp al confirmar<input className={campo} type="url" required
            pattern="https://.+" placeholder="https://…" maxLength={1000} value={enlace}
            onChange={e => setEnlace(e.target.value)} /></label>}
        <label><input type="checkbox" checked={!!autorizados}
            onChange={e => setAutorizados(e.target.checked ? [] : null)} /> Solo alumnos seleccionados para este grupo</label>
        {autorizados && <div className="max-h-40 overflow-auto">
            {alumnos.map(a => <label key={a.id} className="block py-1">
                <input type="checkbox" checked={autorizados.includes(a.id)}
                    onChange={() => setAutorizados(alternar(autorizados,a.id))} /> {a.texto}
            </label>)}
        </div>}
        {fijo ? <p>Para cambiar una fecha con reservas usá Reprogramar. Los alumnos conservarán sus lugares.</p> :
            <fieldset className="flex flex-col gap-2">
                <legend className="font-medium">Armar el calendario</legend>
                <p>Elegí la primera fecha y la franja horaria. Podés sumar un día suelto o repetir la franja en un período.</p>
                <IntervaloGrupo obligatorio={false} valor={inicio} cambiar={setInicio} hoy={hoy} />
                <button type="button" className="underline self-start" onClick={() => agregar(false)}>Agregar solo esta fecha</button>
                <label>Repetir hasta inclusive<input type="date" className={campo} min={inicio.fecha || hoy}
                    value={hasta} onChange={e => setHasta(e.target.value)} /></label>
                <div className="flex gap-2 flex-wrap">
                    {DIAS.map((d,i) => <button type="button" key={d} aria-pressed={dias.includes(i)}
                        className={(dias.includes(i) ? "vidrio-activo" : "vidrio") + " px-2 py-1"}
                        onClick={() => setDias(alternar(dias,i))}>{d.slice(0,3)}</button>)}
                </div>
                <button className="vidrio py-2" type="button" onClick={() => agregar(true)}>Agregar fechas del período</button>
                <p className="font-medium">Clases a guardar ({clases.length})</p>
                <p>Volver a agregar una fecha reemplaza su horario. Quitá los feriados antes de guardar.</p>
                <ul className="max-h-52 overflow-auto">
                    {clases.map(c => <li key={c.fecha} className="flex justify-between gap-2 py-1">
                        {formatearDiaConNombre(c.fecha)} · {c.desde} a {c.hasta}
                        <button type="button" className="underline" onClick={() => setClases(clases.filter(x => x.fecha !== c.fecha))}>Quitar</button>
                    </li>)}
                </ul>
            </fieldset>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <button disabled={ocupado} className="vidrio py-2">Guardar grupo</button>
        <button type="button" disabled={ocupado} className="underline" onClick={cancelar}>Cancelar</button>
    </form>;
}
