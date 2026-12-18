"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";

// Primer paso de /reservar: el alumno pone su DNI y elige la materia.
// La materia define el profesor (y con eso la cuenta a depositar). El DNI se verifica con la función
// verificar_alumno de la base (009): solo pueden reservar los alumnos
// que registraron los profesores.

export default function IdentificacionAlumno({ datosIniciales, onContinuar }) {
    const [materias, setMaterias] = useState([]);
    const [identidad, setIdentidad] = useState(null);
    const [dni, setDni] = useState(datosIniciales?.dni ?? "");
    const [materia, setMateria] = useState(datosIniciales?.materia ?? "");
    const [error, setError] = useState(null);
    const [verificando, setVerificando] = useState(false);


    function buscarMateria(nombre) {
        return materias.find((m) => m.nombre === nombre);
    }

    async function handleSubmit(e) {
        e.preventDefault();
        setError(null);

        const elegida = buscarMateria(materia);
        if (identidad && elegida) {
            onContinuar({ dni, materia, profesorId: elegida.profesor_id,
                paquete: elegida.precio_paquete != null,
                precio: Number(elegida.precio_paquete ?? elegida.precio_por_hora), inicialAlumno: identidad.inicial,
                habilitado: identidad.habilitado });
            return;
        }
        if (!/^[0-9]{7,8}$/.test(dni)) {
            // /^[0-9]{7,8}$/ es una expresión regular: de 7 a 8 números y
            // nada más. .test(texto) da true si el texto cumple el patrón.
            setError("El DNI tiene que tener 7 u 8 números, sin puntos.");
            return;
        }

        setVerificando(true);
        const { data, error } = await supabase.rpc("verificar_alumno", { p_dni: dni });
        setVerificando(false);

        if (error) {
            // Si se pasó el límite de intentos (015), la función manda un
            // mensaje pensado para el alumno y lo mostramos tal cual.
            // .includes("texto") da true si error.message contiene ese texto.
            setError(
                error.message.includes("demasiados intentos")
                    ? error.message
                    : "No se pudo verificar el DNI. Probá de nuevo."
            );
            return;
        }
        if (!data) {
            // La función devuelve null cuando el DNI no está registrado.
            setError("Ese DNI no está registrado. Escribile al 3878662230 para que te registren.");
            return;
        }
        if (data.tiene_pendiente) {
            // Solo se puede tener 1 reserva esperando confirmación (015).
            // Avisamos acá para que no elija horario ni suba archivos sin necesidad.
            setError("Ya tenés una reserva esperando que el profesor la confirme. Cuando la confirme o la rechace vas a poder hacer otra.");
            return;
        }

        setVerificando(true);
        const catalogo = await supabase.rpc("catalogo_reservas", { p_dni: dni });
        setVerificando(false);
        if (catalogo.error || !catalogo.data.length) {
            setError(catalogo.error ? "No se pudieron cargar las materias." : "Sin materias disponibles. Consultá al 3878662230.");
            return;
        }
        setMaterias(catalogo.data);
        setIdentidad(data);
        if (!catalogo.data.some(m => m.nombre === materia)) setMateria("");
    }

    return (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4 w-full max-w-md text-left">
        <div className="flex flex-col">
            <label htmlFor="dni" className="mb-1 font-medium">
            DNI (sin puntos)
            </label>
            <input
            id="dni"
            type="text"
            inputMode="numeric"
            value={dni}
                    disabled={verificando}
                    onChange={(e) => {
                        setIdentidad(null);
                        setMaterias([]);
                        setMateria("");
                        setError(null);
                        setDni(e.target.value.replace(/[^0-9]/g, "").slice(0, 8));
                    }}
            // Igual que el teléfono: borra todo lo que no sea número y
            // corta en 8 caracteres.
            className="w-full border border-borde rounded-lg px-3 py-2 bg-superficie"
            required
            />
        </div>

            {identidad && <div className="flex flex-col">
            <label htmlFor="materia" className="mb-1 font-medium">
            Materia
            </label>
            <select
            id="materia"
            value={materia}
            onChange={(e) => setMateria(e.target.value)}
            className="w-full border border-borde rounded-lg px-3 py-2 bg-superficie"
            required
            >
            <option value="">Elegí una materia</option>
            {materias.map((m) => (
                <option key={m.nombre} value={m.nombre}>
                {m.nombre === "Preparación Global 5to (BHM)"
                    ? "Preparación para el Global de 5to (BHM)"
                    : m.nombre}
                </option>
                // La lista ahora sale de la tabla materias. Para el Global se
                // muestra un texto más largo, pero el valor que se guarda es
                // el nombre de la tabla.
            ))}
            </select>
            </div>}

        {buscarMateria(materia)?.descripcion && (
            <p className="text-sm text-texto/70">
                {buscarMateria(materia).descripcion}
            </p>
        )}

        {error && (
            <p role="alert" className="text-red-700 font-medium">
            {error}
            </p>
        )}

        <button
            type="submit"
                disabled={verificando}
            className="vidrio px-6 py-3 disabled:opacity-60"
        >
                {verificando ? "Verificando..." : identidad ? "Continuar" : "Ver materias"}
        </button>
        </form>
    );
}
