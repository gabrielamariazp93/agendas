// Llena la planilla ministerial original ("Planilla programacion PM y PNM 20xx") con la programación
// del sistema: escribe solo las columnas de ingreso de "Programación Medica" y "Programación No
// Medica" (Id_Deis, RUT, DV, correlativo, proceso, especialidad/profesión, actividad, horas y
// rendimiento). Las fórmulas de la planilla (nombre desde RRHH, horas de contrato, delta,
// producción) y la hoja "Resumen Programación" quedan intactas y Excel las recalcula al abrir, así
// el resumen sale con la misma lógica que la planilla.
//
// Se edita el XML del libro directamente para no perder formatos, validaciones ni fórmulas.
import XLSX from 'xlsx';

const { CFB } = XLSX;

// Columnas de ingreso por hoja (clave = campo de las filas de construirResumenMinisterial).
const HOJAS_PLANILLA = [
  {
    id: 'medicos', nombre: 'Programación Medica',
    columnas: { B: 'deis', C: 'rut', D: 'dv', E: 'correlativo', G: 'proceso', I: 'especialidad', K: 'actividad', L: 'horas', M: 'rend' },
  },
  {
    id: 'no_medicos', nombre: 'Programación No Medica',
    columnas: { B: 'deis', C: 'rut', D: 'dv', E: 'correlativo', G: 'proceso', I: 'profesion', K: 'actividad', L: 'horas', M: 'rend' },
  },
];

const escaparXml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colANum = (col) => [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const colDeRef = (ref) => ref.match(/^[A-Z]+/)[0];

function entrada(cfb, ruta) {
  const e = CFB.find(cfb, ruta);
  if (!e) throw new Error(`La planilla no tiene ${ruta}.`);
  return e;
}
const leerTexto = (cfb, ruta) => Buffer.from(entrada(cfb, ruta).content).toString('utf8');
function escribirTexto(cfb, ruta, texto) {
  entrada(cfb, ruta).content = Buffer.from(texto, 'utf8');
}

// Ruta del XML de cada hoja por su nombre visible (workbook.xml + sus relaciones).
function rutasDeHojas(cfb) {
  const wb = leerTexto(cfb, '/xl/workbook.xml');
  const rels = leerTexto(cfb, '/xl/_rels/workbook.xml.rels');
  const destino = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => {
    const id = m[0].match(/\bId="([^"]+)"/)?.[1];
    const target = m[0].match(/\bTarget="([^"]+)"/)?.[1] || '';
    return [id, target.startsWith('/') ? target : `/xl/${target}`];
  }));
  const desescapar = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  return new Map([...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => [
    desescapar(m[0].match(/\bname="([^"]*)"/)?.[1] || ''),
    destino.get(m[0].match(/\br:id="([^"]+)"/)?.[1]),
  ]));
}

// Celda con un valor (número o texto en línea), conservando su estilo.
function celda(ref, estilo, valor) {
  const s = estilo ? ` s="${estilo}"` : '';
  if (valor === '' || valor == null) return `<c r="${ref}"${s}/>`;
  if (typeof valor === 'number' && Number.isFinite(valor)) return `<c r="${ref}"${s}><v>${valor}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escaparXml(valor)}</t></is></c>`;
}

// Reemplaza (o inserta en orden de columna) las celdas de ingreso de una fila.
function fijarCeldas(contenido, fila, valores) {
  let out = contenido;
  for (const [col, valor] of Object.entries(valores)) {
    const ref = `${col}${fila}`;
    const re = new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</c>)`);
    const actual = out.match(re);
    if (actual) {
      const estilo = actual[0].match(/^<c [^>]*?\bs="(\d+)"/)?.[1];
      out = out.replace(re, () => celda(ref, estilo, valor));
      continue;
    }
    if (valor === '' || valor == null) continue;
    // No existe: va antes de la primera celda de una columna posterior.
    const n = colANum(col);
    let pos = out.length;
    for (const m of out.matchAll(/<c r="([A-Z]+)\d+"/g)) {
      if (colANum(m[1]) > n) { pos = m.index; break; }
    }
    out = out.slice(0, pos) + celda(ref, null, valor) + out.slice(pos);
  }
  return out;
}

// Fila nueva copiando las fórmulas de la fila 2 (sin fórmulas compartidas ni valores en caché) y
// cambiando sus referencias relativas de la fila 2 a la nueva.
function filaDesdeModelo(modelo, fila) {
  const moverRef = (f) => f.replace(/(?<![A-Za-z0-9_$.])(\$?[A-Z]{1,3})2(?![0-9(])/g, `$1${fila}`);
  const atributos = modelo.atributos.replace(/\br="2"/, `r="${fila}"`);
  const celdas = modelo.celdas.map(({ col, estilo, tipo, formula }) => {
    const s = estilo ? ` s="${estilo}"` : '';
    if (formula == null) return `<c r="${col}${fila}"${s}/>`;
    const t = tipo === 'str' ? ' t="str"' : '';
    return `<c r="${col}${fila}"${s}${t}><f>${moverRef(formula)}</f></c>`;
  });
  return `<row${atributos}>${celdas.join('')}</row>`;
}

// Inserta (o reemplaza si está vacía) la fórmula de la fila 2 en cada columna que no la tenga.
function completarFormulas(contenido, fila, conFormula) {
  let out = contenido;
  const moverRef = (f) => f.replace(/(?<![A-Za-z0-9_$.])(\$?[A-Z]{1,3})2(?![0-9(])/g, `$1${fila}`);
  for (const { col, estilo, tipo, formula } of conFormula) {
    const ref = `${col}${fila}`;
    const re = new RegExp(`<c r="${ref}"(?:\\s[^>]*?)?(?:/>|>[\\s\\S]*?</c>)`);
    const actual = out.match(re);
    if (actual && /<f\b/.test(actual[0])) continue;
    const s = actual?.[0].match(/^<c [^>]*?\bs="(\d+)"/)?.[1] || estilo;
    const nueva = `<c r="${ref}"${s ? ` s="${s}"` : ''}${tipo === 'str' ? ' t="str"' : ''}><f>${moverRef(formula)}</f></c>`;
    if (actual) { out = out.replace(re, () => nueva); continue; }
    const n = colANum(col);
    let pos = out.length;
    for (const m of out.matchAll(/<c r="([A-Z]+)\d+"/g)) {
      if (colANum(m[1]) > n) { pos = m.index; break; }
    }
    out = out.slice(0, pos) + nueva + out.slice(pos);
  }
  return out;
}

function modeloDeFila2(xml) {
  const fila2 = xml.match(/<row r="2"([^>]*)>([\s\S]*?)<\/row>/);
  if (!fila2) throw new Error('La hoja no tiene la fila 2 de fórmulas.');
  const celdas = [...fila2[2].matchAll(/<c r="([A-Z]+)2"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((m) => {
    const fm = (m[3] || '').match(/<f\b[^>]*>([\s\S]*?)<\/f>/);
    return {
      col: m[1],
      estilo: m[2].match(/\bs="(\d+)"/)?.[1] || null,
      tipo: m[2].match(/\bt="(\w+)"/)?.[1] || null,
      formula: fm ? fm[1] : null,
    };
  });
  return { atributos: ` r="2"${fila2[1].replace(/\s*\br="2"/, '')}`, celdas };
}

function llenarHoja(xml, columnas, filas) {
  const ultimaPlantilla = Math.max(...[...xml.matchAll(/<row r="(\d+)"/g)].map((m) => Number(m[1])));
  const ultima = Math.max(ultimaPlantilla, filas.length + 1);
  // DV y correlativo numéricos van como número, igual que en la hoja RRHH (los cruces los comparan).
  const comoEnRrhh = (v) => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v);
  const valoresDe = (i) => Object.fromEntries(Object.entries(columnas).map(([col, campo]) => [col, i < filas.length ? comoEnRrhh(filas[i][campo]) : '']));

  // Filas existentes: se reemplazan las columnas de ingreso (y se limpian las que sobran). Si a una
  // fila de la plantilla le falta alguna fórmula (pasa en la hoja original), se completa con la de
  // la fila 2 para que todo lo escrito se calcule.
  const modelo = modeloDeFila2(xml);
  const conFormula = modelo.celdas.filter((c) => c.formula != null);
  let out = xml.replace(/<row r="(\d+)"([^>]*?)(\/>|>([\s\S]*?)<\/row>)/g, (todo, n, attrs, cierre, contenido) => {
    const fila = Number(n);
    if (fila < 2) return todo;
    let nuevo = fijarCeldas(contenido || '', fila, valoresDe(fila - 2));
    if (fila > 2) nuevo = completarFormulas(nuevo, fila, conFormula);
    return `<row r="${n}"${attrs}>${nuevo}</row>`;
  });

  // Más filas que la plantilla: se agregan copiando las fórmulas de la fila 2.
  if (ultima > ultimaPlantilla) {
    const nuevas = [];
    for (let fila = ultimaPlantilla + 1; fila <= ultima; fila += 1) {
      nuevas.push(fijarCeldas(filaDesdeModelo(modelo, fila), fila, valoresDe(fila - 2)));
    }
    out = out.replace('</sheetData>', `${nuevas.join('')}</sheetData>`);
    out = out.replace(/<dimension ref="([A-Z]+\d+):([A-Z]+)\d+"/, `<dimension ref="$1:$2${ultima}"`);
    out = out.replace(/<autoFilter ref="([A-Z]+\d+):([A-Z]+)\d+"/, `<autoFilter ref="$1:$2${ultima}"`);
  }
  return { xml: out, filasPlantilla: ultimaPlantilla - 1, filasEscritas: filas.length };
}

// DEIS de la planilla: del nombre del archivo ("... - 105100.xlsx") o de la hoja RRHH.
export function deisDePlanilla(buffer, nombreArchivo = '') {
  const delNombre = String(nombreArchivo).match(/\b(\d{6})\b/);
  if (delNombre) return Number(delNombre[1]);
  const wb = XLSX.read(buffer, { type: 'buffer', sheets: ['RRHH'], sheetRows: 3 });
  const ws = wb.Sheets.RRHH;
  const v = ws && ws.B2 && Number(ws.B2.v);
  return Number.isInteger(v) ? v : null;
}

/**
 * @param buffer  planilla Minsal original (.xlsx)
 * @param filas   { medicos: [...], no_medicos: [...] } — filas de construirResumenMinisterial
 * @returns { buffer, detalle: [{ hoja, filasEscritas, filasPlantilla }] }
 */
export function llenarPlanillaMinsal(buffer, filas) {
  const cfb = CFB.read(buffer, { type: 'buffer' });
  const rutas = rutasDeHojas(cfb);
  const faltan = HOJAS_PLANILLA.filter((h) => !rutas.get(h.nombre)).map((h) => h.nombre);
  if (faltan.length) throw new Error(`No es la planilla de programación PM y PNM: le faltan las hojas ${faltan.join(' y ')}.`);

  const detalle = [];
  for (const h of HOJAS_PLANILLA) {
    const ruta = rutas.get(h.nombre);
    const r = llenarHoja(leerTexto(cfb, ruta), h.columnas, filas[h.id] || []);
    escribirTexto(cfb, ruta, r.xml);
    detalle.push({ hoja: h.nombre, filasEscritas: r.filasEscritas, filasPlantilla: r.filasPlantilla });
  }

  // Que Excel recalcule todo al abrir (las fórmulas traen valores de la planilla vacía) y que
  // reconstruya la cadena de cálculo.
  let wbXml = leerTexto(cfb, '/xl/workbook.xml');
  wbXml = /<calcPr\b/.test(wbXml)
    ? wbXml.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, attrs, cierre) => `<calcPr${attrs.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${cierre}>`)
    : wbXml.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  escribirTexto(cfb, '/xl/workbook.xml', wbXml);
  if (CFB.find(cfb, '/xl/calcChain.xml')) {
    CFB.utils.cfb_del(cfb, '/xl/calcChain.xml');
    escribirTexto(cfb, '/[Content_Types].xml', leerTexto(cfb, '/[Content_Types].xml').replace(/<Override PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ''));
    escribirTexto(cfb, '/xl/_rels/workbook.xml.rels', leerTexto(cfb, '/xl/_rels/workbook.xml.rels').replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ''));
  }

  return { buffer: Buffer.from(CFB.write(cfb, { fileType: 'zip', type: 'buffer', compression: true })), detalle };
}
