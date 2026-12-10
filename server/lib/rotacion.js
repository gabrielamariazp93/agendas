// Rotación de turno: en un ciclo de N semanas, la semana 1 el turno bloquea `inicio` (ej. Lunes) y
// cada semana siguiente bloquea el día anterior (Domingo, Sábado, ...). Las actividades de jornada de
// un día bloqueado no se hacen esa semana, así que las horas semanales efectivas son el promedio
// del ciclo. Misma lógica en el navegador (prototipo_seguimiento_agendas.jsx: factorRotacion).
export const DIAS_SEMANA = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

export function normalizarRotacion(semanas, inicio) {
  const n = Number(semanas);
  if (!Number.isInteger(n) || n < 2 || n > 12 || !DIAS_SEMANA.includes(inicio)) return null;
  return { semanas: n, inicio };
}

// Día bloqueado de cada semana del ciclo (índice 0 = semana 1).
export function diasBloqueados(rotacion) {
  if (!rotacion) return [];
  const i0 = DIAS_SEMANA.indexOf(rotacion.inicio);
  return Array.from({ length: rotacion.semanas }, (_, k) => DIAS_SEMANA[(((i0 - k) % 7) + 7) % 7]);
}

// Fracción de semanas del ciclo en que sí se hace una actividad de ese día.
export function factorRotacion(rotacion, dia) {
  if (!rotacion) return 1;
  const bloqueadas = diasBloqueados(rotacion).filter((d) => d === dia).length;
  return (rotacion.semanas - bloqueadas) / rotacion.semanas;
}

// La rotación solo afecta la jornada: las actividades Ley 15.076 (turno) no se descuentan.
export const esBloqueTurno = (b) => !!(b.isShift ?? b.esTurno) || /15\.?076/.test(b.ley || '');

export const rotacionDe = (p) => normalizarRotacion(p?.rotacionSemanas, p?.rotacionInicio);

// Ajuste por turno (regla vigente, más simple que la rotación detallada): quien tiene marcado
// "Tiene turno" programa una agenda semanal más larga porque el turno le bloquea un día distinto
// cada semana; en el ciclo de 6 semanas su jornada promedia 22 h. El reporte reduce sus horas de
// jornada a 22 h manteniendo la proporción de cada actividad. Si la agenda ya tiene 22 h o menos,
// no se toca.
export const HORAS_SEMANA_CON_TURNO = 22;
export const factorAjusteTurno = (horasJornada, objetivo = HORAS_SEMANA_CON_TURNO) => (horasJornada > objetivo ? objetivo / horasJornada : 1);
