// "Resumen Programación" calculado en el sistema con la misma lógica que la planilla Minsal:
//   1. Cada fila de programación (las mismas de construirResumenMinisterial) se completa con las
//      columnas calculadas de "Programación Medica" / "Programación No Medica": Id_Actividad (J),
//      horas del contrato (N), horas RUN (P), delta (Q), producción 1er y 2do semestre (R, S) y
//      TIPO (V / U), con las fórmulas de la planilla y los datos de su hoja RRHH (Dotación).
//   2. Las fórmulas de la hoja "Resumen Programación" (extraídas de la planilla a
//      server/data/plantillaResumenProgramacion<periodo>.json) se evalúan sobre esas filas.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { crearEvaluador, colANum, numACol } from './formulaExcel.js';
import { DISPOSITIVOS } from './resumenMinisterial.js';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const plantillas = new Map();

export function cargarPlantillaResumen(periodo) {
  if (plantillas.has(periodo)) return plantillas.get(periodo);
  const candidatos = [periodo, periodo - 1, periodo + 1, 2027];
  for (const p of candidatos) {
    const archivo = path.join(DIR, '..', 'data', `plantillaResumenProgramacion${p}.json`);
    if (fs.existsSync(archivo)) {
      const t = JSON.parse(fs.readFileSync(archivo, 'utf8'));
      plantillas.set(periodo, t);
      return t;
    }
  }
  throw new Error('No hay plantilla del Resumen Programación (server/data/plantillaResumenProgramacion<periodo>.json).');
}

// Como VLOOKUP exacto de Excel: sin distinguir mayúsculas, pero sin recortar espacios.
const clave = (t) => String(t ?? '').toLowerCase();
const r0 = (x) => Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
const r1 = (x) => Math.sign(x) * Math.round(Math.abs(x) * 10 + 1e-9) / 10;

/**
 * Completa las filas con las columnas calculadas de la planilla.
 * @param filas     { medicos: [...], no_medicos: [...] } de construirResumenMinisterial
 * @param contratos HrContract del dispositivo (la hoja RRHH de su planilla)
 */
export function calcularFilasPlanilla({ filas, contratos, plantilla, dispositivo }) {
  const deis = DISPOSITIVOS.find((d) => d.id === dispositivo)?.deis;
  // RRHH: por RUT + correlativo (SUMIFS de la planilla) y por RUT.
  const porContrato = new Map();
  const horasRun = new Map();
  for (const c of contratos) {
    const k = `${c.rut}|${c.correlativo ?? ''}`;
    const a = porContrato.get(k) || { q: 0, desc: 0, ao: 0, ap: 0, turno: null, tieneDias: false };
    a.q += c.numeroHoras || 0;
    a.desc += c.minDescuentoSemanal || 0;
    a.ao += c.diasLaborales1 || 0;
    a.ap += c.diasLaborales2 || 0;
    a.tieneDias = a.tieneDias || c.diasLaborales1 != null;
    if (a.turno == null) a.turno = c.turnoTexto ?? (c.sistemaTurno ? 'Si' : 'No');
    porContrato.set(k, a);
    horasRun.set(String(c.rut), (horasRun.get(String(c.rut)) || 0) + (c.numeroHoras || 0));
  }
  const dic = plantilla.diccionarios;
  const sinDias = new Set();

  const completar = (lista, hoja) => {
    const medica = hoja === 'medicos';
    const actividades = medica ? dic.actividadesMedicas : dic.actividadesNoMedicas;
    // Q: suma de horas asignadas por RUT + correlativo.
    const asignadas = new Map();
    for (const f of lista) {
      const k = `${f.rut}|${f.correlativo ?? ''}`;
      asignadas.set(k, (asignadas.get(k) || 0) + (Number(f.horas) || 0));
    }
    return lista.map((f) => {
      const k = `${f.rut}|${f.correlativo ?? ''}`;
      const c = porContrato.get(k);
      const grupo = medica ? f.especialidad : f.profesion;
      const L = Number(f.horas) || 0;
      const M = Number(f.rend) || 0;
      const N = c ? c.q - r1(c.desc / 60) : 0;
      // La planilla decide el divisor con VLOOKUP(Id_Sirh; RRHH!A:R; 17): la columna 17 de A:R es Q
      // ("Horas efectivas al centro"), no R ("Sistema de Turno"), así que nunca vale "No" y divide
      // siempre por 7. Se replica tal cual para que el resultado sea el mismo que en la planilla.
      const div = 7;
      if (c && !c.tieneDias) sinDias.add(f.nombre);
      const prod = (dias) => (c ? r0((L / div) * M * dias) : (medica ? 'Falta T. contrato' : 'Falta T. contrato o Id_Deis'));
      return {
        ...f,
        idSirh: `${deis}_${f.rut}_${f.correlativo ?? ''}`,
        grupo,
        idActividad: actividades[clave(f.actividad)] ?? (medica ? 'Act. No Ident' : 'Act No enc.'),
        horasContratoPlanilla: N,
        horasRunPlanilla: horasRun.get(String(f.rut)) || 0,
        deltaPlanilla: (asignadas.get(k) || 0) - N,
        prod1: prod(c?.ao || 0),
        prod2: prod(c?.ap || 0),
        tipoPlanilla: plantilla.tipos[clave(`${f.proceso}${grupo}${f.actividad}`)] ?? 'No Encontrado',
        existeSirh: !!c,
      };
    });
  };
  return {
    medicos: completar(filas.medicos || [], 'medicos'),
    no_medicos: completar(filas.no_medicos || [], 'no_medicos'),
    sinDias: [...sinDias],
  };
}

// Columnas (letra de la planilla) que usan las fórmulas del Resumen.
const COLUMNAS_PM = { G: 'proceso', I: 'grupo', J: 'idActividad', K: 'actividad', L: 'horas', M: 'rend', R: 'prod1', S: 'prod2', V: 'tipoPlanilla', C: 'rut', E: 'correlativo' };
const COLUMNAS_NM = { G: 'proceso', I: 'grupo', J: 'idActividad', K: 'actividad', L: 'horas', M: 'rend', R: 'prod1', S: 'prod2', U: 'tipoPlanilla', C: 'rut', E: 'correlativo' };

/**
 * Evalúa la hoja "Resumen Programación" y devuelve la grilla para mostrarla.
 * @returns { ref, merges, celdas: { 'C5': { v, z?, f? } } }
 */
export function evaluarResumenPlanilla({ plantilla, filasPlanilla }) {
  const colsCache = new Map();
  const columna = (hoja, col) => {
    const id = `${hoja}|${col}`;
    if (colsCache.has(id)) return colsCache.get(id);
    const medica = /no medica/i.test(hoja) ? false : /medica/i.test(hoja) ? true : null;
    if (medica === null) throw new Error(`Hoja no soportada en el resumen: ${hoja}`);
    const mapa = medica ? COLUMNAS_PM : COLUMNAS_NM;
    const campo = mapa[col];
    if (!campo) throw new Error(`Columna ${col} de ${hoja} no soportada`);
    const lista = medica ? filasPlanilla.medicos : filasPlanilla.no_medicos;
    const valores = lista.map((f) => {
      const v = f[campo];
      return v === null || v === undefined ? '' : v;
    });
    colsCache.set(id, valores);
    return valores;
  };
  const { celdas } = plantilla.resumen;
  const ev = crearEvaluador({ celdas, columna, hojaPropia: 'Resumen Programación' });
  const salida = {};
  for (const [ref, c] of Object.entries(celdas)) {
    const v = c.f != null ? ev.valorCelda(ref) : c.v;
    salida[ref] = { v: v && typeof v === 'object' && 'error' in v ? (v.error || '#ERR') : v, ...(c.z ? { z: c.z } : {}), ...(c.f ? { f: true } : {}) };
  }
  return { ref: plantilla.resumen.ref, merges: plantilla.resumen.merges, celdas: salida };
}

export { colANum, numACol };
