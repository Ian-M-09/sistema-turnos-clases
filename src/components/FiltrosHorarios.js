import { formatearDia, horaFin } from "@/lib/fechas";

export const sinFiltros = { fecha: "", desde: "", hasta: "", estado: "todos" };

export function coincide(h, f) {
    const libre = h.cupo_ocupado < h.cupo_maximo;
    return (!f.fecha || f.fecha === h.fecha) &&
        (!f.desde || h.hora.slice(0, 5) >= f.desde) &&
        (!f.hasta || horaFin(h.hora, h.duracion_minutos) <= f.hasta) &&
        (f.estado === "todos" || (f.estado === "libres") === libre);
}

export default function FiltrosHorarios({ filtros, cambiar, min, max, mostrarCupos = false }) {
    const campo = nombre => ({
        className: "bg-superficie border border-borde rounded-lg p-1 block",
        value: filtros[nombre],
        onChange: e => cambiar({ ...filtros, [nombre]: e.target.value }),
    });
    return (
        <div className="flex flex-wrap gap-2 text-sm items-end mb-4 text-left">
            <label>Fecha
                <span className="relative block">
                    <input type="date" lang="es-AR" min={min} max={max} {...campo("fecha")}
                        className="peer bg-superficie border border-borde rounded-lg p-1 block" />
                    <span aria-hidden="true" className="pointer-events-none absolute inset-y-px left-px right-7 flex items-center bg-superficie rounded-l-lg pl-1 peer-focus:hidden">
                        {filtros.fecha ? formatearDia(filtros.fecha) : "DD/MM/AAAA"}
                    </span>
                </span>
            </label>
            <label>Desde<input type="time" {...campo("desde")} /></label>
            <label>Hasta<input type="time" {...campo("hasta")} /></label>
            {mostrarCupos && <label>Cupos<select {...campo("estado")}>
                <option value="todos">Todos</option>
                <option value="libres">Con lugar</option>
                <option value="ocupados">Completos</option>
            </select></label>}
            <button type="button" className="underline" onClick={() => cambiar(sinFiltros)}>Restablecer</button>
            {filtros.hasta && filtros.desde >= filtros.hasta && <p role="alert">Revisá el rango horario.</p>}
        </div>
    );
}
