// Extrae de la planilla Minsal ("Planilla programacion PM y PNM 20xx") lo necesario para que el
// sistema calcule el "Resumen Programación" con la misma lógica que la planilla:
//   - la hoja "Resumen Programación" (textos, fórmulas, formatos y celdas combinadas);
//   - los diccionarios de Id_Actividad (Diccionarios F:G médicas, J:K no médicas) y de
//     especialidades (C:D);
//   - el TIPO (C / NC) de "Listado Actividades" (clave proceso & especialidad|profesión & actividad).
// No copia la hoja RRHH ni ningún dato personal.
//
// Uso: node scripts/extraer_plantilla_resumen.mjs "<planilla.xlsx>" [periodo]
import fs from 'fs';
import path from 'path';
import XLSX from 'xlsx';

const [archivo, periodoArg] = process.argv.slice(2);
if (!archivo || !fs.existsSync(archivo)) {
  console.error('Uso: node scripts/extraer_plantilla_resumen.mjs "<planilla.xlsx>" [periodo]');
  process.exit(1);
}
const periodo = Number(periodoArg) || Number(path.basename(archivo).match(/20\d\d/)?.[0]) || 2027;
const wb = XLSX.readFile(archivo, { cellFormula: true, cellNF: true, sheets: ['Resumen Programación', 'Diccionarios', 'Listado Actividades'] });

const ws = wb.Sheets['Resumen Programación'];
if (!ws) throw new Error('La planilla no tiene la hoja "Resumen Programación".');
const celdas = {};
for (const [ref, c] of Object.entries(ws)) {
  if (ref[0] === '!') continue;
  if (c.f) celdas[ref] = { f: c.f, ...(c.z && c.z !== 'General' ? { z: c.z } : {}) };
  else if (c.v !== undefined && c.v !== '') celdas[ref] = { v: c.v, ...(c.z && c.z !== 'General' ? { z: c.z } : {}) };
}

// Como VLOOKUP exacto de Excel: sin distinguir mayúsculas, pero sin recortar espacios.
const clave = (t) => String(t ?? '').toLowerCase();
const tabla = (sheet, colNombre, colId) => {
  const out = {};
  for (const fila of XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 'A', defval: '' })) {
    const n = clave(fila[colNombre]);
    const id = fila[colId];
    if (n.trim() && id !== '' && !(n in out)) out[n] = id;
  }
  return out;
};

const salida = {
  origen: path.basename(archivo),
  periodo,
  extraido: new Date().toISOString(),
  resumen: { ref: ws['!ref'], merges: (ws['!merges'] || []).map((m) => XLSX.utils.encode_range(m)), celdas },
  diccionarios: {
    especialidades: tabla('Diccionarios', 'C', 'D'),
    actividadesMedicas: tabla('Diccionarios', 'F', 'G'),
    actividadesNoMedicas: tabla('Diccionarios', 'J', 'K'),
  },
  // "Listado Actividades": columna A = proceso & especialidad|profesión & actividad; F = TIPO.
  tipos: tabla('Listado Actividades', 'A', 'F'),
};
const destino = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'server', 'data', `plantillaResumenProgramacion${periodo}.json`);
fs.writeFileSync(destino, JSON.stringify(salida));
console.log(`Plantilla ${periodo}: ${Object.keys(celdas).length} celdas del resumen, ${Object.keys(salida.diccionarios.actividadesMedicas).length} actividades médicas, ${Object.keys(salida.diccionarios.actividadesNoMedicas).length} no médicas, ${Object.keys(salida.tipos).length} tipos → ${destino}`);
