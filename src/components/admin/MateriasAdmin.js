"use client";

import { useEffect, useState } from "react";
import GruposAdmin from "./GruposAdmin";
import { formatearDia, horaFin } from "@/lib/fechas";
import { supabase } from "@/lib/supabase";

export default function MateriasAdmin({ profesorId }) {
    const [materias, setMaterias] = useState([]);
    const [cargando, setCargando] = useState(true);
    const [nombre, setNombre] = useState("");
    const [descripcion, setDescripcion] = useState("");
    const [mismoPrecio, setMismoPrecio] = useState(true);
    const [paquete, setPaquete] = useState(false);
    const [gestion, setGestion] = useState(null);
    const [precio, setPrecio] = useState("");
    const [guardando, setGuardando] = useState(false);
    const [eliminando, setEliminando] = useState(null);
    const [mensaje, setMensaje] = useState(null);
    const [error, setError] = useState(null);
    const [errorCarga, setErrorCarga] = useState(null);
    const [editando, setEditando] = useState(null);
    const [alumnos, setAlumnos] = useState([]);
    const [horarios, setHorarios] = useState([]);
    const [autorizados, setAutorizados] = useState(null);
    const [bloques, setBloques] = useState(null);

    function editar(m) {
        setEditando(m);
        setNombre(m?.nombre ?? "");
        setPaquete(m?.precio_paquete != null);
        setGestion(null);
        setPrecio((m?.precio_paquete ?? m?.precio_por_hora)?.toString() ?? "");
        setMismoPrecio(m?.precio_por_hora == null);
        setDescripcion(m?.descripcion ?? "");
        setAutorizados(m?.autorizados ?? null);
        setBloques(m?.precio_paquete != null ? null : m?.bloques ?? null);
        setError(null);
        setMensaje(null);
    }

    function opciones(titulo, lista, seleccion, cambiar) {
        return <fieldset className="text-sm">
            <label className="flex gap-2">
                <input type="checkbox" checked={seleccion !== null}
                    onChange={e => cambiar(e.target.checked ? [] : null)} />
                {titulo}
            </label>
            {seleccion && <div className="max-h-48 overflow-y-auto p-2">
                {!lista.length && <p>No hay opciones disponibles.</p>}
                {lista.map(item => <label className="flex gap-2 py-1" key={item.id}>
                    <input type="checkbox" checked={seleccion.includes(item.id)}
                        onChange={e => cambiar(e.target.checked ? [...seleccion, item.id] :
                            seleccion.filter(id => id !== item.id))} />
                    {item.texto}
                </label>)}
            </div>}
        </fieldset>;
    }
    useEffect(() => {
        async function cargarMaterias() {
            try {
                const { data, error } = await supabase
                    .from("materias")
                    .select("nombre, orden, precio_por_hora, precio_paquete, descripcion, autorizados, bloques")
                    .eq("profesor_id", profesorId)
                    .order("orden", { ascending: true })
                    .order("nombre", { ascending: true });

                if (error) {
                    setErrorCarga("No se pudieron cargar tus materias. Probá de nuevo más tarde.");
                    return;
                }
                const [a, h] = await Promise.all([
                    supabase.from("alumnos").select("id, nombre, apellido, dni").order("apellido"),
                    supabase.from("disponibilidad").select("id, fecha, hora, duracion_minutos, apartado, cupo_ocupado")
                        .is("grupo_id", null)
                        .gte("fecha", new Date().toLocaleDateString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" }))
                        .order("fecha").order("hora"),
                ]);
                if (a.error || h.error) throw new Error();
                setAlumnos(a.data.map(x => ({ ...x, texto: x.apellido + ", " + x.nombre + " · " + x.dni })));
                setHorarios(h.data.map(x => ({ ...x, texto: formatearDia(x.fecha) + " · " + x.hora.slice(0,5) + " · " + x.duracion_minutos + " min" })));
                setMaterias(data);
            } catch {
                setErrorCarga("No se pudieron cargar tus materias. Probá de nuevo más tarde.");
            } finally {
                setCargando(false);
            }
        }

        cargarMaterias();
    }, [profesorId]);

    async function handleAgregar(e) {
        e.preventDefault();
        setMensaje(null);
        setError(null);

        const nombreLimpio = nombre.trim();
        const descripcionLimpia = descripcion.trim();
        const precioNumerico = Number(precio);

        if (!nombreLimpio || nombreLimpio.length > 100) {
            setError("El nombre de la materia es obligatorio y no puede superar los 100 caracteres.");
            return;
        }
        if ((paquete || !mismoPrecio) && (!Number.isInteger(precioNumerico) || precioNumerico <= 0)) {
            setError("El precio tiene que ser un número entero mayor que 0, sin puntos.");
            return;
        }

        const elegidos = paquete ? null : bloques?.filter(id => horarios.some(h => h.id === id)) ?? null;
        if (elegidos?.some(id => {
            const h = horarios.find(x => x.id === id);
            if (h.duracion_minutos !== 30) return false;
            return !horarios.some(x => x.fecha === h.fecha && x.duracion_minutos === 60 &&
                elegidos.includes(x.id) && horaFin(x.hora, 60) === h.hora.slice(0, 5));
        })) {
            setError("Para apartar media hora, seleccioná también la hora completa anterior.");
            return;
        }
        if (autorizados?.length === 0 || elegidos?.length === 0) {
            setError("Seleccioná al menos una opción por cada restricción activada.");
            return;
        }
        setGuardando(true);
        try {
            const datos = {
                autorizados, bloques: paquete ? [] : elegidos,
                precio_paquete: paquete ? precioNumerico : null,
                precio_por_hora: paquete || mismoPrecio ? null : precioNumerico,
                descripcion: descripcionLimpia || null,
            };
            const tabla = supabase.from("materias");
            const consulta = editando
                ? tabla.update(datos).eq("nombre", editando.nombre).eq("profesor_id", profesorId)
                : tabla.insert({ ...datos, nombre: nombreLimpio, profesor_id: profesorId,
                    orden: Math.max(0, ...materias.map(m => Number(m.orden) || 0)) + 1 });
            const { data, error } = await consulta
                .select("nombre, orden, precio_por_hora, precio_paquete, descripcion, autorizados, bloques").single();

            if (error) {
                if (error.code === "23505") {
                    setError("Ya existe una materia con ese nombre.");
                } else if (error.message.includes("UPDATE requires a WHERE clause")) {
                    setError("Falta aplicar la actualización 033 de Supabase para guardar horarios.");
                } else if (error.code === "P0001") {
                    setError(error.message);
                } else {
                    setError("No se pudo guardar la materia. Código de error " + (error.code || "desconocido") + ".");
                }
                return;
            }

            setMaterias((actuales) =>
                [...actuales.filter(m => m.nombre !== data.nombre), data].sort(
                    (a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, "es")
                )
            );
            setHorarios(actuales => actuales.map(h => ({
                ...h, apartado: !!elegidos?.includes(h.id) || (h.apartado && !editando?.bloques?.includes(h.id)),
            })));
            editar(null);
            if (paquete) setGestion(data.nombre);
            setMensaje(editando ? "Cambios guardados." : paquete ? "Materia guardada. Ahora agregá los grupos." : "Materia agregada.");
        } catch {
            setError("No se pudo guardar la materia. Probá de nuevo.");
        } finally {
            setGuardando(false);
        }
    }

    async function handleEliminar(materia) {
        const confirmar = window.confirm(
            `¿Querés eliminar "${materia.nombre}"? Ya no aparecerá para nuevas reservas. Las reservas existentes se conservan.`
        );
        if (!confirmar) return;

        setMensaje(null);
        setError(null);
        setEliminando(materia.nombre);
        try {
            const { data, error } = await supabase
                .from("materias")
                .delete()
                .eq("nombre", materia.nombre)
                .eq("profesor_id", profesorId)
                .select("nombre");

            if (error || data.length === 0) {
                setError(error?.code === "23503" ? "La materia tiene grupos asociados. Revisá sus reservas antes de eliminarla." : "No se pudo eliminar la materia. Probá de nuevo.");
                return;
            }

            setMaterias((actuales) => actuales.filter((item) => item.nombre !== materia.nombre));
            setHorarios(actuales => actuales.map(h => materia.bloques?.includes(h.id) ? { ...h, apartado: false } : h));
            if (editando?.nombre === materia.nombre) editar(null);
            setMensaje("Materia eliminada. Las reservas existentes se conservan.");
        } catch {
            setError(error?.code === "23503" ? "La materia tiene grupos asociados. Revisá sus reservas antes de eliminarla." : "No se pudo eliminar la materia. Probá de nuevo.");
        } finally {
            setEliminando(null);
        }
    }

    return (
        <section className="flex flex-col gap-5 w-full max-w-lg text-left bg-superficie border border-borde rounded-lg p-4">
            <div>
                <h2 className="text-xl font-bold">Materias</h2>
                <p className="text-sm text-texto/70">
                    Elegí una tarifa por hora o un precio fijo para todos los grupos de una materia.
                </p>
            </div>

            <form onSubmit={handleAgregar} className="flex flex-col gap-4">
                <label className="flex flex-col text-sm font-medium">
                    Nombre de la materia
                    <input
                        readOnly={!!editando}
                        value={nombre}
                        onChange={(e) => setNombre(e.target.value)}
                        maxLength={100}
                        className="mt-1 border border-borde rounded-lg px-3 py-2 bg-superficie font-normal"
                        required
                    />
                </label>

                <label className="flex gap-2 text-sm font-medium">
                    <input type="checkbox" checked={paquete} onChange={e => setPaquete(e.target.checked)} />
                    Paquete de clases con grupos y horarios preestablecidos
                </label>
                {paquete && <p className="text-sm">Guardá la materia y configurá los días, la modalidad y los cupos de cada grupo.</p>}
                {!paquete && <fieldset className="flex flex-col gap-2 text-sm">
                    <legend className="font-medium">Precio por hora</legend>
                    <label className="flex items-center gap-2 font-normal">
                        <input
                            type="radio"
                            name="precio-materia"
                            checked={mismoPrecio}
                            onChange={() => setMismoPrecio(true)}
                        />
                        El precio general de «Mis datos»
                    </label>
                    <label className="flex items-center gap-2 font-normal">
                        <input
                            type="radio"
                            name="precio-materia"
                            checked={!mismoPrecio}
                            onChange={() => setMismoPrecio(false)}
                        />
                        Un precio distinto
                    </label>
                </fieldset>}

                {(paquete || !mismoPrecio) && (
                    <label className="flex flex-col text-sm font-medium">
                        {paquete ? "Precio total del paquete ($)" : "Precio por hora ($)"}
                        <input
                            inputMode="numeric"
                            value={precio}
                            onChange={(e) => setPrecio(e.target.value.replace(/[^0-9]/g, ""))}
                            className="mt-1 border border-borde rounded-lg px-3 py-2 bg-superficie font-normal"
                            required
                        />
                    </label>
                )}

                <label className="flex flex-col text-sm font-medium">
                    Descripción para los alumnos (opcional)
                    <textarea
                        value={descripcion}
                        onChange={(e) => setDescripcion(e.target.value)}
                        maxLength={500}
                        rows={3}
                        className="mt-1 border border-borde rounded-lg px-3 py-2 bg-superficie font-normal"
                        placeholder="¿Qué se ve o se hace en esta materia?"
                    />
                    <span className="mt-1 font-normal text-texto/70">
                        {descripcion.length}/500 caracteres
                    </span>
                </label>
                {opciones("Solo alumnos seleccionados", alumnos, autorizados, setAutorizados)}
                {!paquete && opciones("Apartar horarios solo para esta materia", horarios.filter(h =>
                    (!h.apartado && !h.cupo_ocupado) || editando?.bloques?.includes(h.id)), bloques, setBloques)}
                {!paquete && bloques && <p className="text-sm">Elegí todos los bloques, incluida la media hora final si corresponde.</p>}
                {editando && <button type="button" className="underline" onClick={() => editar(null)}>Cancelar edición</button>}
                {mensaje && <p className="font-medium">{mensaje}</p>}
                {errorCarga && <p role="alert" className="text-red-700 font-medium">{errorCarga}</p>}
                {error && <p role="alert" className="text-red-700 font-medium">{error}</p>}

                <button
                    type="submit"
                    disabled={guardando || cargando || Boolean(errorCarga)}
                    className="vidrio px-6 py-3 disabled:opacity-60"
                >
                    {guardando ? "Guardando..." : cargando ? "Cargando..." : editando ? "Guardar cambios" : paquete ? "Guardar y crear grupos" : "Agregar materia"}
                </button>
            </form>

            {materias.filter(m => m.precio_paquete != null && m.nombre === gestion).map(m =>
                <GruposAdmin key={m.nombre} materia={m} alumnos={alumnos} cerrar={() => setGestion(null)} />
            )}

            <div className="border-t border-borde pt-4">
                <h3 className="font-bold mb-3">Tus materias</h3>
                {cargando ? (
                    <p>Cargando materias...</p>
                ) : materias.length === 0 ? (
                    <p className="text-sm text-texto/70">Todavía no agregaste materias.</p>
                ) : (
                    <ul className="flex flex-col gap-3">
                        {materias.map((materia) => (
                            <li
                                key={materia.nombre}
                                className="flex flex-wrap items-start justify-between gap-3 border border-borde rounded-lg p-3"
                            >
                                <div className="min-w-0 flex-[1_1_12rem] wrap-anywhere">
                                    <p className="font-medium">{materia.nombre}</p>
                                    <p className="text-sm text-texto/70">
                                        {materia.precio_paquete != null
                                            ? "$" + Number(materia.precio_paquete).toLocaleString("es-AR") + " por paquete"
                                            : materia.precio_por_hora == null
                                            ? "Usa el precio general de «Mis datos»"
                                            : `$${Number(materia.precio_por_hora).toLocaleString("es-AR")} por hora`}
                                    </p>
                                    {materia.precio_paquete != null && <button className="vidrio px-3 py-1 mt-2 text-sm"
                                        onClick={() => { editar(null); setGestion(materia.nombre); }}>Administrar grupos</button>}
                                    {materia.descripcion && (
                                        <p className="text-sm mt-1 whitespace-pre-wrap">{materia.descripcion}</p>
                                    )}
                                </div>
                                <div className="ml-auto flex flex-wrap gap-3">
                                    <button type="button" className="underline text-sm" disabled={guardando}
                                        onClick={e => {
                                            editar(materia);
                                            e.currentTarget.closest("section").scrollIntoView();
                                        }}>Editar</button>
                                    <button
                                        type="button"
                                        onClick={() => handleEliminar(materia)}
                                        disabled={eliminando !== null}
                                        className="underline text-sm shrink-0 disabled:opacity-60"
                                    >
                                        {eliminando === materia.nombre ? "Eliminando..." : "Eliminar"}
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </section>
    );
}
