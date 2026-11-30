import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import { normalizeText } from './hr.js';

// Resumen de programación en formato ministerial: una fila por profesional × proceso × especialidad
// × actividad, con las horas semanales programadas y el cruce contra el contrato de RRHH (Dotación).
// Tres hojas: médicos, profesionales no médicos y odontólogos.
//
// Las columnas de producción semestral las calcula la planilla ministerial: aquí van vacías para
// no pisar sus fórmulas. Los códigos ID_Especialidad / Id_Actividad salen de
// server/data/codigosMinisteriales.json (se llenan con la tabla oficial).

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ARCHIVO_CODIGOS = path.join(DIR, '..', 'data', 'codigosMinisteriales.json');
const ARCHIVO_EQUIVALENCIAS = path.join(DIR, '..', 'data', 'equivalenciasMinisteriales.json');

// Clave de comparación: sin tildes/mayúsculas, espacios colapsados y sin espacios junto a ( ) / :
// (el catálogo y la tabla oficial difieren en detalles como "(SM)(incluye" vs "(SM) (incluye").
export const claveCodigo = (t) => normalizeText(t).replace(/\s*([()/:.,])\s*/g, '$1');

function cargarCodigos() {
  const norm = (obj) => new Map(Object.entries(obj || {}).map(([k, v]) => [claveCodigo(k), v]));
  const leer = (archivo) => { try { return JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { return {}; } };
  const raw = leer(ARCHIVO_CODIGOS);
  const eq = leer(ARCHIVO_EQUIVALENCIAS);
  return {
    especialidades: norm(raw.especialidades),
    medicas: norm(raw.actividadesMedicas),
    noMedicas: norm(raw.actividadesNoMedicas),
    eqMedicas: norm(eq.medicas),
    eqNoMedicas: norm(eq.noMedicas),
  };
}

// Equivalencia de criterio (actividad del catálogo sin código oficial directo), por servicio.
// Devuelve { id, oficial } (nombre oficial de la tabla, para mostrarlo en la columna Actividad).
function equivalencia(regla, servicio) {
  if (regla == null) return null;
  if (typeof regla === 'number') return { id: regla, oficial: null };
  const s = regla.porServicio?.[servicio];
  if (s != null) return typeof s === 'number' ? { id: s, oficial: null } : { id: s.id, oficial: s.oficial || null };
  return regla.defecto != null ? { id: regla.defecto, oficial: regla.oficial || null } : null;
}

// Médicos (y odontólogos, que la tabla oficial no separa) usan la tabla de actividades médicas;
// el resto la de profesionales no médicos. Si no está en la propia, se prueba en la otra y
// después en las equivalencias acordadas.
function idActividad(codigos, hoja, actividad, servicio) {
  const k = claveCodigo(actividad);
  const noMed = hoja === 'no_medicos';
  const [propia, otra] = noMed ? [codigos.noMedicas, codigos.medicas] : [codigos.medicas, codigos.noMedicas];
  const directo = propia.get(k) ?? otra.get(k);
  if (directo != null) return { id: directo, nombre: actividad };
  const eq = equivalencia((noMed ? codigos.eqNoMedicas : codigos.eqMedicas).get(k), servicio);
  return eq ? { id: eq.id, nombre: eq.oficial || actividad } : { id: '', nombre: actividad };
}

export const HOJAS = [
  { id: 'medicos', nombre: 'Médicos' },
  { id: 'no_medicos', nombre: 'Profesionales no médicos' },
  { id: 'odontologos', nombre: 'Odontólogos' },
];

export function hojaDeProfesion(tipo) {
  const t = normalizeText(tipo);
  if (/ODONTOLOG|DENTISTA/.test(t)) return 'odontologos';
  if (/MEDICO\(A\) CIRUJANO|^MEDICO/.test(t)) return 'medicos';
  return 'no_medicos';
}

// Contratos que corresponden a cada hoja cuando un RUT tiene más de uno: el médico se programa
// sobre sus contratos de ley médica (19.664 / 15.076); el resto, sobre los demás.
const esLeyMedica = (ley) => /19\.?664|15\.?076/.test(ley || '');

// Dispositivos: cada uno tiene su propio archivo de Dotación y su propio resumen ministerial.
// Odontología usa el DEIS del hospital, pero su dotación y su reporte van aparte.
export const DISPOSITIVOS = [
  { id: 'HOSPITAL', nombre: 'Hospital (especialidades y otros profesionales)', corto: 'Hospital', deis: 105100 },
  { id: 'CESAM_CENTRO', nombre: 'CESAM Centro', corto: 'CESAM Centro', deis: 201323 },
  { id: 'CESAM_CIAS', nombre: 'CESAM Las Compañías', corto: 'CESAM Las Compañías', deis: 201326 },
  { id: 'ODONTOLOGIA', nombre: 'Odontología', corto: 'Odontología', deis: 105100 },
];
export const DISPOSITIVO_IDS = DISPOSITIVOS.map((d) => d.id);
const DEIS_POR_DISPOSITIVO = Object.fromEntries(DISPOSITIVOS.map((d) => [d.id, d.deis]));

// Dispositivo de una fila de agenda: los CESAM por su servicio; los odontólogos (de cualquier
// servicio del hospital) van a Odontología; el resto, al hospital.
export function dispositivoDeFila(servicio, hoja) {
  const t = normalizeText(servicio);
  if (/CESAM/.test(t) && /CENTRO/.test(t)) return 'CESAM_CENTRO';
  if (/CESAM/.test(t) && /COMPANIAS/.test(t)) return 'CESAM_CIAS';
  if (hoja === 'odontologos') return 'ODONTOLOGIA';
  return 'HOSPITAL';
}

// Encabezados tal como en las hojas "Programación Medica" / "Programación No Medica" de la planilla
// Minsal (Id_Sirh = Id_Deis_RUT_Correlativo, igual que su fórmula). Odontólogos usa el de médicos.
const COLUMNAS_MEDICOS = [
  { key: 'idSirh', titulo: 'Id_Sirh', ancho: 18 },
  { key: 'deis', titulo: 'Id_Deis', ancho: 9 },
  { key: 'rut', titulo: 'RUTSDV', ancho: 11 },
  { key: 'dv', titulo: 'DV', ancho: 4 },
  { key: 'correlativo', titulo: 'Correlativo contrato', ancho: 11 },
  { key: 'nombre', titulo: 'Nombre Profesional', ancho: 34 },
  { key: 'proceso', titulo: 'Proceso', ancho: 14 },
  { key: 'idEsp', titulo: 'ID_Especialidad', ancho: 12 },
  { key: 'especialidad', titulo: 'Especialidad', ancho: 30 },
  { key: 'idAct', titulo: 'Id_Actividad', ancho: 10 },
  { key: 'actividad', titulo: 'Actividad', ancho: 48 },
  { key: 'horas', titulo: 'Horas asignadas', ancho: 10 },
  { key: 'rend', titulo: 'Rendimiento por Hora', ancho: 11 },
  { key: 'horasContrato', titulo: 'Total Horas semanales del contrato', ancho: 11 },
  { key: 'pct', titulo: '% asignado del contrato', ancho: 10 },
  { key: 'horasRun', titulo: 'Total horas semanales contratadas RUN', ancho: 11 },
  { key: 'delta', titulo: 'Delta contrato vs programado', ancho: 11 },
  { key: 'vacio', titulo: 'Producción 1 Sem', ancho: 12 },
  { key: 'vacio', titulo: 'Producción 2 Sem', ancho: 12 },
  { key: 'vacio', titulo: 'M. General', ancho: 10 },
  { key: 'requiereRend', titulo: 'Requiere rendimiento', ancho: 10 },
  { key: 'tipoAct', titulo: 'TIPO', ancho: 6 },
];
const COLUMNAS_NO_MEDICOS = [
  { key: 'idSirh', titulo: 'Id_Sirh', ancho: 18 },
  { key: 'deis', titulo: 'Id_Deis', ancho: 9 },
  { key: 'rut', titulo: 'RUTSDV', ancho: 11 },
  { key: 'dv', titulo: 'DV', ancho: 4 },
  { key: 'correlativo', titulo: 'Correlativo Contrato', ancho: 11 },
  { key: 'nombre', titulo: 'Nombre Profesional', ancho: 34 },
  { key: 'proceso', titulo: 'Proceso', ancho: 14 },
  { key: 'idProf', titulo: 'Id_Profesión', ancho: 10 },
  { key: 'profesion', titulo: 'Profesión', ancho: 26 },
  { key: 'idAct', titulo: 'Id_Actividad', ancho: 10 },
  { key: 'actividad', titulo: 'Actividad', ancho: 48 },
  { key: 'horas', titulo: 'Horas asignadas', ancho: 10 },
  { key: 'rend', titulo: 'Rendimiento por Hora', ancho: 11 },
  { key: 'horasContrato', titulo: 'Total Horas semanales al contrato', ancho: 11 },
  { key: 'pct', titulo: '% asignado del contrato', ancho: 10 },
  { key: 'horasRun', titulo: 'Total horas semanales contratadas RUN', ancho: 11 },
  { key: 'delta', titulo: 'Delta contrato vs programado', ancho: 11 },
  { key: 'vacio', titulo: '1 Sem', ancho: 10 },
  { key: 'vacio', titulo: '2 Sem', ancho: 10 },
  { key: 'requiereRend', titulo: 'Requiere rendimiento', ancho: 10 },
  { key: 'tipoAct', titulo: 'Tipo', ancho: 6 },
];
const columnasDeHoja = (hoja) => (hoja === 'no_medicos' ? COLUMNAS_NO_MEDICOS : COLUMNAS_MEDICOS);

// Id_Profesión de la tabla "Busc" de la planilla Minsal (mismos nombres que el catálogo).
const ID_PROFESION = new Map(Object.entries({
  'Enfermero(a)': 2, 'Matrón(a)': 3, 'Nutricionista': 4, 'Kinesiólogo(a)': 5, 'Fonoaudiólogo(a)': 6,
  'Psicólogo(a) Clínica': 7, 'Terapeuta Ocupacional': 8, 'Asistente Social': 9, 'Tecnólogo(a) Médico(a)': 10,
  'Químico(a)-Farmacéutico(a)': 11, 'Bioquímico(a)': 12, 'Psicopedagogo(a)': 13,
}).map(([k, v]) => [normalizeText(k), v]));

// Plantas de Dotación que corresponden a profesionales (las que deben programarse).
export const PLANTAS_PROFESIONALES = ['MEDICOS', 'ODONTOLOGOS', 'FARMACEUTICOS', 'PROFESIONALES'];
const esPlantaProfesional = (planta) => PLANTAS_PROFESIONALES.includes(normalizeText(planta));

// Palabras de un nombre (sin tildes, sin títulos tipo "DR." / "PSICOLOGA") para cruzar por nombre
// cuando la agenda no tiene RUT: Dotación usa "APELLIDOS NOMBRES" y la agenda "Nombre Apellido".
const TITULOS = new Set(['DR', 'DRA', 'PSICOLOGA', 'PSICOLOGO', 'T', 'SOCIAL', 'EU', 'KLGO', 'KLGA', 'TO']);
export function tokensNombre(nombre) {
  return normalizeText(nombre).replace(/[^A-Z ]+/g, ' ').split(' ').filter((t) => t.length > 1 && !TITULOS.has(t));
}
// Todas las palabras del nombre de la agenda (mínimo 2) están en el nombre de Dotación.
export const coincideNombre = (tokensAgenda, tokensDotacion) => tokensAgenda.length >= 2
  && tokensAgenda.every((t) => tokensDotacion.includes(t));

const ACTIVIDAD_GESTION = 'Gestión Organizacional (Administrativo/ Jefatura)';

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * @param agendas  agendas con { serviceSpecialty, professionals[], blocks[{..., catalogActivity}] }
 * @param contratos HrContract[] (todo el corte cargado)
 * @param catalogo  CatalogActivity[] — para TIPO / requiere rendimiento de bloques sin vínculo
 * @param fechaCorte fecha contra la que se evalúa la vigencia de los contratos
 */
export function construirResumenMinisterial({ agendas, contratos: contratosTodos, catalogo, directivos = [], dispositivo = null, fechaCorte = new Date() }) {
  const codigos = cargarCodigos();
  const directivosIncluidos = [];
  // Con dispositivo: solo sus filas de agenda, cruzadas solo con su propio archivo de Dotación.
  const contratos = dispositivo ? contratosTodos.filter((c) => (c.dispositivo || 'HOSPITAL') === dispositivo) : contratosTodos;
  const vigente = (c) => (!c.fechaInicioContrato || c.fechaInicioContrato <= fechaCorte)
    && (!c.fechaTerminoContrato || c.fechaTerminoContrato >= fechaCorte);
  // Lineamiento: se programa a todos los profesionales y solo a ellos. Técnicos, administrativos,
  // auxiliares y directivos quedan fuera del análisis.
  const contratosPorRut = new Map();
  const rutsNoProfesionales = new Set();
  for (const c of contratos) {
    if (!vigente(c)) continue;
    if (!esPlantaProfesional(c.planta)) { rutsNoProfesionales.add(c.rut); continue; }
    if (!contratosPorRut.has(c.rut)) contratosPorRut.set(c.rut, []);
    contratosPorRut.get(c.rut).push(c);
  }
  const excluidosNoProfesionales = new Set();
  const catalogoPorClave = new Map(catalogo.map((c) => [`${c.process}|${c.profession}|${c.specialty}|${normalizeText(c.activity)}`, c]));

  // 1. Agregar bloques (sin turnos) por persona + proceso + especialidad + actividad.
  const filas = new Map();
  for (const agenda of agendas) {
    const profPorId = new Map(agenda.professionals.map((p) => [p.id, p]));
    for (const b of agenda.blocks) {
      if (b.isShift || !b.activity) continue;
      const prof = profPorId.get(b.professionalId);
      if (!prof) continue;
      // En Dotación solo con contrato no profesional (ej. técnico): fuera del análisis.
      if (prof.rut && !contratosPorRut.has(prof.rut) && rutsNoProfesionales.has(prof.rut)) {
        excluidosNoProfesionales.add(prof.name);
        continue;
      }
      const hoja = hojaDeProfesion(prof.type);
      const dispFila = dispositivoDeFila(agenda.serviceName, hoja);
      if (dispositivo && dispFila !== dispositivo) continue;
      const persona = prof.rut ? `rut:${prof.rut}` : `nom:${normalizeText(prof.name)}`;
      const cat = b.catalogActivity;
      const especialidad = cat?.specialty && cat.specialty !== 'No Aplica'
        ? cat.specialty
        : (prof.specialtyCatalog || agenda.serviceSpecialty || 'No Aplica');
      // El servicio entra en la clave porque algunas equivalencias de código dependen de él.
      const clave = `${hoja}|${persona}|${agenda.serviceName}|${b.process}|${especialidad}|${normalizeText(b.activity)}`;
      if (!filas.has(clave)) {
        const catRef = cat
          || catalogoPorClave.get(`${b.process}|${prof.type}|${especialidad}|${normalizeText(b.activity)}`)
          || catalogoPorClave.get(`${b.process}|${prof.type}|No Aplica|${normalizeText(b.activity)}`);
        filas.set(clave, {
          hoja, persona, servicio: agenda.serviceName, dispositivo: dispFila, rut: prof.rut || '', nombre: prof.name, tipo: prof.type,
          proceso: b.process || '', especialidad, actividad: cat?.activity || b.activity,
          minutos: 0, minRend: 0, sumaRend: 0,
          requiereRend: catRef ? (catRef.rawPerformanceFlag || (catRef.hasPerformance ? 'R' : 'NR')) : (b.hasPerformance ? 'R' : 'NR'),
          tipoAct: catRef ? (catRef.rawType || (catRef.isClinical ? 'C' : 'NC')) : (b.isClinical ? 'C' : 'NC'),
        });
      }
      const f = filas.get(clave);
      f.minutos += b.durationMinutes;
      if (b.hasPerformance && b.performance > 0) {
        f.minRend += b.durationMinutes;
        f.sumaRend += b.performance * b.durationMinutes;
      }
    }
  }

  // 1b. Cargos directivos: las horas de contrato que no están en agendas van como Gestión
  // Organizacional (Ambulatorio, no clínica), así el delta contra contrato queda en cero.
  for (const d of directivos) {
    const todos = contratosPorRut.get(d.rut);
    if (!todos?.length) continue;
    const persona = `rut:${d.rut}`;
    const propias = [...filas.values()].filter((f) => f.persona === persona);
    const planta = normalizeText(todos[0].planta);
    const hoja = propias[0]?.hoja || (planta === 'MEDICOS' ? 'medicos' : planta === 'ODONTOLOGOS' ? 'odontologos' : 'no_medicos');
    // El dispositivo del directivo es el del archivo de Dotación donde está su contrato.
    const dispDir = todos[0].dispositivo || 'HOSPITAL';
    if (dispositivo && dispDir !== dispositivo) continue;
    const deHoja = todos.filter((c) => (hoja === 'medicos' ? esLeyMedica(c.ley) : !esLeyMedica(c.ley)));
    // Ley 15.076 es turno, no jornada: no se convierte en horas de gestión.
    const horasContrato = (deHoja.length ? deHoja : todos)
      .filter((c) => !/15\.?076/.test(c.ley || ''))
      .reduce((s, c) => s + (c.numeroHoras || 0), 0);
    const programado = propias.filter((f) => f.hoja === hoja).reduce((s, f) => s + f.minutos / 60, 0);
    const gestion = horasContrato - programado;
    if (gestion <= 0) continue;
    filas.set(`${hoja}|${persona}|DIRECTIVO`, {
      hoja, persona, servicio: `Cargo directivo: ${d.cargo}`, dispositivo: dispDir, rut: d.rut, nombre: todos[0].nombreFuncionario,
      tipo: propias[0]?.tipo || todos[0].cargo || '', proceso: 'Ambulatorio', especialidad: 'No Aplica',
      actividad: ACTIVIDAD_GESTION, minutos: Math.round(gestion * 60), minRend: 0, sumaRend: 0,
      requiereRend: 'NR', tipoAct: 'NC',
    });
    directivosIncluidos.push(`${todos[0].nombreFuncionario} (${d.cargo}: ${r1(gestion)} h)`);
  }

  // 2. Total programado por persona y hoja (para el delta contra contrato).
  const programadoPersona = new Map();
  for (const f of filas.values()) {
    const k = `${f.hoja}|${f.persona}`;
    programadoPersona.set(k, (programadoPersona.get(k) || 0) + f.minutos / 60);
  }

  // 3. Armar filas de cada hoja.
  const porHoja = Object.fromEntries(HOJAS.map((h) => [h.id, []]));
  const avisos = { sinRut: new Set(), sinContrato: new Set(), variosContratos: new Set(), sinCodigoEsp: new Set(), sinCodigoAct: new Set(), sinCodigoProf: new Set() };
  const ordenadas = [...filas.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')
    || a.proceso.localeCompare(b.proceso) || a.actividad.localeCompare(b.actividad, 'es'));
  for (const f of ordenadas) {
    const horas = r2(f.minutos / 60);
    const todos = f.rut ? (contratosPorRut.get(f.rut) || []) : [];
    const deHoja = todos.filter((c) => (f.hoja === 'medicos' ? esLeyMedica(c.ley) : !esLeyMedica(c.ley)));
    const usados = deHoja.length ? deHoja : todos;
    const horasContrato = usados.reduce((s, c) => s + (c.numeroHoras || 0), 0);
    const horasRun = todos.reduce((s, c) => s + (c.numeroHoras || 0), 0);
    const encontrado = todos.length > 0;
    if (!f.rut) avisos.sinRut.add(f.nombre);
    else if (!encontrado) avisos.sinContrato.add(f.nombre);
    if (usados.length > 1) avisos.variosContratos.add(f.nombre);
    const dv = todos[0]?.dv || '';
    const correlativo = usados.map((c) => c.correlativo).filter(Boolean).join(' / ');
    const idEsp = codigos.especialidades.get(claveCodigo(f.especialidad)) ?? '';
    const { id: idAct, nombre: actividadOficial } = idActividad(codigos, f.hoja, f.actividad, f.servicio);
    if (idEsp === '' && f.especialidad !== 'No Aplica') avisos.sinCodigoEsp.add(f.especialidad);
    if (idAct === '') avisos.sinCodigoAct.add(`${f.actividad} (${f.hoja === 'no_medicos' ? f.tipo : 'médico'})`);
    const programado = programadoPersona.get(`${f.hoja}|${f.persona}`) || 0;
    const deis = DEIS_POR_DISPOSITIVO[f.dispositivo] ?? DEIS_POR_DISPOSITIVO.HOSPITAL;
    const idProf = ID_PROFESION.get(normalizeText(f.tipo)) ?? '';
    if (f.hoja === 'no_medicos' && idProf === '') avisos.sinCodigoProf.add(f.tipo || '(sin profesión)');
    const valores = {
      idSirh: `${deis}_${f.rut || ''}_${correlativo}`,
      deis,
      rut: f.rut ? Number(f.rut) : '',
      dv,
      correlativo,
      // Como en la planilla ministerial: el nombre sale de RRHH; si el RUN no cruza se avisa (con el
      // nombre de la agenda entre paréntesis para poder identificarlo).
      nombre: encontrado ? (todos[0].nombreFuncionario || f.nombre) : `RUN No encontrado en RRHH (${f.nombre})`,
      proceso: f.proceso,
      idEsp,
      especialidad: f.especialidad,
      idProf,
      profesion: f.tipo,
      idAct,
      actividad: actividadOficial,
      horas,
      rend: f.minRend ? r2(f.sumaRend / f.minRend) : '',
      horasContrato: encontrado ? r1(horasContrato) : 0,
      pct: encontrado && horasContrato ? horas / horasContrato : 0,
      horasRun: encontrado ? r1(horasRun) : 0,
      delta: encontrado ? r1(horasContrato - programado) : 0,
      vacio: '',
      requiereRend: f.requiereRend,
      tipoAct: f.tipoAct,
    };
    porHoja[f.hoja].push(columnasDeHoja(f.hoja).map((c) => valores[c.key]));
  }

  // 4. Libro Excel.
  const wb = XLSX.utils.book_new();
  for (const h of HOJAS) {
    const COLUMNAS = columnasDeHoja(h.id);
    const colPct = COLUMNAS.findIndex((c) => c.key === 'pct');
    const ws = XLSX.utils.aoa_to_sheet([COLUMNAS.map((c) => c.titulo), ...porHoja[h.id]]);
    ws['!cols'] = COLUMNAS.map((c) => ({ wch: c.ancho }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(porHoja[h.id].length, 1), c: COLUMNAS.length - 1 } }) };
    ws['!freeze'] = { xSplit: 0, ySplit: 1 };
    // % asignado del contrato con formato porcentaje.
    for (let r = 1; r <= porHoja[h.id].length; r += 1) {
      const cell = ws[XLSX.utils.encode_cell({ r, c: colPct })];
      if (cell && typeof cell.v === 'number') cell.z = '0%';
    }
    XLSX.utils.book_append_sheet(wb, ws, h.nombre);
  }
  const lista = (s) => [...s].sort((a, b) => a.localeCompare(b, 'es'));
  const filasAviso = [
    ['Resumen de programación — avisos de la exportación'],
    [],
    ['Excluidos: en Dotación no son profesionales (técnico, administrativo, auxiliar)', lista(excluidosNoProfesionales).join('; ') || '—'],
    ['Cargos directivos: horas de contrato sin agenda cargadas como Gestión Organizacional', lista(directivosIncluidos).join('; ') || '—'],
    ['Profesionales sin RUT en la agenda (no cruzan con RRHH)', lista(avisos.sinRut).join('; ') || '—'],
    ['RUT no encontrado en la Dotación cargada', lista(avisos.sinContrato).join('; ') || '—'],
    ['Con más de un contrato vigente (correlativos separados por " / ")', lista(avisos.variosContratos).join('; ') || '—'],
    ['Especialidades sin ID ministerial', lista(avisos.sinCodigoEsp).join('; ') || '—'],
    ['Actividades sin Id_Actividad ministerial', lista(avisos.sinCodigoAct).join('; ') || '—'],
    ['Profesiones sin Id_Profesión ministerial', lista(avisos.sinCodigoProf).join('; ') || '—'],
    [],
    ['Notas'],
    ['Horas asignadas = horas semanales de jornada programadas (no incluye turnos).'],
    ['Producción 1 Sem / 2 Sem (y M. General) se dejan vacías: las calcula la planilla ministerial.'],
    [dispositivo
      ? `Dispositivo: ${DISPOSITIVOS.find((d) => d.id === dispositivo)?.nombre} — contratos vigentes a la fecha de exportación según su propio archivo de Dotación.`
      : 'Contratos vigentes a la fecha de exportación según los archivos de Dotación cargados (todos los dispositivos).'],
    [`Se consideran profesionales las plantas ${PLANTAS_PROFESIONALES.join(', ')}; el resto de la Dotación queda fuera del análisis.`],
  ];
  const wsAv = XLSX.utils.aoa_to_sheet(filasAviso);
  wsAv['!cols'] = [{ wch: 62 }, { wch: 120 }];
  XLSX.utils.book_append_sheet(wb, wsAv, 'Avisos');

  return {
    buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }),
    conteo: { ...Object.fromEntries(HOJAS.map((h) => [h.id, porHoja[h.id].length])) },
  };
}
