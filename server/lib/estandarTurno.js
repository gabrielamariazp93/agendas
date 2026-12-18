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

let cache = null;
export function cargarEstandarTurno() {
  if (cache) return cache;
  const datos = JSON.parse(fs.readFileSync(ARCHIVO, 'utf8'));
  const urgencia = datos.produccionUrgencia ? proporcionUrgencia(datos.produccionUrgencia) : [];
  cache = new Map(datos.unidades.map((u) => {
    // "segunProduccion": las horas de atención se reparten entre las categorías de urgencia.
    const actividades = u.actividades.flatMap((a) => (a.segunProduccion && urgencia.length
      ? urgencia.filter((x) => x.proporcion > 0).map((x) => ({ proceso: a.proceso, actividad: x.actividad, horas: a.horas * x.proporcion }))
      : [a]));
    const total = actividades.reduce((s, a) => s + a.horas, 0);
    return [claveUnidad(u.unidad), { ...u, actividades, total }];
  }));
  return cache;
}

export const estandarDeUnidad = (unidad) => cargarEstandarTurno().get(claveUnidad(unidad)) || null;
