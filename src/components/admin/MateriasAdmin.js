"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

export default function MateriasAdmin({ profesorId }) {
    const [materias, setMaterias] = useState([]);
    const [cargando, setCargando] = useState(true);
    const [nombre, setNombre] = useState("");
    const [descripcion, setDescripcion] = useState("");
    const [mismoPrecio, setMismoPrecio] = useState(true);
    const [precio, setPrecio] = useState("");
    const [guardando, setGuardando] = useState(false);
    const [eliminando, setEliminando] = useState(null);
    const [mensaje, setMensaje] = useState(null);
    const [error, setError] = useState(null);
    const [errorCarga, setErrorCarga] = useState(null);

    useEffect(() => {
        async function cargarMaterias() {
            try {
                const { data, error } = await supabase
                    .from("materias")
                    .select("nombre, orden, precio_por_hora, descripcion")
                    .eq("profesor_id", profesorId)
                    .order("orden", { ascending: true })
                    .order("nombre", { ascending: true });

                if (error) {
                    setErrorCarga("No se pudieron cargar tus materias. Probá de nuevo más tarde.");
                    return;
                }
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
        if (!mismoPrecio && (!Number.isInteger(precioNumerico) || precioNumerico <= 0)) {
            setError("El precio tiene que ser un número entero mayor que 0, sin puntos.");
            return;
        }

        setGuardando(true);
        try {
            const { data, error } = await supabase
                .from("materias")
                .insert({
                    nombre: nombreLimpio,
                    profesor_id: profesorId,
                    orden: Math.max(0, ...materias.map((materia) => Number(materia.orden) || 0)) + 1,
                    precio_por_hora: mismoPrecio ? null : precioNumerico,
                    descripcion: descripcionLimpia || null,
                })
                .select("nombre, orden, precio_por_hora, descripcion")
                .single();

            if (error) {
                setError(
                    error.code === "23505"
                        ? "Ya existe una materia con ese nombre."
                        : "No se pudo agregar la materia. Probá de nuevo."
                );
                return;
            }

            setMaterias((actuales) =>
                [...actuales, data].sort(
                    (a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, "es")
                )
            );
            setNombre("");
            setDescripcion("");
            setMismoPrecio(true);
            setPrecio("");
            setMensaje("Materia agregada. Ya está disponible para nuevas reservas.");
        } catch {
            setError("No se pudo agregar la materia. Probá de nuevo.");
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
                setError("No se pudo eliminar la materia. Probá de nuevo.");
                return;
            }

            setMaterias((actuales) => actuales.filter((item) => item.nombre !== materia.nombre));
            setMensaje("Materia eliminada. Las reservas existentes se conservan.");
        } catch {
            setError("No se pudo eliminar la materia. Probá de nuevo.");
        } finally {
            setEliminando(null);
        }
    }

    return (
        <section className="flex flex-col gap-5 w-full max-w-lg text-left bg-superficie border border-borde rounded-lg p-4">
            <div>
                <h2 className="text-xl font-bold">Materias</h2>
                <p className="text-sm text-texto/70">
                    Agregá las materias que das y definí su precio por hora.
                </p>
            </div>

            <form onSubmit={handleAgregar} className="flex flex-col gap-4">
                <label className="flex flex-col text-sm font-medium">
                    Nombre de la materia
                    <input
                        value={nombre}
                        onChange={(e) => setNombre(e.target.value)}
                        maxLength={100}
                        className="mt-1 border border-borde rounded-lg px-3 py-2 bg-superficie font-normal"
                        required
                    />
                </label>

                <fieldset className="flex flex-col gap-2 text-sm">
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
                </fieldset>

                {!mismoPrecio && (
                    <label className="flex flex-col text-sm font-medium">
                        Precio por hora ($)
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

                {mensaje && <p className="font-medium">{mensaje}</p>}
                {errorCarga && <p role="alert" className="text-red-700 font-medium">{errorCarga}</p>}
                {error && <p role="alert" className="text-red-700 font-medium">{error}</p>}

                <button
                    type="submit"
                    disabled={guardando || cargando || Boolean(errorCarga)}
                    className="vidrio px-6 py-3 disabled:opacity-60"
                >
                    {guardando ? "Agregando..." : cargando ? "Cargando..." : "Agregar materia"}
                </button>
            </form>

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
                                className="flex items-start justify-between gap-3 border border-borde rounded-lg p-3"
                            >
                                <div className="min-w-0">
                                    <p className="font-medium">{materia.nombre}</p>
                                    <p className="text-sm text-texto/70">
                                        {materia.precio_por_hora == null
                                            ? "Usa el precio general de «Mis datos»"
                                            : `$${Number(materia.precio_por_hora).toLocaleString("es-AR")} por hora`}
                                    </p>
                                    {materia.descripcion && (
                                        <p className="text-sm mt-1 whitespace-pre-wrap">{materia.descripcion}</p>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => handleEliminar(materia)}
                                    disabled={eliminando !== null}
                                    className="underline text-sm shrink-0 disabled:opacity-60"
                                >
                                    {eliminando === materia.nombre ? "Eliminando..." : "Eliminar"}
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </section>
    );
}
