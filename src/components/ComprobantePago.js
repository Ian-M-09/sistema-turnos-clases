"use client";

import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { formatearDiaConNombre } from "@/lib/fechas";
import { achicarImagen, formatearMB, MAX_COMPROBANTE, TIPOS_COMPROBANTE } from "@/lib/archivos";

// El precio por hora, el CBU, el alias y el titular ya no están escritos
// acá: se leen de la tabla profesores de Supabase (009), de la fila del
// profesor que da la materia elegida. Así los datos reales de la cuenta
// no quedan en el repo público y cada profesor los puede cambiar sin
// tocar el código.

export default function ComprobantePago({ profesorId, grupo, alumno, horarios, selecciones, precio, minutos, onConfirmar, enviando, errorEnvio }) {
    // profesorId: el profesor de la materia (1 la profesora, 2 el profesor).
    // enviando: true mientras page.js sube los archivos y guarda la reserva.
    // errorEnvio: el mensaje de error que devolvió ese guardado (o null).
    const [comprobante, setComprobante] = useState(null);
    const [errorArchivo, setErrorArchivo] = useState(null);
    const [procesando, setProcesando] = useState(false);
    const [config, setConfig] = useState(null);
    // config guarda la fila del profesor; null mientras no llegó.
    const [errorCarga, setErrorCarga] = useState(null);

    useEffect(() => {
        async function cargarProfesor() {
            try {
                const [resultadoProfesor, catalogo, disponibles] = await Promise.all([
                    supabase.from("profesores").select("cbu, alias, titular").eq("id", profesorId).single(),
                    supabase.rpc("catalogo_reservas", { p_dni: alumno.dni }),
                    supabase.rpc(grupo ? "grupos_alumno" : "horarios_alumno", { p_dni: alumno.dni, p_materia: alumno.materia }),
                ]);
                if (resultadoProfesor.error || catalogo.error || disponibles.error) {
                    setErrorCarga("No se pudieron cargar los datos de pago. Probá de nuevo más tarde.");
                    return;
                }
                const materia = catalogo.data.find(m => m.nombre === alumno.materia && m.profesor_id === profesorId);
                if (!materia || Number(grupo ? materia.precio_paquete : materia.precio_por_hora) !== precio) {
                    setErrorCarga("Cambió la materia o su tarifa. Volvé a elegir la materia antes de transferir.");
                    return;
                }
                const limite = Date.now() + 3 * 3600000;
                if (grupo) {
                    const actual = disponibles.data.find(g => g.id === grupo.id && g.revision === grupo.revision);
                    if (!actual || actual.clases.length !== horarios.length ||
                        horarios.some((h, i) => h.id !== actual.clases[i].id)) {
                        setErrorCarga("El grupo cambió o ya no está disponible. Volvé a elegir antes de transferir.");
                        return;
                    }
                } else if (horarios.some(b => !disponibles.data.some(h => h.id === b.id &&
                    h.cupo_ocupado < h.cupo_maximo && new Date(h.fecha + "T" + h.hora + "-03:00").getTime() >= limite))) {
                    setErrorCarga("Un horario ya no está disponible. Volvé a elegir antes de transferir.");
                    return;
                }
                setConfig({
                    ...resultadoProfesor.data,
                    precio_por_hora: precio,
                });
            } catch {
                setErrorCarga("No se pudieron cargar los datos de pago. Probá de nuevo más tarde.");
            }
        }

        cargarProfesor();
    }, [profesorId, precio, alumno, horarios, grupo]);
    // [profesorId]: si cambiara el profesor, se vuelve a cargar su cuenta.

    if (errorCarga) {
        return <p className="text-center">{errorCarga}</p>;
    }
    if (!config) {
        return <p className="text-center">Cargando datos de pago...</p>;
        // "!config" es true cuando config todavía es null.
    }

    const precioPorHora = Number(config.precio_por_hora);
    // Supabase devuelve las columnas numeric como texto ("15000.00") para
    // no perder precisión. Number() lo convierte en número para hacer cuentas.
    const montoTotal = grupo ? precio : Math.round((precioPorHora * minutos) / 60);
    // El pago es proporcional al tiempo: para 3 h 30 min (210 minutos)
    // da 15000 * 210 / 60 = 52500. "*" multiplica y "/" divide.
    // Math.round redondea al entero más cercano, por si la cuenta da decimales.
    // Es solo para mostrar: el monto que se guarda lo calcula la base (A2).

    async function handleComprobanteChange(e) {
        const elegido = e.target.files[0];
        setComprobante(null);
        setErrorArchivo(null);
        if (!elegido) return;
        // Si el alumno abrió el selector y lo cerró sin elegir, no hay archivo.

        if (!TIPOS_COMPROBANTE.includes(elegido.type)) {
            setErrorArchivo("El comprobante tiene que ser PDF o una foto (JPG, PNG o WebP).");
            e.target.value = "";
            return;
        }

        setProcesando(true);
        const achicado = await achicarImagen(elegido);
        // Si es una foto la achica; si es PDF la devuelve igual.
        setProcesando(false);

        if (achicado.size > MAX_COMPROBANTE) {
            setErrorArchivo(`El comprobante pesa ${formatearMB(achicado.size)} MB y el máximo es 2 MB.`);
            e.target.value = "";
            return;
        }
        setComprobante(achicado);
    }

    function handleSubmit(e) {
        e.preventDefault();
        if (!comprobante) {
            setErrorArchivo("Subí el comprobante de la transferencia.");
            return;
        }
        onConfirmar({ comprobante });
    }

    return (
        <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-4 w-full max-w-md text-left"
        >
        <div className="bg-superficie border border-borde rounded-lg p-4 text-center">
            <p className="font-medium mb-1">
            Total a transferir: ${montoTotal.toLocaleString("es-AR")}
            </p>
            {grupo && <p className="text-sm mb-1">{grupo.nombre} · {grupo.virtual ? "Virtual" : "Presencial"} · Paquete completo</p>}
            {!grupo && minutos !== 60 && (
            <p className="text-sm mb-1">
                {(minutos / 60).toLocaleString("es-AR")} horas × $
                {precioPorHora.toLocaleString("es-AR")}
            </p>
            )}
            {/* .toLocaleString("es-AR") formatea con estilo argentino: 17500 →
                "17.500" y 3.5 → "3,5". "!==" significa "distinto de": la línea
                de la cuenta solo aparece cuando no es exactamente 1 hora. */}
            <p className="text-sm">
            Alias: <strong>{config.alias}</strong>
            </p>
            <p className="text-sm">
            CBU: <strong>{config.cbu}</strong>
            </p>
            <p className="text-sm">
            Nombre: <strong>{config.titular}</strong>
            </p>
            <ul aria-label="Clases incluidas en la transferencia"
                className="mt-3 pt-2 border-t border-borde text-sm text-texto/70 space-y-1">
                {selecciones.map(({ fecha, resumen }) => (
                    <li key={fecha}>
                        <time dateTime={fecha}>
                            {formatearDiaConNombre(fecha)}
                        </time> · {resumen}
                    </li>
                ))}
            </ul>
        </div>

        <div className="bg-suave border border-borde rounded-lg p-3 text-sm">
            <p className="font-medium mb-1">Política de devolución</p>
            {grupo ? <p>El precio es por el paquete completo. Si cancelás o faltás a una clase del grupo, no hay devolución.</p> : <p>
            Si cancelás la clase con más de 24 horas de anticipación, se te
            devuelve el 100% del pago. Si cancelás con menos de 24 horas, el
            pago no se devuelve.
            </p>}
        </div>

        <div className="flex flex-col">
            <label htmlFor="comprobante" className="mb-1 font-medium">
            Subí el comprobante de la transferencia
            </label>
            <input
            id="comprobante"
            type="file"
            accept=".pdf,image/jpeg,image/png,image/webp"
            onChange={handleComprobanteChange}
            disabled={procesando || enviando}
            className="border border-borde rounded-lg px-3 py-2 bg-superficie"
            required
            />
            {procesando && <p className="text-sm mt-1">Preparando foto...</p>}
        </div>

        {(errorArchivo || errorEnvio) && (
            <p role="alert" className="text-red-700 font-medium">
            {errorArchivo || errorEnvio}
            </p>
            // "a || b" da a si tiene valor; si no, da b. Primero mostramos el
            // error del archivo y, si no hay, el del guardado.
        )}

        <button
            type="submit"
            disabled={procesando || enviando}
            // disabled: mientras se envía no se puede tocar de nuevo, así no
            // se crean dos reservas por un doble clic.
            className="vidrio px-6 py-3 disabled:opacity-60"
        >
            {enviando ? "Enviando..." : "Confirmar reserva"}
            {/* condición ? siPasa : siNo  es el "operador ternario": un if
                corto que devuelve un valor. */}
        </button>
        </form>
    );
}
