import * as XLSX from 'xlsx';

// Quita tildes, pasa a mayúsculas y colapsa espacios — se usa tanto para encontrar columnas por
// nombre de encabezado (tolerante a variaciones entre cortes) como para el cruce por nombre
// cuando un profesional todavía no tiene RUT guardado.
export function normalizeText(value) {
  return (value ?? '')
    .toString()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// RUT normalizado: solo dígitos, sin puntos/guión/DV. El DV se guarda aparte.
export function normalizeRut(rutRaw) {
  if (rutRaw === null || rutRaw === undefined) return '';
  return rutRaw.toString().replace(/\D/g, '').replace(/^0+/, '');
}

function findColumnIndex(headerRow, fragments) {
  for (let i = 0; i < headerRow.length; i += 1) {
    const normalized = normalizeText(headerRow[i]);
    if (fragments.some((f) => normalized.includes(normalizeText(f)))) return i;
  }
  return -1;
}

function excelDateToJsDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// Encuentra la hoja de detalle del reporte de Dotación — su nombre cambia cada corte
// ("Dotacion Julio 2026", "Dotacion Agosto 2026", ...), así que se busca por prefijo en vez de
// hardcodear un mes.
function findDotacionSheetName(workbook) {
  const match = workbook.SheetNames.find((name) => normalizeText(name).startsWith('DOTACION'));
  if (match) return match;
  // Sin hoja "Dotación" (ej. el reporte mensual trae "DATOS" + tablas dinámicas): la hoja cuya
  // primera fila tiene las columnas Rut y Descripción Planta.
  const conColumnas = workbook.SheetNames.find((name) => {
    const ws = workbook.Sheets[name];
    if (!ws?.['!ref']) return false;
    const rango = XLSX.utils.decode_range(ws['!ref']);
    const h = [];
    for (let c = rango.s.c; c <= rango.e.c; c += 1) h.push(normalizeText(ws[XLSX.utils.encode_cell({ r: rango.s.r, c })]?.v));
    return h.includes('RUT') && h.some((x) => x.includes('DESCRIPCION PLANTA'));
  });
  return conColumnas || workbook.SheetNames[workbook.SheetNames.length - 1];
}

// Planta (como en el reporte de Dotación) a partir del título profesional de la hoja RRHH.
function plantaDesdeTitulo(titulo) {
  const t = normalizeText(titulo);
  if (/DENTISTA|ODONTOLOG/.test(t)) return 'ODONTOLOGOS';
  if (/MEDICO\(A\) CIRUJANO|^MEDICO/.test(t)) return 'MEDICOS';
  if (/FARMACEUTIC/.test(t)) return 'FARMACEUTICOS';
  return 'PROFESIONALES';
}

// "19.664" (número en Excel) -> "LEY 19.664", igual que en el reporte de Dotación.
function leyDesdeCelda(valor) {
  if (valor === null || valor === undefined || valor === '') return '';
  if (typeof valor === 'number') return `LEY ${valor.toFixed(3)}`;
  const t = String(valor).trim();
  return /^\d+[.,]\d+$/.test(t) ? `LEY ${t.replace(',', '.')}` : t.toUpperCase();
}

// Observaciones de la hoja RRHH: LG = liberado de guardia, PAO = periodo asistencial obligatorio,
// BECA = becario. Otro texto se guarda tal cual (recortado).
export function observacionRrhh(valor) {
  // Sin puntos ni símbolos: "P.A.O." = "PAO".
  const t = normalizeText(valor).replace(/[^A-Z0-9 ]+/g, '').trim();
  if (!t) return null;
  if (/\bLG\b|LIBERAD/.test(t)) return 'LG';
  if (/\bPAO\b|PERIODO ASISTENCIAL/.test(t)) return 'PAO';
  if (/\bBECA|BECARI/.test(t)) return 'BECA';
  return String(valor).trim().slice(0, 60);
}

// Hoja "RRHH" de la planilla de programación Minsal (una por establecimiento): el encabezado está
// en la fila que contiene "RUT Programable" y solo trae a los profesionales a programar.
function parseHojaRrhhProgramacion(workbook, sheetName) {
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: true, defval: null });
  const hi = rows.findIndex((r) => (r || []).some((h) => normalizeText(h) === 'RUT PROGRAMABLE'));
  const header = rows[hi];
  const exacto = (nombre) => header.findIndex((h) => normalizeText(h) === normalizeText(nombre));
  const col = {
    deis: exacto('ID_DEIS'),
    rut: exacto('RUT Programable'),
    rutTit: exacto('RUT_TIT'),
    dv: exacto('DV'),
    dvTit: exacto('DV_TIT'),
    nombre: exacto('Nombre'),
    ley: exacto('LEY'),
    correlativo: exacto('Correlativo Contrato'),
    unidad: exacto('Unidad'),
    titulo: findColumnIndex(header, ['Titulo Profesional']),
    especialidad: findColumnIndex(header, ['Especialidad SIS']),
    horasContrato: findColumnIndex(header, ['Hrs Semanales contratadas']),
    horasEfectivas: findColumnIndex(header, ['Horas efectivas al centro']),
    turno: findColumnIndex(header, ['Sistema de Turno']),
    // "Observaciones debe Identificar (Liberado de Guardia (LG)/Periodo Asistencial Obligatorio(PAO)/Becario (BECA))"
    observacion: findColumnIndex(header, ['Observaciones']),
    // Para calcular como la planilla: descuentos semanales (min) y días laborales por semestre
    // (columnas calculadas por la planilla; se leen con su último valor guardado en Excel).
    lactancia: findColumnIndex(header, ['Tiempo de Lactancia']),
    colacion: findColumnIndex(header, ['Tiempo de colación', 'Tiempo de colacion']),
    gremial: findColumnIndex(header, ['Tiempo de permiso gremial']),
    dias1: findColumnIndex(header, ['Días Laborales 1 Sem', 'Dias Laborales 1 Sem']),
    dias2: findColumnIndex(header, ['Días Laborales 2 Sem', 'Dias Laborales 2 Sem']),
  };
  const faltan = ['rut', 'nombre', 'ley', 'titulo'].filter((k) => col[k] === -1);
  if (faltan.length) throw new Error(`No se encontraron las columnas: ${faltan.join(', ')} en la hoja "${sheetName}".`);

  const num = (v) => (v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  const contracts = [];
  const deis = new Set();
  // Un titular con dos ausencias seguidas (ej. licencia maternal + postnatal parental) aparece en
  // dos filas con el mismo reemplazante y el mismo contrato: es un solo contrato, no dos.
  const vistos = new Set();
  for (const row of rows.slice(hi + 1)) {
    if (!row) continue;
    const rutRaw = row[col.rut] ?? (col.rutTit !== -1 ? row[col.rutTit] : null);
    const nombre = row[col.nombre];
    if (!rutRaw || !nombre) continue; // filas con fórmulas vacías al final de la hoja
    const claveContrato = [col.rutTit !== -1 ? normalizeRut(row[col.rutTit]) : '', normalizeRut(rutRaw),
      col.correlativo !== -1 ? String(row[col.correlativo] ?? '').trim() : '', leyDesdeCelda(row[col.ley])].join('|');
    if (vistos.has(claveContrato)) continue;
    vistos.add(claveContrato);
    if (col.deis !== -1 && row[col.deis] != null) deis.add(Number(row[col.deis]));
    const horasContrato = col.horasContrato !== -1 ? num(row[col.horasContrato]) : null;
    const horasEfectivas = col.horasEfectivas !== -1 ? num(row[col.horasEfectivas]) : null;
    const titulo = String(row[col.titulo] ?? '').trim();
    contracts.push({
      rut: normalizeRut(rutRaw),
      dv: String((row[col.rut] != null ? row[col.dv] : row[col.dvTit]) ?? '').trim(),
      correlativo: col.correlativo !== -1 && row[col.correlativo] != null ? String(row[col.correlativo]).trim() : null,
      nombreFuncionario: String(nombre).trim(),
      planta: plantaDesdeTitulo(titulo),
      calidadJuridica: '',
      ley: leyDesdeCelda(row[col.ley]),
      // Horas a programar = horas efectivas al centro (un contrato puede tener 0 efectivas en este
      // establecimiento); las contratadas quedan aparte.
      numeroHoras: horasEfectivas ?? horasContrato,
      horasContrato,
      sistemaTurno: col.turno !== -1 && normalizeText(row[col.turno]) === 'SI',
      // Texto tal cual (Si / No / Honorario por prestación): la producción divide por 5 días si es
      // "No" y por 7 en otro caso.
      turnoTexto: col.turno !== -1 && row[col.turno] != null ? String(row[col.turno]).trim() || null : null,
      minDescuentoSemanal: ['lactancia', 'colacion', 'gremial'].some((k) => col[k] !== -1)
        ? ['lactancia', 'colacion', 'gremial'].reduce((sum, k) => sum + (col[k] !== -1 ? num(row[col[k]]) || 0 : 0), 0)
        : null,
      diasLaborales1: col.dias1 !== -1 ? num(row[col.dias1]) : null,
      diasLaborales2: col.dias2 !== -1 ? num(row[col.dias2]) : null,
      observacion: col.observacion !== -1 ? observacionRrhh(row[col.observacion]) : null,
      unidadDescripcion: col.unidad !== -1 ? String(row[col.unidad] ?? '').trim() || null : null,
      cargo: titulo || null,
      funcionDescripcion: col.especialidad !== -1 ? String(row[col.especialidad] ?? '').trim() || null : null,
      fechaInicioContrato: null,
      fechaTerminoContrato: null,
      transitorio: false,
    });
  }
  return { sheetName, contracts, deis: [...deis] };
}

export function parseDotacionWorkbook(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  // Planilla de programación Minsal: la dotación es su hoja "RRHH".
  const hojaRrhh = workbook.SheetNames.find((n) => normalizeText(n) === 'RRHH');
  if (hojaRrhh) return parseHojaRrhhProgramacion(workbook, hojaRrhh);
  const sheetName = findDotacionSheetName(workbook);
  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null });

  if (rows.length === 0) {
    throw new Error(`La hoja "${sheetName}" está vacía.`);
  }

  const headerRow = rows[0];
  const col = {
    rut: findColumnIndex(headerRow, ['Rut']),
    dv: findColumnIndex(headerRow, ['Dv']),
    // Exacto: "Correl. Informe", "Correl. Planta" y "Corr. Contrato del Reemplazado" son otra cosa.
    correlativo: headerRow.findIndex((h) => normalizeText(h) === 'CORRELATIVO'),
    correlativo: headerRow.findIndex((h) => normalizeText(h) === 'CORRELATIVO'),
    nombre: findColumnIndex(headerRow, ['Nombre Funcionario']),
    planta: findColumnIndex(headerRow, ['Descripcion Planta']),
    calidad: findColumnIndex(headerRow, ['Calidad Juridica']),
    ley: findColumnIndex(headerRow, ['Ley']),
    horas: findColumnIndex(headerRow, ['Numero horas']),
    unidad: findColumnIndex(headerRow, ['Descripcion Unidad']),
    cargo: findColumnIndex(headerRow, ['Descripcion Cargo']),
    funcion: findColumnIndex(headerRow, ['Descripcion Funcion']),
    fechaInicio: findColumnIndex(headerRow, ['Fecha Inicio Contrato']),
    fechaTermino: findColumnIndex(headerRow, ['Fecha Termino Contrato']),
    transitorio: findColumnIndex(headerRow, ['Transitorio']),
  };

  const requiredCols = ['rut', 'nombre', 'planta', 'ley'];
  const missing = requiredCols.filter((key) => col[key] === -1);
  if (missing.length > 0) {
    throw new Error(`No se encontraron las columnas: ${missing.join(', ')} en la hoja "${sheetName}".`);
  }

  const contracts = [];
  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (!row || row.every((v) => v === null || v === '')) continue;
    const rutRaw = row[col.rut];
    const nombre = row[col.nombre];
    if (!rutRaw || !nombre) continue;

    const numeroHorasRaw = col.horas !== -1 ? row[col.horas] : null;
    const numeroHoras = typeof numeroHorasRaw === 'number' ? numeroHorasRaw : Number(numeroHorasRaw);

    contracts.push({
      rut: normalizeRut(rutRaw),
      dv: col.dv !== -1 ? String(row[col.dv] ?? '').trim() : '',
      correlativo: col.correlativo !== -1 && row[col.correlativo] != null ? String(row[col.correlativo]).trim() : null,
      correlativo: col.correlativo !== -1 && row[col.correlativo] != null ? String(row[col.correlativo]).trim() : null,
      nombreFuncionario: String(nombre).trim(),
      planta: col.planta !== -1 ? normalizeText(row[col.planta]) : '',
      calidadJuridica: col.calidad !== -1 ? String(row[col.calidad] ?? '').trim() : '',
      ley: col.ley !== -1 ? String(row[col.ley] ?? '').trim() : '',
      numeroHoras: Number.isFinite(numeroHoras) ? numeroHoras : null,
      unidadDescripcion: col.unidad !== -1 ? String(row[col.unidad] ?? '').trim() || null : null,
      cargo: col.cargo !== -1 ? String(row[col.cargo] ?? '').trim() || null : null,
      funcionDescripcion: col.funcion !== -1 ? String(row[col.funcion] ?? '').trim() || null : null,
      fechaInicioContrato: col.fechaInicio !== -1 ? excelDateToJsDate(row[col.fechaInicio]) : null,
      fechaTerminoContrato: col.fechaTermino !== -1 ? excelDateToJsDate(row[col.fechaTermino]) : null,
      transitorio: col.transitorio !== -1 ? normalizeText(row[col.transitorio]) === 'S' : false,
    });
  }

  return { sheetName, contracts };
}
