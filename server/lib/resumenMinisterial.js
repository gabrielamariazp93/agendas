import fs from 'fs';
import { factorRotacion, rotacionDe, factorAjusteTurno, horasContrato19664, objetivoAjusteTurno, esTurno15076, marcarLiberados, tipoTurno, horasContratoCuartoTurno, factorCuartoTurno } from './rotacion.js';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import { normalizeText } from './hr.js';
import { estandarDeUnidad, produccionUrgenciaAnual, estandarEnfermeriaDeUnidad, esContratoEnfermeria } from './estandarTurno.js';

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
// Identifica un contrato de Dotación de forma estable entre recargas de la planilla (los id de la
// tabla cambian en cada carga). Es lo que guarda AgendaProfessional.hrContrato.
export const claveContrato = (c) => `${c.dispositivo || 'HOSPITAL'}|${c.correlativo || ''}|${c.ley || ''}`;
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

// Tipos de marca en la nómina de RRHH (HrDirectivo.tipo): a qué actividad van las horas de contrato
// que el profesional no tiene en ninguna agenda.
export const TIPOS_SIN_AGENDA = {
  DIRECTIVO: { etiqueta: 'Cargo directivo', proceso: 'Ambulatorio', actividad: () => 'Gestión Organizacional (Administrativo/ Jefatura)', tipoAct: 'NC' },
  // Área no clínica: código 26 médicos / 165 no médicos.
  NO_CLINICO: { etiqueta: 'Área no clínica', proceso: 'Ambulatorio', actividad: (hoja) => (hoja === 'no_medicos' ? 'OANC Actividades administrativas' : 'Otras Actividades No Clínicas'), tipoAct: 'NC' },
  // Gestión clínica (actividades clínicas del catálogo, sin rendimiento).
  GESTION_CAMAS: { etiqueta: 'Gestión de camas', proceso: 'Hospitalizado', actividad: () => 'Gestión de camas', tipoAct: 'C' },
  GESTION_PREQUIRURGICA: { etiqueta: 'Gestión prequirúrgica', proceso: 'Quirúrgico', actividad: () => 'Gestión prequirúrgica', tipoAct: 'C' },
  GESTION_TABLA: { etiqueta: 'Gestión tabla quirúrgica', proceso: 'Quirúrgico', actividad: () => 'Gestión tabla quirúrgica', tipoAct: 'C' },
};

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * @param agendas  agendas con { serviceSpecialty, professionals[], blocks[{..., catalogActivity}] }
 * @param contratos HrContract[] (todo el corte cargado)
 * @param catalogo  CatalogActivity[] — para TIPO / requiere rendimiento de bloques sin vínculo
 * @param fechaCorte fecha contra la que se evalúa la vigencia de los contratos
 */
export function construirResumenMinisterial({ agendas, contratos: contratosTodos, catalogo, directivos = [], liberados = new Set(), dispositivo = null, fechaCorte = new Date() }) {
  const codigos = cargarCodigos();
  const marcadosIncluidos = [];
  // Con dispositivo: solo sus filas de agenda, cruzadas solo con su propio archivo de Dotación.
  // Liberados de guardia: su contrato 15.076 cuenta como jornada diurna, no como turno.
  const contratos = marcarLiberados(dispositivo ? contratosTodos.filter((c) => (c.dispositivo || 'HOSPITAL') === dispositivo) : contratosTodos, liberados);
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
  // Comisión de servicio: su contrato es de otro establecimiento y no está en la Dotación. Sus
  // horas en comisión hacen de contrato, así el delta se calcula igual que para el resto.
  const enComision = new Set();
  for (const agenda of agendas) {
    for (const p of agenda.professionals) {
      if (!p.comisionServicio || !p.rut || contratosPorRut.has(p.rut)) continue;
      contratosPorRut.set(p.rut, [{
        rut: p.rut, dv: '', correlativo: '', ley: 'COMISIÓN DE SERVICIO', planta: '', dispositivo: null,
        numeroHoras: p.comisionHoras || 0, nombreFuncionario: p.name, comision: true,
      }]);
      enComision.add(`${p.name}${p.comisionOrigen ? ` (desde ${p.comisionOrigen})` : ''}${p.comisionHoras ? ` — ${p.comisionHoras} h` : ' — sin horas indicadas'}`);
    }
  }
  const excluidosNoProfesionales = new Set();
  const catalogoPorClave = new Map(catalogo.map((c) => [`${c.process}|${c.profession}|${c.specialty}|${normalizeText(c.activity)}`, c]));

  // Con "Tiene turno": la jornada semanal de la persona (todas sus agendas) se ajusta a las horas
  // de su contrato Ley 19.664 (promedio del ciclo de 6 semanas), con la proporción de cada actividad.
  const personaDe = (prof) => (prof.rut ? `rut:${prof.rut}` : `nom:${normalizeText(prof.name)}`);
  const minJornadaTurno = new Map();
  for (const agenda of agendas) {
    const profPorId = new Map(agenda.professionals.map((p) => [p.id, p]));
    for (const b of agenda.blocks) {
      const prof = profPorId.get(b.professionalId);
      if (!prof?.hasTurno || rotacionDe(prof) || b.isShift || !b.activity || /15\.?076/.test(b.ley || '')) continue;
      minJornadaTurno.set(personaDe(prof), (minJornadaTurno.get(personaDe(prof)) || 0) + b.durationMinutes);
    }
  }
  const objetivoTurno = (persona) => (persona.startsWith('rut:') ? objetivoAjusteTurno(contratosPorRut.get(persona.slice(4)) || []) : 0);
  const factorTurnoPersona = new Map([...minJornadaTurno].map(([k, m]) => [k, factorAjusteTurno(m / 60, objetivoTurno(k))]));
  const ajustadosTurno = new Set();
  const turnoSinContrato = new Set();
  // Cuarto turno (Ley 18.834): el turno es su jornada, sin ajuste de residencia. Basta con que un
  // profesional no médico programe bloques de turno (no requiere la marca de la Dotación). Su
  // semana programada (p. ej. 12 h) se lleva a las horas de su contrato con la misma proporción.
  const conBloquesTurno = new Set();
  const noMedicoPersona = new Set();
  const minTotalPersona = new Map();
  const nombrePersona = new Map();
  for (const agenda of agendas) {
    const profPorId = new Map(agenda.professionals.map((p) => [p.id, p]));
    for (const b of agenda.blocks) {
      const prof = profPorId.get(b.professionalId);
      if (!prof || (!b.isShift && !b.activity) || /15\.?076/.test(b.ley || '')) continue;
      const persona = personaDe(prof);
      // Bloques de turno, o marcado "Tiene turno" (p. ej. Kine cerrada: el turno quedó como actividad clínica).
      if (b.isShift || prof.hasTurno) conBloquesTurno.add(persona);
      if (hojaDeProfesion(prof.type) !== 'medicos') noMedicoPersona.add(persona);
      minTotalPersona.set(persona, (minTotalPersona.get(persona) || 0) + b.durationMinutes);
      nombrePersona.set(persona, prof.name);
    }
  }
  const tipoTurnoPersona = (persona) => {
    const cs = persona.startsWith('rut:') ? contratosPorRut.get(persona.slice(4)) || [] : [];
    const t = tipoTurno(cs, conBloquesTurno.has(persona));
    if (t) return t;
    // Sin contrato en la Dotación (o sin RUT): no médico con bloques de turno → también cuarto turno.
    return !cs.length && conBloquesTurno.has(persona) && noMedicoPersona.has(persona) ? 'cuarto' : null;
  };
  const cuartoTurno = new Map(); // nombre -> horas de turno incluidas
  const cuartoAjustado = new Set();
  const cuartoSinContrato = new Set();
  const factorCuarto = new Map();
  for (const persona of conBloquesTurno) {
    if (tipoTurnoPersona(persona) !== 'cuarto') continue;
    const objetivo = persona.startsWith('rut:') ? horasContratoCuartoTurno(contratosPorRut.get(persona.slice(4)) || []) : 0;
    const horas = (minTotalPersona.get(persona) || 0) / 60;
    const f = factorCuartoTurno(horas, objetivo);
    factorCuarto.set(persona, f);
    if (!objetivo) cuartoSinContrato.add(`${nombrePersona.get(persona)} (${r1(horas)} h)`);
    else if (Math.abs(f - 1) > 0.001) cuartoAjustado.add(`${nombrePersona.get(persona)} (${r1(horas)} h → ${r1(objetivo)} h)`);
  }

  // 1. Agregar bloques (sin turnos) por persona + proceso + especialidad + actividad.
  const filas = new Map();
  for (const agenda of agendas) {
    const profPorId = new Map(agenda.professionals.map((p) => [p.id, p]));
    for (const b0 of agenda.blocks) {
      const prof = profPorId.get(b0.professionalId);
      if (!prof) continue;
      let b = b0;
      if (b.isShift) {
        // Residencia médica: el turno va aparte (no es jornada). Cuarto turno Ley 18.834: el turno
        // es su jornada y se informa como actividad clínica del proceso donde lo hace.
        if (tipoTurnoPersona(personaDe(prof)) !== 'cuarto') continue;
        b = { ...b, isShift: false, catalogActivity: null, ley: null, isClinical: true, hasPerformance: false, performance: 0,
          process: /URGENCIA/i.test(b.activity || '') ? 'Urgencia' : 'Hospitalizado', activity: 'Otras Actividades Clínicas' };
        cuartoTurno.set(prof.name, (cuartoTurno.get(prof.name) || 0) + b.durationMinutes / 60);
      }
      if (!b.activity) continue;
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
        : (b.specialty || prof.specialtyCatalog || agenda.serviceSpecialty || 'No Aplica');
      // El servicio entra en la clave porque algunas equivalencias de código dependen de él.
      // Ley 15.076 (turno) por separado: va a su propio contrato.
      // Un liberado de guardia hace sus horas 15.076 en horario diurno: van a jornada.
      const turno = /15\.?076/.test(b.ley || '') && !(prof.rut && liberados.has(prof.rut));
      const clave = `${hoja}|${persona}|${agenda.serviceName}|${b.process}|${especialidad}|${normalizeText(b.activity)}|${turno ? 'T' : 'J'}|${prof.hrContrato || ''}`;
      if (!filas.has(clave)) {
        const catRef = cat
          || catalogoPorClave.get(`${b.process}|${prof.type}|${especialidad}|${normalizeText(b.activity)}`)
          || catalogoPorClave.get(`${b.process}|${prof.type}|No Aplica|${normalizeText(b.activity)}`);
        filas.set(clave, {
          hoja, persona, servicio: agenda.serviceName, dispositivo: dispFila, rut: prof.rut || '', nombre: prof.name, tipo: prof.type,
          proceso: b.process || '', especialidad, actividad: cat?.activity || b.activity, turno, contratoClave: prof.hrContrato || null,
          minutos: 0, minRend: 0, sumaRend: 0,
          requiereRend: catRef ? (catRef.rawPerformanceFlag || (catRef.hasPerformance ? 'R' : 'NR')) : (b.hasPerformance ? 'R' : 'NR'),
          tipoAct: catRef ? (catRef.rawType || (catRef.isClinical ? 'C' : 'NC')) : (b.isClinical ? 'C' : 'NC'),
        });
      }
      const f = filas.get(clave);
      // Rotación de turno: el día que el turno bloquea no se hace la actividad esas semanas;
      // cuenta el promedio semanal del ciclo.
      const fTurno = !turno && prof.hasTurno && !rotacionDe(prof) ? (factorTurnoPersona.get(persona) ?? 1) : 1;
      if (fTurno < 1) ajustadosTurno.add(`${prof.name} (${Math.round((minJornadaTurno.get(persona) / 60) * 10) / 10} h → ${objetivoTurno(persona)} h)`);
      else if (!turno && prof.hasTurno && !rotacionDe(prof) && !objetivoTurno(persona) && tipoTurnoPersona(persona) !== 'cuarto') turnoSinContrato.add(prof.name);
      // Cuarto turno: su semana programada se lleva a las horas de su contrato (misma proporción).
      const fCuarto = turno ? 1 : (factorCuarto.get(persona) ?? 1);
      const minutos = b.durationMinutes * fTurno * fCuarto * (turno || b.isShift ? 1 : factorRotacion(rotacionDe(prof), b.day));
      f.minutos += minutos;
      if (b.hasPerformance && b.performance > 0) {
        f.minRend += minutos;
        f.sumaRend += b.performance * minutos;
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
      .filter((c) => !esTurno15076(c))
      .reduce((s, c) => s + (c.numeroHoras || 0), 0);
    // Solo lo programado como jornada (lo marcado Ley 15.076 va a su contrato de turno).
    const programado = propias.filter((f) => f.hoja === hoja && !f.turno).reduce((s, f) => s + f.minutos / 60, 0);
    const gestion = horasContrato - programado;
    if (gestion <= 0) continue;
    const t = TIPOS_SIN_AGENDA[d.tipo] || TIPOS_SIN_AGENDA.DIRECTIVO;
    const actividad = t.actividad(hoja);
    filas.set(`${hoja}|${persona}|DIRECTIVO`, {
      hoja, persona, servicio: `${t.etiqueta}: ${d.cargo}`, dispositivo: dispDir, rut: d.rut, nombre: todos[0].nombreFuncionario,
      tipo: propias[0]?.tipo || todos[0].cargo || '', proceso: t.proceso, especialidad: 'No Aplica',
      actividad, turno: false, minutos: Math.round(gestion * 60), minRend: 0, sumaRend: 0,
      requiereRend: 'NR', tipoAct: t.tipoAct,
    });
    marcadosIncluidos.push(`${todos[0].nombreFuncionario} — ${t.etiqueta} (${d.cargo}): ${r1(gestion)} h como "${actividad}"`);
  }

  // 1c. Turno Ley 15.076: estándar por unidad de la Dotación, igual para todos los médicos de la
  // unidad y en proporción a las horas de cada contrato. Reemplaza lo que vengan marcando las
  // agendas como 15.076. Obstetricia ('*'): la especialidad del médico en su agenda Ley 19.664.
  const estandar15076 = [];
  const sinEstandar15076 = new Set();
  for (const [rut, cs] of contratosPorRut) {
    const turnos = cs.filter((c) => esTurno15076(c) && (c.numeroHoras || 0) > 0);
    if (!turnos.length) continue;
    const persona = `rut:${rut}`;
    const conEstandar = turnos.filter((c) => estandarDeUnidad(c.unidadDescripcion));
    for (const c of turnos) if (!conEstandar.includes(c)) sinEstandar15076.add(`${c.nombreFuncionario} — ${c.unidadDescripcion || 'sin unidad'} (${c.numeroHoras} h)`);
    if (!conEstandar.length) continue;
    const propias = [...filas.values()].filter((f) => f.persona === persona && f.hoja === 'medicos');
    for (const [k, f] of filas) if (f.persona === persona && f.hoja === 'medicos' && f.turno) filas.delete(k);
    // Especialidad de su agenda de jornada (la con más horas), para las unidades con '*'.
    const minPorEsp = new Map();
    for (const f of propias) if (!f.turno && f.especialidad !== 'No Aplica') minPorEsp.set(f.especialidad, (minPorEsp.get(f.especialidad) || 0) + f.minutos);
    const espAgenda = [...minPorEsp].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    for (const c of conEstandar) {
      const est = estandarDeUnidad(c.unidadDescripcion);
      const especialidad = est.especialidad === '*' ? (espAgenda || 'OBSTETRICIA') : est.especialidad;
      const totalMin = c.numeroHoras * 60; // filas en centésimas de hora: suman exacto el contrato
      let usados = 0;
      est.actividades.forEach((a, n) => {
        const minutos = n === est.actividades.length - 1 ? totalMin - usados : (Math.round((c.numeroHoras * 100 * a.horas) / est.total) / 100) * 60;
        usados += minutos;
        const noClinica = /NO CLINICAS/.test(normalizeText(a.actividad));
        filas.set(`medicos|${persona}|T15076|${claveContrato(c)}|${a.proceso}|${normalizeText(a.actividad)}`, {
          hoja: 'medicos', persona, servicio: `Turno 15.076: ${c.unidadDescripcion}`, dispositivo: c.dispositivo || 'HOSPITAL', rut,
          nombre: c.nombreFuncionario, tipo: propias[0]?.tipo || 'Médico Cirujano', proceso: a.proceso, especialidad,
          actividad: a.actividad, turno: true, contratoClave: claveContrato(c), minutos, minRend: 0, sumaRend: 0, porProduccion: !!a.porProduccion,
          requiereRend: 'NR', tipoAct: noClinica ? 'NC' : 'C',
        });
      });
      estandar15076.push(`${c.nombreFuncionario} — ${c.unidadDescripcion} (${c.numeroHoras} h, ${especialidad}${est.especialidad === '*' && !espAgenda ? ' — sin agenda Ley 19.664' : ''})`);
    }
  }

  // Urgencia: rendimiento por categoría para que la proyección de la planilla (turno: horas/7 ×
  // rendimiento × días disponibles) calce con la producción histórica de esa categoría.
  const rendUrgencia = [];
  const prodAnual = produccionUrgenciaAnual();
  if (prodAnual) {
    const minPorAct = new Map();
    for (const f of filas.values()) if (f.porProduccion) minPorAct.set(f.actividad, (minPorAct.get(f.actividad) || 0) + f.minutos);
    for (const [actividad, min] of minPorAct) {
      const prod = prodAnual.porActividad.get(actividad) || 0;
      const rend = min ? prod / ((min / 60) * (prodAnual.diasDisponibles / 7)) : 0;
      for (const f of filas.values()) if (f.porProduccion && f.actividad === actividad) { f.minRend = f.minutos; f.sumaRend = rend * f.minutos; f.requiereRend = 'R'; }
      rendUrgencia.push(`${actividad}: ${r2(rend)} por hora (${Math.round(prod).toLocaleString('es-CL')} atenciones/año en ${r1(min / 60)} h semanales)`);
    }
  }

  // 1d. Enfermería: estándar por unidad de la Dotación para las enfermeras(os) sin programación en
  // agendas, en proporción a las horas de cada contrato de la unidad.
  const estandarEnf = [];
  const conAgendaEnf = [];
  const personasConFilas = new Set([...filas.values()].map((f) => f.persona));
  for (const [rut, cs] of contratosPorRut) {
    const enUnidad = cs.filter((c) => esContratoEnfermeria(c) && (c.numeroHoras || 0) > 0 && estandarEnfermeriaDeUnidad(c.unidadDescripcion));
    if (!enUnidad.length) continue;
    const persona = `rut:${rut}`;
    if (personasConFilas.has(persona)) { conAgendaEnf.push(`${enUnidad[0].nombreFuncionario} (${enUnidad[0].unidadDescripcion})`); continue; }
    for (const c of enUnidad) {
      const est = estandarEnfermeriaDeUnidad(c.unidadDescripcion);
      const totalMin = c.numeroHoras * 60;
      let usados = 0;
      est.actividades.forEach((a, n) => {
        const minutos = n === est.actividades.length - 1 ? totalMin - usados : (Math.round((c.numeroHoras * 100 * a.horas) / est.total) / 100) * 60;
        usados += minutos;
        const cat = catalogoPorClave.get(`${a.proceso}|Enfermero(a)|No Aplica|${normalizeText(a.actividad)}`);
        filas.set(`no_medicos|${persona}|ENF|${claveContrato(c)}|${normalizeText(a.actividad)}`, {
          hoja: 'no_medicos', persona, servicio: `Estándar enfermería: ${c.unidadDescripcion}`, dispositivo: c.dispositivo || 'HOSPITAL', rut,
          nombre: c.nombreFuncionario, tipo: 'Enfermero(a)', proceso: a.proceso, especialidad: 'No Aplica', actividad: cat?.activity || a.actividad,
          turno: false, contratoClave: claveContrato(c), minutos, minRend: a.rendimiento ? minutos : 0, sumaRend: a.rendimiento ? a.rendimiento * minutos : 0,
          requiereRend: a.rendimiento ? 'R' : (cat ? (cat.rawPerformanceFlag || (cat.hasPerformance ? 'R' : 'NR')) : 'NR'),
          tipoAct: cat ? (cat.rawType || (cat.isClinical ? 'C' : 'NC')) : (/NO CLINICAS|^OANC/.test(normalizeText(a.actividad)) ? 'NC' : 'C'),
        });
      });
      estandarEnf.push(`${c.nombreFuncionario} — ${c.unidadDescripcion} (${c.numeroHoras} h, perfil ${est.perfil})`);
    }
  }

  // 2-3. Armar filas de cada hoja.
  const porHoja = Object.fromEntries(HOJAS.map((h) => [h.id, []]));
  const avisos = { sinRut: new Set(), sinContrato: new Set(), variosContratos: new Set(), sinCodigoEsp: new Set(), sinCodigoAct: new Set(), sinCodigoProf: new Set() };
  // Agrupar por persona: su programación se reparte entre sus contratos (uno tras otro, por
  // correlativo) hasta completar las horas de cada uno, como en la planilla ministerial. Una
  // actividad que no cabe entera en un contrato se parte entre ese y el siguiente.
  const porPersona = new Map();
  for (const f of filas.values()) {
    const k = `${f.hoja}|${f.persona}`;
    if (!porPersona.has(k)) porPersona.set(k, []);
    porPersona.get(k).push(f);
  }
  const personas = [...porPersona.values()].sort((a, b) => a[0].nombre.localeCompare(b[0].nombre, 'es'));
  const numCorr = (c) => { const n = Number(c.correlativo); return Number.isFinite(n) ? n : Infinity; };
  const piezas = [];
  for (const grupo of personas) {
    const f0 = grupo[0];
    const todos = f0.rut ? (contratosPorRut.get(f0.rut) || []) : [];
    const deHoja = todos.filter((c) => (f0.hoja === 'medicos' ? esLeyMedica(c.ley) : !esLeyMedica(c.ley)));
    const usados = (deHoja.length ? deHoja : todos).slice().sort((a, b) => numCorr(a) - numCorr(b));
    const es15076 = esTurno15076; // un liberado de guardia es diurno: su 15.076 es jornada
    // Jornada: contratos que no son 15.076 y tienen horas efectivas. Turno: contratos 15.076. Si la
    // persona no tiene contrato del tipo, las horas van a los del otro tipo.
    const conJornada = usados.filter((c) => !es15076(c) && (c.numeroHoras || 0) > 0);
    const conTurno = usados.filter(es15076);
    const destinoJornada = conJornada.length ? conJornada : (conTurno.length ? conTurno : usados);
    const destinoTurno = conTurno.length ? conTurno : destinoJornada;
    if (new Set([...grupo.some((f) => !f.turno) ? destinoJornada : [], ...grupo.some((f) => f.turno) ? destinoTurno : []]).size > 1) {
      avisos.variosContratos.add(f0.nombre);
    }
    // Asignado por contrato (compartido entre jornada y turno por si caen en el mismo contrato).
    const asignado = new Map(usados.map((c) => [c, 0]));
    // Filas de un profesional de agenda vinculado a un contrato: van enteras a ese contrato.
    const porClave = new Map(todos.map((c) => [claveContrato(c), c]));
    const vinculadas = new Set();
    for (const f of grupo) {
      const c = f.contratoClave ? porClave.get(f.contratoClave) : null;
      if (!c) continue;
      if (!asignado.has(c)) asignado.set(c, 0);
      piezas.push({ f, contrato: c, minutos: f.minutos, todos, asignado });
      asignado.set(c, asignado.get(c) + f.minutos);
      vinculadas.add(f);
    }
    const repartir = (filasGrupo, destino) => {
      // Primero las actividades con rendimiento; las demás completan los contratos.
      const orden = filasGrupo.slice().sort((a, b) => (a.requiereRend === 'R' ? 0 : 1) - (b.requiereRend === 'R' ? 0 : 1)
        || a.proceso.localeCompare(b.proceso) || a.actividad.localeCompare(b.actividad, 'es'));
      let i = 0;
      for (const f of orden) {
        let resto = f.minutos;
        while (resto > 0) {
          if (!destino.length) { piezas.push({ f, contrato: null, minutos: resto, todos, asignado }); break; }
          const cap = Math.round((destino[i].numeroHoras || 0) * 60) - asignado.get(destino[i]);
          const ultimo = i === destino.length - 1;
          const toma = ultimo ? resto : Math.min(resto, Math.max(cap, 0));
          if (toma > 0) {
            piezas.push({ f, contrato: destino[i], minutos: toma, todos, asignado });
            asignado.set(destino[i], asignado.get(destino[i]) + toma);
            resto -= toma;
          }
          if (resto > 0 && !ultimo) i += 1;
        }
      }
    };
    repartir(grupo.filter((f) => !f.turno && !vinculadas.has(f)), destinoJornada);
    repartir(grupo.filter((f) => f.turno && !vinculadas.has(f)), destinoTurno);
  }
  // Orden final: persona, correlativo, actividad.
  const posPersona = new Map(personas.map((g, n) => [g[0], n]));
  const primera = new Map();
  for (const g of personas) for (const f of g) primera.set(f, g[0]);
  piezas.sort((a, b) => posPersona.get(primera.get(a.f)) - posPersona.get(primera.get(b.f))
    || (a.contrato ? numCorr(a.contrato) : 0) - (b.contrato ? numCorr(b.contrato) : 0)
    || a.f.actividad.localeCompare(b.f.actividad, 'es') || a.f.proceso.localeCompare(b.f.proceso));

  // Mismas filas como objetos: las usa el llenado de la planilla Minsal original (planillaMinsal.js).
  const filasPorHoja = Object.fromEntries(HOJAS.map((h) => [h.id, []]));
  for (const { f, contrato, minutos, todos, asignado } of piezas) {
    const horas = r2(minutos / 60);
    const horasContrato = contrato ? (contrato.numeroHoras || 0) : 0;
    const horasRun = todos.reduce((s, c) => s + (c.numeroHoras || 0), 0);
    const encontrado = todos.length > 0;
    if (!f.rut) avisos.sinRut.add(f.nombre);
    else if (!encontrado) avisos.sinContrato.add(f.nombre);
    const dv = todos[0]?.dv || '';
    const correlativo = contrato?.correlativo || '';
    const programado = contrato ? asignado.get(contrato) / 60 : 0;
    const idEsp = codigos.especialidades.get(claveCodigo(f.especialidad)) ?? '';
    const { id: idAct, nombre: actividadOficial } = idActividad(codigos, f.hoja, f.actividad, f.servicio);
    if (idEsp === '' && f.especialidad !== 'No Aplica') avisos.sinCodigoEsp.add(f.especialidad);
    if (idAct === '') avisos.sinCodigoAct.add(`${f.actividad} (${f.hoja === 'no_medicos' ? f.tipo : 'médico'})`);
    const deis =DEIS_POR_DISPOSITIVO[f.dispositivo] ?? DEIS_POR_DISPOSITIVO.HOSPITAL;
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
      nombre: encontrado ? ((contrato || todos[0]).nombreFuncionario || f.nombre) : `RUN No encontrado en RRHH (${f.nombre})`,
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
      // De dónde sale la fila (no son columnas de la planilla): la proyección por agenda las usa.
      servicio: f.servicio,
      nombreAgenda: f.nombre,
    };
    porHoja[f.hoja].push(columnasDeHoja(f.hoja).map((c) => valores[c.key]));
    filasPorHoja[f.hoja].push(valores);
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
    ['Marcados en RRHH (directivos, áreas no clínicas y de gestión clínica): horas de contrato sin agenda', lista(marcadosIncluidos).join('; ') || '—'],
    ['Profesionales sin RUT en la agenda (no cruzan con RRHH)', lista(avisos.sinRut).join('; ') || '—'],
    ['RUT no encontrado en la Dotación cargada', lista(avisos.sinContrato).join('; ') || '—'],
    ['En comisión de servicio (contrato de otro establecimiento; se usan sus horas en comisión como contrato)', lista(enComision).join('; ') || '—'],
    ['Cuarto turno (Ley 18.834 u honorarios no médicos con bloques de turno en su agenda; en la Ley 18 no hay cruce de contratos como en la 19.664): el turno es su jornada; sus bloques de turno se informaron como Otras Actividades Clínicas (Hospitalizado o Urgencia), sin ajuste de residencia. Horas de turno en la agenda', [...cuartoTurno].sort((a, b) => a[0].localeCompare(b[0])).map(([n, h]) => `${n} (${Math.round(h * 10) / 10} h)`).join('; ') || '—'],
    ['Cuarto turno: la semana programada (un día de turno, p. ej. 12 h) se llevó a las horas de su contrato manteniendo la proporción de cada actividad', lista(cuartoAjustado).join('; ') || '—'],
    ['Cuarto turno sin contrato en la Dotación (o sin RUT): se informó tal cual, sin llevar a las horas de contrato', lista(cuartoSinContrato).join('; ') || '—'],
    ['Residencia médica (Ley 19.664 con contrato de turno 15.076 u honorarios de turno): jornada semanal ajustada a las horas de su contrato Ley 19.664 (promedio de 6 semanas, misma proporción por actividad)', lista(ajustadosTurno).join('; ') || '—'],
    ['Liberados de guardia (marca de RRHH): su contrato Ley 15.076 se trató como jornada diurna, no como turno', lista(new Set([...contratosPorRut.values()].flat().filter((c) => c.liberadoGuardia && /15\.?076/.test(c.ley || '')).map((c) => c.nombreFuncionario))).join('; ') || '—'],
    ['Turno Ley 15.076: estándar de la unidad (igual para todos los médicos de la unidad, en proporción a las horas del contrato; Obstetricia con la especialidad de su agenda Ley 19.664)', lista(estandar15076).join('; ') || '—'],
    ['Turno Ley 15.076 en urgencia (adultos, pediátrica y residencia de urgencia obstétrica): horas de atención (25,5 de 28 h) repartidas entre categorías según la producción histórica (REM A08, sección B)', (() => { const e = estandarDeUnidad('U. URGENCIA ADULTOS'); return e ? e.actividades.map((a) => `${a.actividad}: ${r2(a.horas)} h`).join('; ') + ' (por contrato de 28 h)' : '—'; })()],
    ['Turno Ley 15.076 en urgencia: rendimiento calculado para que la producción proyectada (horas/7 × rendimiento × días disponibles) calce con la producción histórica REM A08', lista(rendUrgencia).join('; ') || '—'],
    ['Enfermería: estándar de la unidad (sin programación en agendas; perfil de 44 h: 41,5 h de actividades + 2,5 h de colación como Otras Actividades No Clínicas, llevado a las horas de cada contrato)', lista(estandarEnf).join('; ') || '—'],
    ['Enfermería en una unidad con estándar pero con programación propia en agendas: se dejó su agenda', lista(conAgendaEnf).join('; ') || '—'],
    ['Turno Ley 15.076 en una unidad sin estándar definido: no se programó', lista(sinEstandar15076).join('; ') || '—'],
    ['Con turno pero sin residencia médica (19.664 + 15.076 u honorarios de turno) ni cuarto turno Ley 18.834 en la Dotación (o sin RUT): no se ajustó', lista(turnoSinContrato).join('; ') || '—'],
    ['Con más de un contrato: programación repartida entre sus contratos (por correlativo, hasta completar las horas de cada uno)',lista(avisos.variosContratos).join('; ') || '—'],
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
    filas: filasPorHoja,
    avisos: filasAviso,
  };
}
