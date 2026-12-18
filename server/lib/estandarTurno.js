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

let cache = null;
export function cargarEstandarTurno() {
  if (cache) return cache;
  const datos = JSON.parse(fs.readFileSync(ARCHIVO, 'utf8'));
  cache = new Map(datos.unidades.map((u) => {
    const total = u.actividades.reduce((s, a) => s + a.horas, 0);
    return [claveUnidad(u.unidad), { ...u, total }];
  }));
  return cache;
}

export const estandarDeUnidad = (unidad) => cargarEstandarTurno().get(claveUnidad(unidad)) || null;
