"use client";
// Este componente corre en el navegador (usa estado y clics).

import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import FiltrosHorarios, { coincide, sinFiltros } from "./FiltrosHorarios";
import { aTexto as fechaISO, formatearDia } from "@/lib/fechas";
const NOMBRES_MESES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];
// Una constante afuera del componente: nunca cambia, así que no hace
// falta recrearla en cada dibujo. Por convención, las constantes fijas
// se escriben en MAYÚSCULAS. El índice 0 es enero, igual que getMonth().

const MESES_ADELANTE = 2;
// Cuántos meses hacia adelante puede mirar el alumno.
const HORAS_MINIMAS = 3;
// Anticipación mínima para reservar: a las 14:00 se puede reservar desde las
// 17:00. Tiene que ser el mismo valor que en crear_reserva (029). Las 24 horas
// de la política de devolución son otra regla y no dependen de esta.
const MINUTOS_MINIMOS = 60;
// Duración mínima de una reserva: 1 hora. Un horario que dura menos
// (media hora) solo puede ser el final de una reserva, nunca el inicio.

function aMinutos(hora) {
  // Convierte "15:30" en 930 (minutos desde la medianoche).
  const [horas, minutos] = hora.split(":").map(Number);
  // .split(":") parte el texto en cada ":" → ["15", "30"].
  // .map(Number) convierte cada texto en número → [15, 30].
  // [horas, minutos] = ... es "destructuring" de lista: el primer elemento
  // va a "horas" y el segundo a "minutos".
  return horas * 60 + minutos;
}

function aTexto(totalMinutos) {
  // Hace el camino inverso: 930 → "15:30".
  const horas = Math.floor(totalMinutos / 60);
  // Math.floor redondea hacia abajo: 930 / 60 = 15.5 → 15.
  const minutos = totalMinutos % 60;
  // "%" devuelve el resto de la división: 930 % 60 = 30.
  return `${String(horas).padStart(2, "0")}:${String(minutos).padStart(2, "0")}`;
  // padStart(2, "0") completa con un cero adelante: 9 → "09".
}

function textoDuracion(minutos) {
  // Convierte 210 en "3 h 30 min" y 120 en "2 horas".
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  if (resto === 0) {
    // "if" ejecuta el bloque solo si la condición es verdadera.
    // "===" compara valor y tipo. Acá: si son horas exactas.
    return horas === 1 ? "1 hora" : `${horas} horas`;
    // "? :" (operador ternario) elige entre singular y plural.
  }
  return `${horas} h ${resto} min`;
}

export default function Calendario({ onConfirmarHorarios, sinLugares, alumno, inicial }) {
  const [filtros, setFiltros] = useState(sinFiltros);
  const [selecciones, setSelecciones] = useState(inicial ?? []);
  // sinLugares: true si el alumno está bloqueado (verificar_alumno, 009).
  // Le mostramos todo como si no quedara lugar, sin decirle por qué.
  const hoy = new Date();
  // new Date() sin argumentos crea la fecha y hora de este momento.

  const [anio, setAnio] = useState(hoy.getFullYear());
  // getFullYear() devuelve el año actual (2026).
  const [mes, setMes] = useState(hoy.getMonth());
  // getMonth() devuelve el mes actual de 0 a 11. El mes es estado:
  // cuando cambia, React vuelve a dibujar el calendario.
  const [diaSeleccionado, setDiaSeleccionado] = useState(null);
  const [filas, setFilas] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [errorCarga, setErrorCarga] = useState(null);
  const [inicioElegido, setInicioElegido] = useState(null);
  // El horario de inicio que tocó el alumno (objeto { id, hora,
  // duracion }), o null si todavía no tocó ninguno.
  const [bloquesElegidos, setBloquesElegidos] = useState(1);
  // Cuántos horarios seguidos usa la reserva (el de inicio cuenta como 1).

  useEffect(() => {
    let vigente = true;
    let consultando = false;
    async function cargarDisponibilidad() {
      if (consultando) return;
      consultando = true;
      const { data, error } = await supabase.rpc("horarios_alumno", {
        p_dni: alumno.dni, p_materia: alumno.materia,
      });
      consultando = false;
      if (!vigente) return;
      setErrorCarga(error ? "No se pudieron cargar los horarios. Reintentando..." : null);
      if (!error) {
        const limite = Date.now() + HORAS_MINIMAS * 3600000;
        setFilas(data.filter(h => !sinLugares && h.cupo_ocupado < h.cupo_maximo &&
          new Date(h.fecha + "T" + h.hora + "-03:00").getTime() >= limite));
      }
      setCargando(false);
    }
    cargarDisponibilidad();
    const canal = supabase.channel("cambios-cupos")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "aviso_cupos" }, cargarDisponibilidad)
      .subscribe();
    const reloj = setInterval(cargarDisponibilidad, 10000);
    window.addEventListener("focus", cargarDisponibilidad);
    return () => {
      vigente = false;
      clearInterval(reloj);
      supabase.removeChannel(canal);
      window.removeEventListener("focus", cargarDisponibilidad);
    };
  }, [sinLugares, alumno]);

  const disponibilidad = filas.filter(h => coincide(h, filtros)).map(h => ({
    id: h.id, fecha: h.fecha, hora: h.hora.slice(0, 5),
    lugares: h.cupo_maximo - h.cupo_ocupado,
    duracion: h.duracion_minutos,
  }));
  function cambiarFiltros(f) {
    setFiltros(f);
    setInicioElegido(null);
    setDiaSeleccionado(f.fecha || null);
    if (f.fecha) {
      const fecha = new Date(f.fecha + "T00:00");
      setAnio(fecha.getFullYear());
      setMes(fecha.getMonth());
    }
  }
  // [sinLugares]: el efecto usa esta prop, así que va en la lista. Si
  // cambiara, React volvería a cargar los horarios.

  const primerDiaDelMes = new Date(anio, mes, 1);
  const diasEnElMes = new Date(anio, mes + 1, 0).getDate();
  const diaDeLaSemanaInicial = primerDiaDelMes.getDay();

  const dias = Array.from({ length: diasEnElMes }, (_, i) => i + 1);
  const espaciosVacios = Array.from({ length: diaDeLaSemanaInicial }, (_, i) => i);

  const diferenciaMeses = (anio - hoy.getFullYear()) * 12 + (mes - hoy.getMonth());
  // Cuántos meses nos alejamos del mes actual. Ejemplo: de diciembre 2026
  // a enero 2027 son (1 * 12) + (0 - 11) = 1 mes. Sirve aunque cambie el año.
  const puedeRetroceder = diferenciaMeses > 0;
  // No se puede ir antes del mes actual.
  const puedeAvanzar = diferenciaMeses < MESES_ADELANTE;

  function cambiarMes(cantidad) {
    setFiltros({ ...filtros, fecha: "" });
    let nuevoMes = mes + cantidad;
    let nuevoAnio = anio;
    // "let" declara una variable que sí se puede reasignar,
    // a diferencia de "const".
    if (nuevoMes < 0) {
      nuevoMes = 11;
      nuevoAnio = anio - 1;
      // Retrocedimos desde enero: pasamos a diciembre del año anterior.
    } else if (nuevoMes > 11) {
      // "else if" prueba otra condición si la anterior fue falsa.
      nuevoMes = 0;
      nuevoAnio = anio + 1;
      // Avanzamos desde diciembre: pasamos a enero del año siguiente.
    }
    setMes(nuevoMes);
    setAnio(nuevoAnio);
    setDiaSeleccionado(null);
    setInicioElegido(null);
    setBloquesElegidos(1);
    // Al cambiar de mes se borra el día elegido y todo lo que dependía de él.
  }

  function formatearFecha(dia) {
    const mesTexto = String(mes + 1).padStart(2, "0");
    const diaTexto = String(dia).padStart(2, "0");
    return `${anio}-${mesTexto}-${diaTexto}`;
  }

  function tieneDisponibilidad(fechaTexto) {
    return disponibilidad.some(h => h.fecha === fechaTexto && h.duracion >= MINUTOS_MINIMOS);
  }

  function handleClickDia(dia) {
    const fechaTexto = formatearFecha(dia);
    if (tieneDisponibilidad(fechaTexto)) {
      setDiaSeleccionado(fechaTexto);
      setInicioElegido(null);
      setBloquesElegidos(1);
      // Al cambiar de día se borra el inicio elegido: los horarios de un
      // día no sirven para otro.
    }
  }

  const horariosDelDiaSeleccionado = disponibilidad.filter(h => h.fecha === diaSeleccionado);
  // Una media hora puede extender una clase, pero no iniciarla.
  const horariosDeInicio = horariosDelDiaSeleccionado.filter(h => h.duracion >= MINUTOS_MINIMOS);

  function armarCadena(inicio) {
    // Arma la lista de horarios pegados que arranca en "inicio".
    const cadena = [];
    let actual = inicio;
    // "let" porque "actual" va cambiando en cada vuelta del while.

    while (actual) {
      // "while" repite el bloque MIENTRAS "actual" tenga un horario
      // (cuando vale undefined, el ciclo termina).
      cadena.push(actual);
      // .push agrega al final de la lista. Acá sí se puede usar porque
      // "cadena" es una variable local, no un estado de React.
      if (actual.duracion < MINUTOS_MINIMOS) {
        break;
        // "break" corta el while: una media hora siempre es el final de la
        // reserva, no se puede seguir sumando después de ella.
      }
      const minutoSiguiente = aMinutos(actual.hora) + actual.duracion;
      // El próximo horario tendría que empezar justo cuando termina este.
      actual = horariosDelDiaSeleccionado.find(
        (h) => aMinutos(h.hora) === minutoSiguiente
      );
      // .find devuelve ese horario, o undefined si no existe.
    }
    return cadena;
  }

  function armarOpciones(cadena) {
    // Para cada cantidad de horarios posible, calcula cuántos minutos suma.
    const opciones = [];
    let acumulado = 0;
    cadena.forEach((h, i) => {
      // .forEach recorre la lista; "i" es la posición (0, 1, 2...).
      acumulado += h.duracion;
      // "+=" suma y guarda: va acumulando los minutos de cada horario.
      if (acumulado >= MINUTOS_MINIMOS) {
        opciones.push({ bloques: i + 1, minutos: acumulado });
        // Cada opción dice cuántos horarios usa y cuántos minutos suma.
      }
    });
    return opciones;
  }

  const inicio = horariosDeInicio.find(h => h.id === inicioElegido?.id);
  const cadena = inicio ? armarCadena(inicio) : [];
  // Si hay un inicio elegido arma la cadena de horarios pegados, y si no,
  // queda vacía.
  const opciones = armarOpciones(cadena);
  const opcionActual = opciones.find((o) => o.bloques === bloquesElegidos);
  // La opción que el alumno tiene marcada en este momento.

  function elegirInicio(horario) {
    guardarSeleccion([horario]);
    setInicioElegido(horario);
    setBloquesElegidos(1);
    // Al elegir otro inicio, la duración vuelve a la mínima (1 hora).
  }

  function guardarSeleccion(bloques) {
    const minutos = bloques.reduce((s, b) => s + b.duracion, 0);
    const hora = bloques[0].hora;
    const nueva = {
      fecha: diaSeleccionado, minutos, bloques,
      resumen: "de " + hora + " a " + aTexto(aMinutos(hora) + minutos),
    };
    setSelecciones(previas => [...previas.filter(d => d.fecha !== diaSeleccionado), nueva]
      .sort((a,b) => a.fecha.localeCompare(b.fecha)));
  }
  const lista = selecciones;
  const total = lista.reduce((s, d) => s + d.minutos, 0);
  const faltaLugar = lista.some(d => d.bloques.some(b =>
    !filas.some(h => h.id === b.id)));
  const fechaMinima = fechaISO(hoy);
  const fechaMaxima = fechaISO(new Date(hoy.getFullYear(), hoy.getMonth() + MESES_ADELANTE + 1, 0));
  // Al elegir otro día se quita la fecha y se conserva el rango horario.
  const filtrosOtroDia = { ...filtros, fecha: "" };
  const hayOtroDia = opcionActual && filas.some(h =>
    h.fecha >= fechaMinima && h.fecha <= fechaMaxima &&
    h.duracion_minutos >= MINUTOS_MINIMOS &&
    !selecciones.some(s => s.fecha === h.fecha) &&
    coincide(h, filtrosOtroDia)
  );

  function agregar() {
    setInicioElegido(null);
    setDiaSeleccionado(null);
    setFiltros(filtrosOtroDia);
  }

  if (cargando) {
    return <p>Cargando horarios...</p>;
  }

  if (errorCarga) {
    return <p className="text-red-600">{errorCarga}</p>;
  }

  return (
    <div className="w-full max-w-md">
      <FiltrosHorarios filtros={filtros} cambiar={cambiarFiltros}
        min={fechaMinima} max={fechaMaxima} />
      <div className="flex items-center justify-between mb-4">
        <button
          onClick={() => cambiarMes(-1)}
          disabled={!puedeRetroceder}
          aria-label="Mes anterior"
          className="vidrio px-3 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          ←
        </button>
        {/* aria-label le da un nombre al botón para lectores de pantalla.
            "disabled:" en Tailwind aplica esos estilos solo si el botón
            está deshabilitado. */}

        <h2 className="text-xl font-bold">
          {NOMBRES_MESES[mes]} {anio}
        </h2>
        {/* NOMBRES_MESES[mes] usa el número del mes como posición en la lista. */}

        <button
          onClick={() => cambiarMes(1)}
          disabled={!puedeAvanzar}
          aria-label="Mes siguiente"
          className="vidrio px-3 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
        >
          →
        </button>
      </div>

      <div className="grid grid-cols-7 gap-2 text-sm mb-2 font-semibold text-acento">
        <span>Dom</span>
        <span>Lun</span>
        <span>Mar</span>
        <span>Mié</span>
        <span>Jue</span>
        <span>Vie</span>
        <span>Sáb</span>
      </div>

      {!disponibilidad.some(h => h.duracion >= MINUTOS_MINIMOS) && (
        <p className="mb-4">
          {sinLugares ? "Por ahora no hay horarios disponibles. Consultá al 3878662230." : "No hay horarios para estos filtros."}
        </p>
      )}

      <div className="grid grid-cols-7 gap-2">
        {espaciosVacios.map((_, i) => (
          <div key={`vacio-${i}`}></div>
        ))}

        {dias.map((dia) => {
          const fechaTexto = formatearFecha(dia);
          const disponible = tieneDisponibilidad(fechaTexto);
          const seleccionado = diaSeleccionado === fechaTexto;

          return (
            <button
              key={dia}
              onClick={() => handleClickDia(dia)}
              disabled={!disponible}
              className={`p-2 rounded-xl text-sm
                ${
                  seleccionado
                    ? "vidrio-activo"
                    : disponible
                      ? "vidrio cursor-pointer"
                      : "border border-transparent text-texto/30 cursor-not-allowed"
                }
              `}
            >
              {dia}
            </button>
          );
        })}
      </div>

      {diaSeleccionado && horariosDeInicio.length > 0 && (
        <div className="mt-6 text-left">
          <h3 className="font-medium mb-2">¿A qué hora querés empezar?</h3>
          <p className="text-sm mb-2">Elegí un inicio por día. Si lo cambiás, se reemplaza ese día.</p>
          <div className="flex flex-wrap gap-2 mb-4">
            {horariosDeInicio.map((h) => {
              const elegido = inicioElegido?.id === h.id;
              // "?." evita un error si inicioElegido es null: en vez de
              // romper, devuelve undefined. Después compara los ids.
              return (
                <button
                  key={h.id}
                  onClick={() => elegirInicio(h)}
                  aria-pressed={elegido}
                  className={`px-3 py-2 font-medium ${
                    elegido
                      ? "vidrio-activo"
                      : "vidrio"
                  }`}
                >
                  {/* aria-pressed le avisa a los lectores de pantalla que el
                      botón funciona como interruptor (elegido o no). */}
                  {h.hora}
                  {h.lugares === 1 && (
                    <span
                      className={`ml-2 text-xs font-medium ${
                        elegido ? "text-white" : "text-aviso"
                      }`}
                    >
                      ¡Último lugar!
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {inicioElegido && opciones.length > 1 && (
            <div className="mb-4">
              <h3 className="font-medium mb-2">¿Cuánto tiempo?</h3>
              <div className="flex flex-wrap gap-2">
                {opciones.map((o) => (
                  <button
                    key={o.bloques}
                    onClick={() => {
                      guardarSeleccion(cadena.slice(0, o.bloques));
                      setBloquesElegidos(o.bloques);
                    }}
                    aria-pressed={bloquesElegidos === o.bloques}
                    className={`px-4 py-2 font-medium ${
                      bloquesElegidos === o.bloques
                        ? "vidrio-activo"
                        : "vidrio"
                    }`}
                  >
                    {textoDuracion(o.minutos)}
                  </button>
                ))}
                {/* Una opción por cada duración posible desde este inicio,
                    así solo se ofrecen las que realmente existen. */}
              </div>
            </div>
          )}

            {hayOtroDia && <button className="vidrio px-4 py-2" onClick={agregar}>
              Elegir otro día
            </button>}
          </div>
        )}
        {lista.length > 0 && <div className="mt-4 flex flex-col gap-3">
          {lista.map(d => <p key={d.fecha}>
            {formatearDia(d.fecha)} {d.resumen}{" "}
            <button className="underline" onClick={() => {
              if (diaSeleccionado === d.fecha) setInicioElegido(null);
              setSelecciones(selecciones.filter(s => s.fecha !== d.fecha));
            }}>Quitar</button>
          </p>)}
          <strong>{textoDuracion(total)} · ${Math.round(alumno.precio * total / 60).toLocaleString("es-AR")}</strong>
          {faltaLugar && <p role="alert">Un horario ya no está disponible. Quitalo para continuar.</p>}
          <button className="vidrio px-6 py-3 disabled:opacity-60" disabled={faltaLugar}
            onClick={() => onConfirmarHorarios(lista)}>Continuar</button>
        </div>}
    </div>
  );
}
