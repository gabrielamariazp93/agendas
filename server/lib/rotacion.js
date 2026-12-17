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
// cada semana; en el ciclo de 6 semanas su jornada promedia las horas de su contrato Ley 19.664
// (22, 11, ...). El reporte reduce sus horas de jornada a esas horas manteniendo la proporción de
// cada actividad. Sin contrato 19.664 en la Dotación, o si la agenda ya no las supera, no se toca.
export const esLey19664 = (ley) => /19\.?664/.test(ley || '');
export const horasContrato19664 = (contratos = []) => contratos.filter((c) => esLey19664(c.ley)).reduce((s, c) => s + (Number(c.numeroHoras ?? c.horas) || 0), 0);
export const esLey15076 = (ley) => /15\.?076/.test(ley || '');
// Contrato de turno: Ley 15.076, u honorarios con "Sistema de Turno = Sí" en la Dotación. Un
// liberado de guardia (c.liberadoGuardia, marca de RRHH) conserva su contrato 15.076 pero es
// diurno: ninguno de sus contratos es de turno.
export const esContratoDeTurno = (c) => !c?.liberadoGuardia && (esLey15076(c?.ley) || (/HONORARIO/i.test(c?.ley || '') && !!c?.sistemaTurno));
// Contrato 15.076 que sí es turno (no jornada programable): excluye a los liberados de guardia.
export const esTurno15076 = (c) => esLey15076(c?.ley) && !c?.liberadoGuardia;
// Marca los contratos de los RUT liberados de guardia (sin modificar los originales).
export const marcarLiberados = (contratos, liberados) => (liberados?.size
  ? contratos.map((c) => (liberados.has(c.rut) ? { ...c, liberadoGuardia: true } : c))
  : contratos);
// Solo se ajusta a quien tiene a la vez contrato Ley 19.664 y un contrato de turno (los que
// programan así). Objetivo = suma de todas sus horas Ley 19.664 (p. ej. dos contratos de 11 h = 22 h).
export const objetivoAjusteTurno = (contratos = []) => (contratos.some(esContratoDeTurno) ?horasContrato19664(contratos) : 0);
// Cuarto turno (Ley 18.834, u honorarios no médicos, con "Sistema de Turno = Sí" en la Dotación):
// otro sistema que la residencia médica. El turno ES la jornada de su contrato (no va a un contrato
// aparte como la 15.076), así que sus bloques de turno cuentan como horas programadas y no se les
// aplica el ajuste de 6 semanas de la residencia.
export const esLey18834 = (ley) => /18\.?834/.test(ley || '');
export const esCuartoTurno = (c) => !c?.liberadoGuardia && !!c?.sistemaTurno
  && (esLey18834(c?.ley) || /HONORARIO/i.test(c?.ley || ''));
// Tipo de turno de la persona según sus contratos: 'residencia' (19.664 + contrato de turno),
// 'cuarto' (Ley 18.834 con sistema de turno) o null.
export function tipoTurno(contratos = []) {
  if (contratos.some((c) => esLey19664(c.ley)) && contratos.some(esContratoDeTurno)) return 'residencia';
  if (contratos.some(esCuartoTurno)) return 'cuarto';
  return null;
}
export const factorAjusteTurno =(horasJornada, objetivo) => (objetivo > 0 && horasJornada > objetivo ? objetivo / horasJornada : 1);
