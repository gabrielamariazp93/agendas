// Estándar de programación de los contratos Ley 15.076 (turno) por unidad de la Dotación: todos
// los médicos de una misma unidad quedan con la misma distribución de actividades, en proporción a
// las horas de su contrato (el estándar está definido para 28 h). Lo usan el resumen ministerial
// (planilla Minsal) y la nómina RRHH. Datos en server/data/estandarTurno15076.json.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizeText } from './hr.js';

const ARCHIVO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'estandarTurno15076.json');

// "U.PACIENTES CRITICOS ADULTOS" y "U. PACIENTES CRÍTICOS ADULTOS" son la misma unidad.
export const claveUnidad = (u) => normalizeText(u || '').replace(/[^A-Z0-9]/g, '');

// Proporción de cada actividad de urgencia (C1-C2, C3, C4-C5) según la producción histórica.
export function proporcionUrgencia(prod) {
  const porActividad = Object.entries(prod.actividades).map(([actividad, cats]) => [actividad, cats.reduce((s, c) => s + (prod.categorias[c] || 0), 0)]);
  const total = porActividad.reduce((s, [, n]) => s + n, 0);
  return porActividad.map(([actividad, n]) => ({ actividad, produccion: n, proporcion: total ? n / total : 0 }));
}

// Producción anual por actividad de urgencia (el periodo se lleva a 12 meses y lo sin categorizar
// se reparte en la misma proporción) y días disponibles de un contrato de turno, para calcular el
// rendimiento que hace que la proyección de la planilla calce con la producción histórica.
let datosCache = null;
const leer = () => (datosCache ||= JSON.parse(fs.readFileSync(ARCHIVO, 'utf8')));
export function produccionUrgenciaAnual() {
  const prod = leer().produccionUrgencia;
  if (!prod) return null;
  const categorizada = Object.values(prod.categorias).reduce((s, n) => s + n, 0);
  const factor = (12 / (prod.meses || 12)) * (categorizada ? (categorizada + (prod.sinCategorizacion || 0)) / categorizada : 1);
  return {
    diasDisponibles: prod.diasDisponiblesTurno || 333,
    porActividad: new Map(proporcionUrgencia(prod).map((x) => [x.actividad, x.produccion * factor])),
  };
}

let cache = null;
export function cargarEstandarTurno() {
  if (cache) return cache;
  const datos = leer();
  const urgencia = datos.produccionUrgencia ? proporcionUrgencia(datos.produccionUrgencia) : [];
  cache = new Map(datos.unidades.map((u) => {
    // "segunProduccion": las horas de atención se reparten entre las categorías de urgencia.
    const actividades = u.actividades.flatMap((a) => (a.segunProduccion && urgencia.length
      ? urgencia.filter((x) => x.proporcion > 0).map((x) => ({ proceso: a.proceso, actividad: x.actividad, horas: a.horas * x.proporcion, porProduccion: true }))
      : [a]));
    const total = actividades.reduce((s, a) => s + a.horas, 0);
    return [claveUnidad(u.unidad), { ...u, actividades, total }];
  }));
  return cache;
}

export const estandarDeUnidad = (unidad) => cargarEstandarTurno().get(claveUnidad(unidad)) || null;

// Estándar de enfermería por unidad (server/data/estandarEnfermeria.json): perfil de actividades
// (Hospitalizado) que se aplica en proporción a las horas del contrato de la enfermera(o).
const ARCHIVO_ENF = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'estandarEnfermeria.json');
let cacheEnf = null;
export function estandarEnfermeriaDeUnidad(unidad) {
  if (!cacheEnf) {
    const datos = JSON.parse(fs.readFileSync(ARCHIVO_ENF, 'utf8'));
    cacheEnf = new Map(Object.entries(datos.unidades).map(([u, perfil]) => {
      // Colación (2,5 h de las 44): se suma a Otras Actividades No Clínicas, o se agrega si el perfil no la tiene.
      const actividades = datos.perfiles[perfil].map((a) => ({ proceso: 'Hospitalizado', ...a }));
      const col = datos.colacion;
      if (col?.horas) {
        const oanc = actividades.find((a) => a.actividad === col.actividad);
        if (oanc) oanc.horas += col.horas;
        else actividades.push({ proceso: 'Hospitalizado', actividad: col.actividad, horas: col.horas });
      }
      return [claveUnidad(u), { perfil, actividades, total: actividades.reduce((s, a) => s + a.horas, 0) }];
    }));
  }
  return cacheEnf.get(claveUnidad(unidad)) || null;
}
// Contrato de enfermera(o) en la Dotación (planta profesional, cargo de enfermería).
export const esContratoEnfermeria = (c) => /ENFERMER/.test(normalizeText(c?.cargo || '')) && normalizeText(c?.planta || '') === 'PROFESIONALES';
