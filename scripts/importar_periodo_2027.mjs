// Carga las agendas del periodo de programación 2027 desde las planillas de la carpeta
// "Programación 2027\Agendas de Especialidades 2027", como agendas NUEVAS (planningPeriod 2027)
// de los servicios existentes. Las agendas 2026 no se tocan.
//
// Uso:
//   node scripts/importar_periodo_2027.mjs --carpeta "<ruta>"            simulación (no guarda)
//   node scripts/importar_periodo_2027.mjs --carpeta "<ruta>" --aplicar  guarda en la base
//
// Cada actividad de la planilla se resuelve contra el catálogo (profesión + especialidad del
// profesional, con 'No Aplica' como transversal) en este orden:
//   1. texto exacto  2. mismo texto ignorando mayúsculas/tildes/espacios  3. tabla EQUIVALENCIAS
// Si alguna no resuelve, no se guarda nada. La simulación imprime la tabla de equivalencias
// usada para que se revise antes de aplicar.
import fs from 'fs';
import XLSX from 'xlsx';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import { parseAgendaWorkbook } from '../server/lib/agendaImport.js';
import { normalizeText } from '../server/lib/hr.js';

const args = process.argv.slice(2);
const APLICAR = args.includes('--aplicar');
// Recrea una agenda 2027 que ya existe, solo si nadie la ha editado en la plataforma (sin auditoría;
// los cambios hechos por este mismo script no cuentan).
const REEMPLAZAR = args.includes('--reemplazar');
const CARPETA = args[args.indexOf('--carpeta') + 1];
// Procesa solo las planillas cuya ruta contiene este texto (ej. --solo MFyR), para cargar un
// servicio nuevo sin que las agendas 2027 ya cargadas de los otros den error de duplicado.
const SOLO = args.includes('--solo') ? args[args.indexOf('--solo') + 1] : null;
// Recarga desde la planilla SOLO los bloques de este profesional (por nombre) en la agenda ya
// existente, sin tocar al resto aunque la agenda tenga ediciones en la plataforma.
const PROFESIONAL = args.includes('--profesional') ? args[args.indexOf('--profesional') + 1] : null;
// Actualiza una agenda ya existente solo con los profesionales que trae la planilla: a cada uno se
// le reemplazan sus bloques (se reconoce por RUT o por apellidos) y el que no está se agrega. El
// resto de la agenda queda igual (ej. una carpeta que trae solo algunos médicos del servicio).
const ACTUALIZAR = args.includes('--actualizar');
// Solo completa, en las agendas ya cargadas, la prestación original de la planilla de cada bloque
// (AgendaBlock.sourceActivity), cruzando por profesional + día + hora + duración. No cambia nada más.
const ORIGEN = args.includes('--origen');
const PARCIAL = !!PROFESIONAL || ACTUALIZAR || ORIGEN;
// Busca al profesional de la planilla en la agenda: por RUT, por nombre exacto o porque todas las
// palabras de su nombre (sin "Dr/Dra") están en el nombre registrado. Debe ser una sola coincidencia.
function buscarProfesional(actuales, pr) {
  const palabras = (t) => normalizeText(t).split(/[^A-Z]+/).filter((w) => w.length >= 3 && !/^DRA?$/.test(w));
  const rutDigits = pr.rut ? pr.rut.replace(/[^0-9kK]/g, '').slice(0, -1) : null;
  // El RUT vale solo si además comparten alguna palabra del nombre: hay planillas con el RUT de
  // otra persona copiado (ej. Kinesiología: Díaz/Cortés y Alarcón/Sepúlveda).
  const porRut = rutDigits && actuales.find((a) => a.rut === rutDigits && palabras(a.name).some((w) => palabras(pr.nombre).includes(w)));
  if (porRut) return porRut;
  const exacto = actuales.find((a) => normalizeText(a.name) === normalizeText(pr.nombre));
  if (exacto) return exacto;
  const buscadas = palabras(pr.nombre);
  if (!buscadas.length) return null;
  const candidatos = actuales.filter((a) => { const p = new Set(palabras(a.name)); return buscadas.every((w) => p.has(w)); });
  return candidatos.length === 1 ? candidatos[0] : null;
}
if (!CARPETA || !fs.existsSync(CARPETA)) {
  console.error('Falta --carpeta con la ruta de "Agendas de Especialidades 2027".');
  process.exit(1);
}

// --periodo 2026 carga en el periodo vigente un servicio que nunca tuvo agenda (con la misma
// vigencia agosto-diciembre del resto de las agendas 2026); por defecto, 2027.
const PERIODO = args.includes('--periodo') ? Number(args[args.indexOf('--periodo') + 1]) : 2027;
const VIGENCIA = PERIODO === 2026
  ? { desde: '2026-08-01', hasta: '2026-12-31', label: 'Agosto - Diciembre 2026' }
  : { desde: `${PERIODO}-01-01`, hasta: `${PERIODO}-12-31`, label: `Enero - Diciembre ${PERIODO}` };
const MEDICO = 'Médico(a) Cirujano(a)';
const ENFERMERO = 'Enfermero(a)';

// Planillas -> servicios destino. `destino(prof)` decide a qué servicio va cada hoja (el archivo
// de Gine-Obstetricia trae ambos servicios mezclados) y `especialidad(prof)` la especialidad del
// catálogo de ese profesional (null = la del servicio).
const ARCHIVOS = [
  {
    archivo: 'Cuidados Paliativos/AGENDAS CP dic 2026.xlsx',
    destino: () => 'Cuidados Paliativos',
    profesion: (pr) => (/ENFERM/.test(normalizeText(pr.especialidad)) ? ENFERMERO : MEDICO),
    especialidad: (pr) => (/FAMILIAR/.test(normalizeText(pr.especialidad)) ? 'MEDICINA FAMILIAR' : null),
  },
  {
    archivo: 'Ginecologia y Obstetricia/Agenda Gine - Obste Médicos Diciembre 2026.xlsx',
    destino: (pr) => (/OBSTETRICIA/.test(normalizeText(pr.especialidad)) ? 'Obstetricia' : 'Ginecología'),
    profesion: () => MEDICO,
    especialidad: () => null,
  },
  {
    archivo: 'Neonatologia/Programación 2027 UPCN.xlsx',
    destino: () => 'Neonatología',
    profesion: () => MEDICO,
    especialidad: (pr) => (/PEDIATRIA/.test(normalizeText(pr.especialidad)) ? 'PEDIATRÍA' : null),
  },
  {
    archivo: 'MFyR/Agenda_Medica_MFYR_2027.xlsx',
    destino: () => 'Medicina Física y Rehabilitación',
    profesion: () => MEDICO,
    especialidad: () => null,
  },
  {
    archivo: 'Cirugia Adulto/AGENDA 12.0 CIRUGIA ADULTO.xlsx',
    destino: () => 'Cirugía Adulto',
    profesion: () => MEDICO,
    especialidad: () => null,
    // Mismo nombre de catálogo que usa cirugiaadulto-2026 para estos procedimientos.
    renombrar: (texto) => ({
      'PROCEDIMIENTO: GASTRODUODENOSCOPIA (EDA)': 'Gastroduodenoscopía (incluye esofagoscopía)',
      'PROCEDIMIENTO: COLONOSCOPIA': 'Colonoscopía larga (incluye sigmoidoscopía y ....)',
    })[normalizeText(texto).replace(/\s+/g, ' ')],
  },
  // Endoscopia y Gastroenterología: reemplaza la copia provisional endoscopia-2027 (copiada de la 2026).
  // Medicina Interna 2027: la carpeta trae solo algunos médicos (se carga con --actualizar). Las
  // hojas de endocrinología y broncopulmonar van a las agendas de esos servicios.
  ...[
    'AGENDA DE DRA BAHAMONDES DESDE 27-10-2026.xlsx',
    'AGENDA DRA BARRIA DESDE 19-10-2026 correccion 21-10-2026.xlsx',
    'Dra. Corzo y Dra. Lopez.xlsx',
    'FORMATO AGENDA MEDICA 2026- DRA REYES - DRA BERBERI BRONCOPULMONAR ADULTO  ACTUALIZADA 19-10-2026.xlsx',
    // Agregadas el 15-12-2026. "Agenda Medicina Octubre 2026 modificada (1).xlsx" no se carga: es la
    // programación anterior (mismas horas que las agendas 2026). "DRA REYES ACTUALIZADA" tampoco:
    // es idéntica a la hoja de Reyes del archivo de broncopulmonar.
    'AGENDA MEDICA DRA GUAMAN DESDE 19-10-2026.xlsx',
    'Dr. Rivas.xlsx',
  ].map((archivo) => ({
    archivo: `Medicina Interna/${archivo}`,
    destino: (pr) => {
      const esp = normalizeText(pr.especialidad);
      if (/ENDOCRINO/.test(esp)) return 'Endocrinología Adulto';
      if (/RESPIRATORI|BRONCOPULMONAR/.test(esp)) return 'Enfermedad Respiratoria Adulto (Broncopulmonar)';
      if (/DIABETOLOG/.test(esp)) return 'Diabetología';
      if (/REUMATOLOG/.test(esp)) return 'Reumatología Adulto';
      return 'Medicina Interna';
    },
    profesion: () => MEDICO,
    especialidad: () => null,
    // Hojas incompletas (15-12-2026): Hernández trae solo las tardes de policlínico (11 de 44 h,
    // sin la visita a sala) y Barría solo consultas (18 de 33 h, con un bloque duplicado). Quedan
    // con su programación actual hasta que el servicio confirme.
    excluir: (pr) => /HERNANDEZ|BARRIA/.test(normalizeText(pr.nombre)),
  })),
  {
    archivo: 'Endos. y Gastro/AGENDA ENDOSCOPIA CDT  ENERO 2027 ajuste hora control gastro.xlsx',
    destino: () => 'Endoscopia y Gastroenterología',
    profesion: () => MEDICO,
    especialidad: () => null,
    // Mismos nombres de catálogo que endoscopia-2026 para los procedimientos.
    renombrar: (texto) => ({
      'PROCEDIMIENTO: GASTRODUODENOSCOPIA (EDA)': 'Gastroduodenoscopía (incluye esofagoscopía)',
      'PROCEDIMIENTO: COLONOSCOPIA': 'Colonoscopía larga (incluye sigmoidoscopía y ....)',
    })[normalizeText(texto).replace(/\s+/g, ' ')],
  },
  {
    archivo: 'Cardiología Ad/Agenda Programación Cardiología Diciembre  2026.xlsx',
    destino: () => 'Cardiología',
    profesion: () => MEDICO,
    especialidad: (pr) => (/MEDICINA INTERNA/.test(normalizeText(pr.especialidad)) ? 'MEDICINA INTERNA' : null),
    renombrar: (texto) => ({
      'PROCEDIMIENTO: ECOCARDIOGRAMA CON/SIN DOPPLER': 'Ecocardiograma con/sin Doppler',
      'PROCEDIMIENTO: E.C.G. CONTINUO (HOLTER)': 'E.C.G. continuo (Holter)',
      'CONSULTAS PRESENCIALES NUEVAS': 'Consulta Nueva de especialidad Presencial',
      'CONSULTAS PRESENCIALES CONTROL': 'Consulta Control de especialidad Presencial',
      'GESTION DE CASOS /LICENCIAS': 'Gestión de Casos',
      // Criterio: igual que "Visita a sala Hospitalizado" y que cardio-agosto-2026.
      'VISITA A SALA HOSPITALIZADO O INTERCONSULTAS': R('Atención en sala'),
      'VISITA A UNIDAD CORONARIA': R('Visita a sala Hospitalizado cama UCI Adulto'),
      // cardio-agosto-2026 programa las recetas como consulta abreviada.
      'REGISTRO DE RECETAS': R('Consulta Abreviada Médica Presencial'),
    })[normalizeText(texto)],
  },
  // Oftalmología 2027 (16-12-2026): médicos reemplaza la copia provisional oftalmo-marzo-2027; la de
  // enfermería es una agenda propia (programación de enfermería del servicio).
  {
    archivo: 'Oftalmologia/AGENDAS MEDICOS OFTALMOLOGIA 2027.xlsx',
    destino: () => 'Oftalmología',
    profesion: () => MEDICO,
    especialidad: () => null,
  },
  {
    archivo: 'Oftalmologia/ENFERMERIA OFTALMOLOGÍA 2027.xlsx',
    destino: () => 'Oftalmología',
    programa: 'ENFERMERIA',
    profesion: () => ENFERMERO,
    especialidad: () => null,
  },
  // Tecnólogos médicos de Oftalmología (17-12-2026): programación de tecnología médica propia del servicio.
  {
    archivo: 'Oftalmologia/AGENDA TMS 2027.xlsx',
    destino: () => 'Oftalmología',
    programa: 'TECNOLOGIA_MEDICA',
    profesion: () => 'Tecnólogo(a) Médico(a)',
    especialidad: () => null,
    // 'AGENDA VICIO SABADO' no es una persona (5 h de examen optométrico el sábado, sin nombre): queda fuera.
    excluir: (pr) => /SABADO/.test(normalizeText(pr.sheet)),
    renombrar: (texto) => ({
      'CONSULTA NUEVA PRESENCIAL': 'Consulta Nueva Presencial (ESPECIALIDADES)',
      'CONSULTA CONTROL PRESENCIAL': 'Consulta Control  Presencial (ESPECIALIDADES)',
      'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
      'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
      // Celda con solo "|" (miércoles 14:45, 15 min, 1 cupo): sin actividad clara.
      '|': R('Otras Actividades Clínicas'),
    })[normalizeText(texto).replace(/\s+/g, ' ').trim()],
  },
  // Subespecialidades pediátricas (17-12-2026, "Fe de erratas Programación 2027"): se cargan con
  // --actualizar sobre las agendas 2027 (copias de la 2026). "Nutriologia octubre 2026[1].xlsx" es
  // idéntica a la otra y no se lee dos veces.
  ...[
    ['Bronco NOV.xlsx', 'Enfermedad Respiratoria Pediátrica (Broncopulmonar Infantil)'],
    ['CARDIO sept 2026.xlsx', 'Cardiología Pediátrica'],
    // Trae también a Arellano (nefróloga), con horario propio el jueves (no se cruza con nefrología, martes).
    ['ENDOCRINO OCTUBRE.xlsx', 'Endocrinología Pediátrica'],
    ['Gastro oct.xlsx', 'Gastroenterología Pediátrica'],
    ['nefrologia sept.xlsx', 'Nefrología Pediátrica'],
    ['Neuro OCTUBRE 2026.3(1).xlsx', 'Neurología Pediátrica'],
    ['Nutriologia octubre 2026.xlsx', 'Nutriólogo Pediátrico'],
    ['PEDIATRIA enero.xlsx', 'Pediatría'],
    ['Reumato enero.xlsx', 'Reumatología Pediátrica'],
  ].map(([archivo, servicio]) => ({
    archivo: `Pediatria/${archivo}`,
    destino: () => servicio,
    profesion: () => MEDICO,
    especialidad: () => null,
    // Mismos criterios que las agendas pediátricas 2026/2027 ya editadas en la plataforma.
    renombrar: (texto) => ({
      'PROCEDIMIENTO: ECOCARDIOGRAMA CON/SIN DOPPLER': 'Ecocardiograma con/sin Doppler',
      'PROCEDIMIENTO: GASTRODUODENOSCOPIA (EDA)': 'Gastroduodenoscopía (incluye esofagoscopía)',
      'PROCEDIMIENTO: COLONOSCOPIA': 'Colonoscopía larga (incluye sigmoidoscopía y ....)',
      ...(/Reumato/.test(archivo) ? {} : { 'CONSULTA NUEVA PRESENCIAL': 'Consulta nueva presencial (Acto Único)' }),
      'ACTIVIDADES ADMINISTRATIVAS': 'Gestión Organizacional (Administrativo/ Jefatura)',
      'VISITA A SALA HOSPITALIZADO': 'Visita a sala Hospitalizado cama básica pediátrica',
    })[normalizeText(texto).replace(/\s+/g, ' ')],
  })),
  // Infectología 2027 (17-12-2026): médicos sobre infectologiaadulto-2027; enfermeras sobre la
  // programación de enfermería creada en la plataforma (agenda-afc709c2-dc9). Se cargan con --actualizar.
  {
    archivo: 'Infectología/REprogramacion medicos infecto 2026.xlsx',
    destino: () => 'Infectología Adulto',
    profesion: () => MEDICO,
    especialidad: () => null,
    // Mismo criterio que la agenda vigente (educación individual queda como otras actividades clínicas).
    renombrar: (texto) => ({ 'ACTIVIDADES ADMINISTRATIVAS': 'Gestión Organizacional (Administrativo/ Jefatura)' })[normalizeText(texto).trim()],
  },
  ...[
    'AGENDA FZULETA (1).xlsx',
    'Agenda Vescobar 2027.xlsx',
    'Agenda catalina Fuentes.xlsx',
    'EU Nicole Catellon.xlsx',
    'Eu Madelaine Viveros 2027.xlsx',
  ].map((archivo) => ({
    archivo: `Infectología/${archivo}`,
    destino: () => 'Infectología Adulto',
    programa: 'ENFERMERIA',
    externalId: 'agenda-afc709c2-dc9',
    profesion: () => ENFERMERO,
    especialidad: () => null,
    completar: (pr) => {
      // La planilla de Catalina Fuentes trae el nombre y el RUT intercambiados.
      if (/FUENTES/.test(archivo) && !pr.rut) return { ...pr, nombre: 'Catalina Fuentes Pizarro', rut: /^[0-9.]+-[0-9kK]$/.test(String(pr.nombre).trim()) ? String(pr.nombre).trim() : null };
      return pr;
    },
    renombrar: (texto) => ({
      'ABREVIADAS': 'Consulta Abreviada no Médica',
      'CONSULTAS ABREVIADAS': 'Consulta Abreviada no Médica',
      'CONSULTA ABREVIADA HEPATITIS': 'Consulta Abreviada no Médica',
      'GESTION DE CASO': 'Gestión de Casos',
      'COMITE': 'Comité clínico',
      'REUNION CLINICA': R('Comité clínico'),
      'PRETEST': R('Consejeria en salud'),
      'POST TEST': R('Consejeria en salud'),
      'OTRAS ACTIVIDAD NO CLINICAS': 'OANC Actividades administrativas',
      'OTRAS ACTIVIDDAES NO CLINICAS': 'OANC Actividades administrativas',
      'ACTIVIDADES NO CLINICAS': 'OANC Actividades administrativas',
      'VISITA A SALA HOSPITALIZADO': R('Otras Actividades Clínicas'),
      'INTERCONSULTA A SALA O ACTIVIDAD ENLACE': 'Atención de enlace o interconsulta a sala',
    })[normalizeText(texto).replace(/\s+/g, ' ').trim()],
  })),
  // Psicólogos de Infectología y Valerie Rigoleti: van al mismo equipo de enfermería (decisión del
  // referente, 17-12-2026). Rigoleti no trae RUT ni profesión (no está en RRHH): se registra como
  // enfermera; se usa su hoja " Valerie Final." (la hoja "Valerie" es la versión anterior).
  ...['agenda Valerie rigoleti.xlsx', 'patricio espejo psicologo.xlsx'].map((archivo) => ({
    archivo: `Infectología/${archivo}`,
    destino: () => 'Infectología Adulto',
    programa: 'ENFERMERIA',
    externalId: 'agenda-afc709c2-dc9',
    // Valerie Rigoleti es químico farmacéutico (confirmado por el referente, 17-12-2026).
    profesion: (pr) => (/PSICOLOG/.test(normalizeText(pr.especialidad)) ? 'Psicólogo(a) Clínica' : /RIGOLET/.test(normalizeText(pr.nombre)) ? 'Químico(a)-Farmacéutico(a)' : ENFERMERO),
    // En la agenda quedó con su nombre de RRHH (vinculada por el referente).
    completar: (pr) => (/RIGOLET/.test(normalizeText(pr.nombre)) ? { ...pr, nombre: 'RIGOLETTI HERNÁNDEZ VALERIE STEFANY' } : pr),
    especialidad: () => null,
    excluir: (pr) => pr.sheet.trim() === 'Valerie',
    // Químico farmacéutico: su catálogo es de atención farmacéutica; las consultas de la planilla
    // se llevan a la actividad farmacéutica equivalente (criterio, para revisión).
    renombrar: (texto, profesion) => (profesion === 'Químico(a)-Farmacéutico(a)' ? {
      'CONSULTA NUEVA PRESENCIAL': R('atención farmacéutica - revisión de la medicación'),
      'CONSULTA CONTROL PRESENCIAL': R('atención farmacéutica - seguimiento farmacoterapéutico'),
      'CONSULTA ABREVIADA': R('atención farmacéutica - seguimiento farmacoterapéutico'),
      'EDUCACION INDIVIDUAL': R('atención farmacéutica - educación farmacoterapeutica'),
      'INTERCONSULTA A SALA O ACTIVIDAD ENLACE': R('atención farmacéutica - revisión de la medicación C.'),
      'COMITE CLINICO': 'comité de farmacia y terapéutica asistencial y otros comités - asistencia a reuniones',
      'REUNION CLINICA': { actividad: 'Reunión Clínica', proceso: 'Farmacia' },
      'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
    } : {
      'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
      'ACTIVIDAD ADMINISTRATIVA': 'OANC Actividades administrativas',
      'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
      'ACTIVIDADES NO CLINICAS': 'Otras Actividades No Clínicas',
      'CONSULTA NUEVA PRESENCIAL': 'Consulta Nueva Presencial (ESPECIALIDADES)',
      'CONSULTA CONTROL PRESENCIAL': 'Consulta Control  Presencial (ESPECIALIDADES)',
      'PSICOTERAPIA INDIVIDUAL (INCLUYE PRESENCIAL Y REMOTO)': { actividad: 'Psicoterapia Individual (SM) (incluye presencial y remoto)', proceso: 'Ambulatorio' },
      'INTERVENCION PSICOSOCIAL GRUPAL (SM) (INCLUYE PRESENCIAL Y REMOTO)': 'Intervención Psicosocial Grupal (SM)(incluye presencial y remoto)',
      'TELEMEDICINA: TELECONSULTA CONTROL': 'Teleconsulta Control Salud Mental',
      // Sin equivalente exacto en el catálogo de psicólogo: criterio, para revisión.
      'TELEMEDICINA: TELECONSULTA NUEVA': R('Teleconsulta Control Salud Mental'),
      'CONTACTO TELEFONICO: CONSULTA CONTROL': R('Teleconsulta Control Salud Mental'),
      'CONTACTO TELEFONICO: CONSULTORIA A ESTABLECIMIENTO': R('Teleconsultoria Salud Mental'),
      'EDUCACION': R('Otras Actividades Clínicas'),
      'REUNION DE EQUIPO': R('Reunión Clínica'),
    })[normalizeText(texto).replace(/\s+/g, ' ').trim()],
  })),
  // Programación de enfermería de Cardiología (CDT): agenda propia, separada de la médica.
  {
    archivo: 'Cardiología Ad/AGENDA ENFERMEROS CARDIOLOGÍA CDT.xlsx',
    destino: () => 'Cardiología',
    programa: 'ENFERMERIA',
    profesion: () => ENFERMERO,
    especialidad: () => null,
    // La hoja "Nicole Jara" no trae nombre ni RUT en el encabezado: se completa el nombre; el RUT se vincula desde RRHH (Asociar RUT)
    // (única coincidencia: JARA URRUTIA NICOLE ANDREA, policlínico de cardiología).
    completar: (pr) => (pr.sheet.trim() === 'Nicole Jara' && !pr.rut ? { ...pr, nombre: 'NICOLE ANDREA JARA URRUTIA' } : pr),
  },
  {
    archivo: 'Terapeuta ocupacional/Agenda 2027 último.xlsx',
    destino: () => 'Terapeuta Ocupacional',
    profesion: () => 'Terapeuta Ocupacional',
    especialidad: () => null,
    // El catálogo de TO no tiene "Atención en sala": la atención a hospitalizados va como sesión de
    // rehabilitación en proceso Hospitalizado (el tipo de cama queda en la observación del bloque).
    renombrar: (texto) => (/^ATENCION EN SALA/.test(normalizeText(texto))
      ? { ...R('Sesiones de Rehabilitación PRESENCIAL'), proceso: 'Hospitalizado' }
      : { 'PRIORIZACION Y OTORGAMIENTO DE MODALIDAD DE ATENCION': R('Otras Actividades Clínicas') }[normalizeText(texto)]),
  },
  // Kinesiología 2027 (16-12-2026): cuatro planillas con gente distinta (atención abierta, cerrada
  // partes 1 y 2, jefatura y coordinadores). Se cargan con --actualizar sobre kinesiologia-2027.
  ...[
    'AGENDAS 2026 KLGOS ATENCION ABIERTA (1).xlsx',
    'AGENDAS 2026 KLGOS ATENCION CERRADA PARTE 1 (1).xlsx',
    'AGENDAS 2026 KLGOS ATENCION CERRADA PARTE 2 (1).xlsx',
    'AGENDAS 2026 KLGOS JEFATURA Y COORDINADORES.xlsx',
  ].map((archivo) => ({
    archivo: `Kinesología/${archivo}`,
    // Atención cerrada (17-12-2026, indicado por la usuaria): las 12 h de quien hace turno son un
    // turno completo de atención cerrada. "Turno" es la actividad clínica del kine (Otras
    // Actividades Clínicas, Hospitalizado) y el resto de sus bloques va en Hospitalizado; quedan
    // marcados "Tiene turno" (cuarto turno: el reporte lleva su semana a las horas de contrato).
    ...(/CERRADA/.test(archivo) ? { turnoCerrado: true } : {}),
    destino: () => 'Kinesiología',
    servicioNuevo: { specialtyCatalog: 'No Aplica', base: 'kinesiologia' },
    profesion: () => 'Kinesiólogo(a)',
    especialidad: () => null,
    completar: (pr) => {
      const n = normalizeText(pr.nombre);
      // Trae el RUT de Patrick Sepúlveda (misma planilla): queda sin RUT hasta vincularlo en RRHH.
      if (/ALARCON/.test(n)) return { ...pr, rut: null };
      // En la agenda está como "Mirna Contrras Arqueros" (con su RUT).
      if (/^MIRNA CONTRERAS\s*$/.test(n)) return { ...pr, nombre: 'Mirna Contrras Arqueros' };
      return pr;
    },
    renombrar: (texto) => kineRenombrar(texto),
  })),
  // Matronas 2027 (16-12-2026): un archivo por matrona, con --actualizar sobre matronas-2027.
  // No se cargan "AGENDA MATRONAS UMR DESDE MARZO 2026" (versión anterior de Morgado y Canales, que
  // tienen archivo propio) ni "CLINICA ONCOGINE - KAMILA ARENAS" (reemplazada por "Agenda Kamila
  // Arenas 2027").
  ...[
    'AGENDA AVIS MATRONA ARO 2026 (6).xlsx',
    'Agenda Kamila Arenas 2027.xlsx',
    'AGENDA MATRONA CLINICA INFECTOLOGIA - MONICA CASTELLON.xlsx',
    'AGENDA MATRONA CLINICA UMR-UPQ - CAMILA CANALES.xlsx',
    'AGENDA MATRONA COODINADORA ONCOGINE - MADELEINE ESPINOZA.xlsx',
    'AGENDA MATRONA COORDINADORA INFECTOLOGIA - MARIA JOSE ROMERO.xlsx',
    'AGENDA MATRONA COORDINADORA UMR - CAMILA MORGADO.xlsx',
    'AGENDA MATRONA PISO PELVICO -DALIA PARDO - MARZO 2026.xlsx',
    'AGENDA MATRONA SUPERVISORA -MARCELA NUÑEZ.xlsx',
  ].map((archivo) => ({
    archivo: `Matroneria/${archivo}`,
    destino: () => 'Matronas',
    profesion: () => 'Matrón(a)',
    especialidad: () => null,
    // Las planillas usan nombres de actividad médicos: la consulta va a la consulta de matrona de
    // su unidad (ARO, infertilidad UMR, o ginecología y otros).
    renombrar: (texto) => {
      const consulta = /ARO/.test(archivo) ? 'Consulta Matrona ARO'
        : /MORGADO/.test(archivo) ? 'Consulta matrona infertilidad'
        : 'Consulta matrona ginecología y otros';
      return {
        'CONSULTA NUEVA PRESENCIAL': R(consulta),
        'CONSULTA CONTROL PRESENCIAL': R(consulta),
        'CONSULTA NUEVA PRESENCIAL (ESPECIALIDADES)': R(consulta),
        'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
        'CONSERJERIA EN SALUD': 'Consejeria en salud',
        'ADMINISTRACION DE MEDICAMENTOS': R('Procedimientos No Invasivos (Propios)'),
        'PROCEDIMIENTOS MEDICOS/OTROS PROFESIONALES': R('Procedimientos No Invasivos (apoyo Medicos)'),
        'ACTIVIDADES ADMINISTRATIVAS': R('OANC Actividades administrativas'),
      }[normalizeText(texto).replace(/\s+/g, ' ')];
    },
  })),
  // Kinesiología (CDT): servicio nuevo, sin agenda 2026.
  {
    archivo: 'Kinesología/Agenda 2027 kinesiólogos CDT.xlsx',
    destino: () => 'Kinesiología',
    servicioNuevo: { specialtyCatalog: 'No Aplica', base: 'kinesiologia' },
    profesion: () => 'Kinesiólogo(a)',
    especialidad: () => null,
    renombrar: (texto) => kineRenombrar(texto),
  },
  // Fonoaudiología: reemplaza la copia provisional fonoaudiologos-2027 (copiada de la 2026).
  {
    archivo: 'Fonoaudiologia/AGENDAS FONOAUDIOLOGIA 2027 (Autoguardado) (1).xlsx',
    destino: () => 'Fonoaudiólogos',
    profesion: () => 'Fonoaudiólogo(a)',
    especialidad: () => null,
    renombrar: (texto) => ({
      'SESIONES DE REHABILITACION': 'Sesiones de Rehabilitación PRESENCIAL',
      'EVALUACION INICIAL': 'Evaluación inicial PRESENCIAL',
      'EVALUACION INTERMEDIA': 'Evaluación intermedia PRESENCIAL',
      'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
      'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
      'TALLERES': 'Taller Grupal',
      'OTROS ACTIVIDADES CLINICAS': 'Otras Actividades Clínicas',
      'OTROS ACTIVIDADES NO CLINICAS': 'Otras Actividades No Clínicas',
      'CONSULTA NUEVA PRESENCIAL': 'Consulta Nueva Presencial (ESPECIALIDADES)',
      'EVALUACION NUEVA': 'Evaluación inicial PRESENCIAL',
      'CASO CLINICO': 'Gestión de Casos',
      // Sin equivalente directo en el catálogo: quedan marcadas para revisar.
      'POLICLINICO DE CHOQUE': R('Consulta Nueva Presencial (ESPECIALIDADES)'),
      'SESION MULTI': R('Sesiones de Rehabilitación PRESENCIAL'),
    })[normalizeText(texto)],
  },
  // Cirugía Infantil = Cirugía Pediátrica. Sin agenda 2026 en la plataforma: se carga con
  // --periodo 2026 desde "Programación 2026\Agendas Especialidades 2026" (versión de sept. 2026).
  {
    archivo: 'Cirugía Infantil/Cirugia Pediatrica 2026.xlsx',
    destino: () => 'Cirugía Pediátrica',
    servicioNuevo: { specialtyCatalog: 'CIRUGÍA PEDIÁTRICA', base: 'cirugiapediatrica' },
    profesion: () => MEDICO,
    especialidad: () => null,
  },
  // CESAM Centro: 4 planillas (médica/profesionales × adulto/infantoadolescente) en una sola agenda
  // por dispositivo, igual que cesamcentro-2026. La hoja no trae la profesión de los no médicos:
  // se toma de PROFESION_CESAM_CENTRO (agenda 2026 + confirmación del usuario para los nuevos).
  ...[
    ['Programación médica 2027 Cesam centro adultos - Enero.xlsx', true, false],
    ['Programacion médica 2027 Cesam Centro Infantoadolescente - Enero.xlsx', true, true],
    ['Programación profesionales 2027 Cesam Centro Adulto - Enero.xlsx', false, false],
    ['Programación profesionales 2027 Cesam Centro Infantoadolescente - Enero.xlsx', false, true],
  ].map(([archivo, medica, infanto]) => ({
    archivo: `Salud Mental/Cesam Centro/${archivo}`,
    destino: () => 'Salud Mental CESAM Centro',
    profesion: (pr) => (medica ? MEDICO : PROFESION_CESAM_CENTRO[normalizeText(pr.nombre)] ?? null),
    especialidad: () => (infanto ? 'PSIQUIATRÍA PEDIÁTRICA Y DE LA ADOLESCENCIA' : null),
    renombrar: RENOMBRAR_CESAM,
  })),
  // CESAM Las Compañías: la hoja trae la profesión en "especialidad". Como en cesamcias-2026, solo
  // profesionales: PROGRAMACION TENS.xlsx y la trabajadora comunitaria quedan fuera.
  ...[
    ['PROGRAMACION MEDICA 2027.xlsx', true],
    ['2027 PROG PROFESIONALES.xlsx', false],
  ].map(([archivo, medica]) => ({
    archivo: `Salud Mental/Cesam Las compañías/${archivo}`,
    destino: () => 'Salud Mental CESAM Las Compañías',
    profesion: (pr) => (medica ? MEDICO : profesionDesdeEspecialidad(pr.especialidad)),
    especialidad: (pr) => (medica && /PEDIATRICA/.test(normalizeText(pr.especialidad)) ? 'PSIQUIATRÍA PEDIÁTRICA Y DE LA ADOLESCENCIA' : null),
    excluir: (pr) => /COMUNITARI/.test(normalizeText(pr.especialidad)),
    renombrar: RENOMBRAR_CESAM_LC,
  })),
];

// Las Compañías: textos que no existen para esa profesión. `R(...)` = criterio (se marca ⚠ REVISAR).
// Médicos: ingreso → mismo criterio que cesamcias-2026; control SM → control de especialidad.
const R = (a) => ({ actividad: a, revisar: true });
function RENOMBRAR_CESAM_LC(texto, profesion) {
  const t = normalizeText(texto).replace(/\s+/g, ' ');
  const med = profesion === MEDICO;
  const reglas = med ? {
    'CONSULTA INGRESO EQUIPO DE SALUD MENTAL': R('Consulta Ingreso Hospital de Día y UHCIP (SM)'),
    'CONSULTA CONTROL PRESENCIAL (SM)': 'Consulta Control de especialidad Presencial',
    'CONSULTA CONTROL SALUD MENTAL': 'Consulta Control de especialidad Presencial',
    'VISITA INTEGRAL DE SALUD MENTAL': 'Visita Integral de Salud Mental (SM)',
    'DERIVACION ASISTIDA SM': R('Gestión de Casos'),
    'GESTION TERAPEUTICA': R('Gestión de Casos'),
    'ATENCION DE ENLACE O INTERCONSULTA A SALA': R('Interconsulta'),
  } : {
    'VISITA INTEGRAL DE SALUD MENTAL': 'Visita Integral de Salud Mental (SM)',
    'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
    'CONSULTA ABREVIADA NO MEDICA': profesion === 'Terapeuta Ocupacional' ? R('Consulta Control  Presencial (SM)')
      : profesion === 'Psicopedagogo(a)' ? R('Consulta Control Salud Mental') : undefined,
    'GESTION TERAPEUTICA': profesion === ENFERMERO || profesion === 'Psicopedagogo(a)' ? R('Gestión de Casos SM') : undefined,
    'TELEMEDICINA: TELECONSULTA CONTROL SALUD MENTAL': profesion === ENFERMERO ? 'Telemedicina: Teleconsulta Control' : 'Teleconsulta Control Salud Mental',
    'TELECONSULTA CONTROL SALUD MENTAL': profesion === ENFERMERO ? 'Telemedicina: Teleconsulta Control' : undefined,
  };
  return reglas[t] ?? RENOMBRAR_CESAM(texto, profesion);
}

function profesionDesdeEspecialidad(esp) {
  const t = normalizeText(esp);
  if (/TERAPEUTA OCUPACIONAL/.test(t)) return 'Terapeuta Ocupacional';
  if (/TRABAJADOR SOCIAL|ASISTENTE/.test(t)) return 'Asistente Social';
  if (/PSICOPEDAGOG/.test(t)) return 'Psicopedagogo(a)';
  if (/PSICOLOG/.test(t)) return 'Psicólogo(a) Clínica';
  if (/ENFERMER/.test(t)) return ENFERMERO;
  return null;
}

// CESAM: textos de planilla → actividad del catálogo, con el mismo criterio de cesamcentro-2026.
// Se aplica ANTES de buscar en el catálogo (aunque el texto exista tal cual, ej. Visita Domiciliaria).
// Valor: texto, o función (profesión) → texto | undefined (undefined = sin cambio).
function RENOMBRAR_CESAM(texto, profesion) {
  const med = profesion === MEDICO;
  const t = normalizeText(texto).replace(/\s+/g, ' ');
  const reglas = {
    // Criterio 2026 confirmado para 2027: visita domiciliaria → visita integral.
    'VISITA DOMICILIARIA': 'Visita Integral de Salud Mental (SM)',
    'TRABAJO SECTORIAL': 'Trabajo sectorial (SM)',
    'TRABAJO INTERSECTORIAL': 'Trabajo intersectorial (SM)',
    'CONSULTORIA CON APS O MACRORRED': med ? 'Consultoría de Salud Mental' : 'Consultoría en Salud Mental (Presencial)',
    'CONSULTA NUEVA PRESENCIAL': med ? undefined : 'Consulta Nueva Presencial (SM)',
    'CONSULTA CONTROL PRESENCIAL': med ? undefined : profesion === 'Psicopedagogo(a)' ? 'Consulta Control Salud Mental' : 'Consulta Control  Presencial (SM)',
    'TELEMEDICINA: TELECONSULTA CONTROL': med || profesion === ENFERMERO ? undefined : 'Teleconsulta Control Salud Mental',
    'INTERVENCION PSICOSOCIAL GRUPAL (SM) (INCLUYE PRESENCIAL Y REMOTO)': med ? undefined : 'Intervención Psicosocial Grupal (SM)(incluye presencial y remoto)',
    'ACTIVIDADES DE CUIDADO DEL EQUIPO (SM)': med ? undefined : 'Actividades de cuidado del equipo',
    'ACTIVIDADES ADMINISTRATIVAS': med ? undefined : 'OANC Actividades administrativas',
    'GESTION DE CASOS': med || profesion === ENFERMERO ? undefined : 'Gestión de Casos SM',
    'OTROS ACTIVIDADES CLINICAS': 'Otras Actividades Clínicas',
  };
  return reglas[t];
}

const PSICOLOGO = 'Psicólogo(a) Clínica';
const AS = 'Asistente Social';
const PROFESION_CESAM_CENTRO = Object.fromEntries(Object.entries({
  [PSICOLOGO]: ['PSICOLOGA PATRICIA CORTES RIVERA', 'MARÍA JOSÉ CAMPOS ACEVEDO', 'DANIELA CACERES GARCIA', 'CONSTANZA ARAYA DE VILLAR',
    'VALENTINA GARCÍA PINEDA', 'GERMAN RIVERA ROBLES', 'MARCELA VÁSQUEZ MACHUCA', 'Silvana Andrea Álvarez Gálvez', 'Leslie Naralit Rivera Araya',
    'María Teresa Parraguez Lira', 'Marcela Torres Olivares', 'Carolina Gutiérrez Madrigal'],
  [AS]: ['T.SOCIAL MARIA LUISA CARABANTES CASTILLO', 'Sebastián Rodrigo Araya Villegas', 'Camila Lorena Castillo Juerta', 'Carolina Alvarez Naveas'],
  'Terapeuta Ocupacional': ['KAREN SEPULVEDA', 'Cindy Castillo Cárcamo'],
  'Psicopedagogo(a)': ['Lucy Lya Nuñez Rojas'],
  [ENFERMERO]: ['Pia Vega', 'Ivis Morejón Menes'],
}).flatMap(([prof, nombres]) => nombres.map((n) => [normalizeText(n), prof])));

// Equivalencias para textos de planilla que no existen tal cual en el catálogo. Clave: texto
// normalizado (normalizeText). Valor: actividad del catálogo, o un objeto por servicio/profesión.
// `revisar: true` marca las que son criterio (no solo diferencia de escritura) para la revisión.
const TURNO = { turno: true };
// Actividades de las planillas de Kinesiología → catálogo de Kinesiólogo(a).
function kineRenombrar(texto) {
  return ({
    'EVALUACION INICIAL': 'Evaluación inicial PRESENCIAL',
    'EVALUACION INTERMEDIA': 'Evaluación intermedia PRESENCIAL',
    'SESIONES DE REHABILITACION': 'Sesiones de Rehabilitación PRESENCIAL',
    'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
    'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
    'TALLERES': 'Taller Grupal',
    'PROCEDIMIENTOS PROFESIONALES NO MEDICOS': R('Procedimientos No Invasivos (Propios)'),
  })[normalizeText(texto)];
}

const EQUIVALENCIAS = {
  'CONSULTA NUEVA PRESENCIAL': { [MEDICO]: 'Consulta Nueva de especialidad Presencial', [ENFERMERO]: 'Consulta Nueva Presencial (ESPECIALIDADES)' },
  'CONSULTA NUEVA': { [MEDICO]: 'Consulta Nueva de especialidad Presencial' },
  'CONSULTA NUEVA ESPECIALIDAD': { [MEDICO]: 'Consulta Nueva de especialidad Presencial' },
  'CONSULTA CONTROL PRESENCIAL': { [MEDICO]: 'Consulta Control de especialidad Presencial', [ENFERMERO]: 'Consulta Control  Presencial (ESPECIALIDADES)' },
  'CONSULTA CONTROL ESPECIALIDAD': { [MEDICO]: 'Consulta Control de especialidad Presencial' },
  'CONSULTA ABREVIADA': { [MEDICO]: 'Consulta Abreviada Médica Presencial', [ENFERMERO]: 'Consulta Abreviada no Médica' },
  'CONSULTA ABREVIADA /RECETAS': { [MEDICO]: 'Consulta Abreviada Médica Presencial' },
  'CONSULTA ABREVIADA/RECETAS': { [MEDICO]: 'Consulta Abreviada Médica Presencial' },
  'OTROS ACTIVIDADES CLINICAS': 'Otras Actividades Clínicas',
  'OTRAS ACTIVIDADES CLINICAS': 'Otras Actividades Clínicas',
  'OTRAS ACTIVIDADES NO CLINICAS': 'Otras Actividades No Clínicas',
  'OTROS ACTIVIDADES NO CLINICAS': { [ENFERMERO]: 'OANC Actividades administrativas', defecto: 'Otras Actividades No Clínicas', revisar: true },
  'ACTIVIDADES ADMINISTRATIVAS': { [MEDICO]: 'Otras Actividades No Clínicas', [ENFERMERO]: 'OANC Actividades administrativas', revisar: true },
  'INTERCONSULTA A SALA O ACTIVIDAD ENLACE': 'Interconsulta',
  'PROCEDIMIENTOS MEDICOS/OTROS PROFESIONALES': { [MEDICO]: 'Otros procedimientos médicos', [ENFERMERO]: 'Procedimientos No Invasivos (Propios)' },
  'PROCEDIMIENTOS MEDICOS/ OTROS PROFESIONALES': { [MEDICO]: 'Otros procedimientos médicos' },
  'COMITE CLINICO': { [MEDICO]: 'Comité Clínico', [ENFERMERO]: 'Comité clínico' },
  'REUNION CLINICA': 'Reunión Clínica',
  'REUNION TECNICO ADMINISTRATIVA': 'Reunión Técnica Administrativa',
  'REUNION TECNICA ADMINISTRATIVA': 'Reunión Técnica Administrativa',
  'REUNION TECNICO ADMINSITRATIVA': 'Reunión Técnica Administrativa',
  'GESTION DE CASOS': 'Gestión de Casos',
  'GESTION DE CASO': 'Gestión de Casos',
  'GESTION CASO CLINICO': 'Gestión de Casos',
  'GESTION CASOS CLINICOS': 'Gestión de Casos',
  'ADMINISTRATIVO JEFATURA': 'Gestión Organizacional (Administrativo/ Jefatura)',
  'GESTION JEFATURA': 'Gestión Organizacional (Administrativo/ Jefatura)',
  'GESTION ORGANIZACIONAL (ADMINISTRATIVO/JEFATURA)': 'Gestión Organizacional (Administrativo/ Jefatura)',
  'PABELLON CIRUGIA MAYOR': 'Pabellon Cirugía Mayor',
  'PABELLON CIRUGIA MAYOR AMBULATORIA': 'Pabellon Cirugía Mayor Ambulatoria',
  'TELECONSULTORIA': 'Teleconsultoria OTRAS ESPECIALIDADES',
  // --- criterio, para revisión ---
  'VISITA A SALA HOSPITALIZADO': { porServicio: { Obstetricia: 'Visita a sala Hospitalizado cama básica Adulto' }, defecto: 'Atención en sala', revisar: true },
  'VISITA SALA HOSPITALIZADO': { porServicio: { Obstetricia: 'Visita a sala Hospitalizado cama básica Adulto' }, defecto: 'Atención en sala', revisar: true },
  'VISITA PACIENTES HOSPITALIZADAS': { porServicio: { Obstetricia: 'Visita a sala Hospitalizado cama básica Adulto' }, defecto: 'Atención en sala', revisar: true },
  'EDUCACION INDIVIDUAL': { [MEDICO]: 'Otras Actividades Clínicas', [ENFERMERO]: 'Educación Individual', revisar: true },
  'PABELLON CESAREAS ELECTIVAS': { defecto: 'Pabellon Cirugía Obstétrica', revisar: true },
  'PROCEDIMIENTOS ECOGRAFICOS': { defecto: 'Ecografía Obstétrica', revisar: true },
  'PROCEDIENTO ECOGRAFIAS GINECOLOGICAS': { defecto: 'Procedimientos especialidad', revisar: true },
  'REUNION DE SERVICIO': { defecto: 'Reunión Técnica Administrativa', revisar: true },
  'ATENCION NUTRICIONAL INTENSIVA': { defecto: 'Atención en sala', revisar: true },
  // Reumatología 2027: la agenda vigente programa las infiltraciones como procedimiento de especialidad.
  'PROCEDIMIENTO: INFILTRACIONES': { defecto: 'Procedimientos especialidad', revisar: true },
  // MFyR 2027: el catálogo de Fisiatría no tiene pabellón; decisión del referente (19-11-2026).
  'PABELLON CIRUGIA MENOR': { porServicio: { 'Medicina Física y Rehabilitación': 'Infiltraciones (rehabilitación)' }, revisar: true },
  'REFUERZO TURNO': { ...TURNO, revisar: true },
  'TURNO HOSPITALIZADOS': TURNO,
  'TURNO URGENCIAS': TURNO,
  'TURNO': TURNO,
  'TURNOS': TURNO,
  'TURNO (TODAS LAS UNIDADES HOSPITALARIAS)': TURNO,
};

function equivalencia(texto, profesion, servicio) {
  const e = EQUIVALENCIAS[normalizeText(texto)];
  if (e == null) return null;
  if (typeof e === 'string') return { actividad: e, revisar: false };
  if (e.turno) return { turno: true, revisar: !!e.revisar, etiqueta: String(texto).trim() };
  const actividad = e.porServicio?.[servicio] ?? e[profesion] ?? e.defecto ?? null;
  return actividad ? { actividad, revisar: !!e.revisar } : null;
}

const prisma = new PrismaClient();
async function retry(fn, label) {
  for (let i = 1; i <= 8; i++) {
    try { return await fn(); } catch (e) {
      if (!/Can't reach|P1001|P1017|connection/i.test(e.message)) throw e;
      console.log(`  (sin conexión a la base, reintento ${i} — ${label})`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  throw new Error(`Sin conexión a la base tras reintentos: ${label}`);
}

// ---- Cálculos derivados (mismos criterios que recomputeAgendaDerivedData en server/index.js) ----
const PROCESOS = ['Ambulatorio', 'Hospitalizado', 'Quirúrgico', 'Urgencia'];
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const LABELS = [];
for (let m = 8 * 60; m < 20 * 60; m += 30) {
  const f = (x) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
  LABELS.push(`${f(m)}–${f(m + 30)}`);
}
function horasYDistribucion(bloques) {
  const horas = Object.fromEntries(PROCESOS.map((p) => [p, 0]));
  const dist = Object.fromEntries(DIAS.map((d) => [d, Object.fromEntries(LABELS.map((l) => [l, 0]))]));
  for (const b of bloques) {
    if (b.isShift) continue;
    if (b.process in horas) horas[b.process] += b.durationMinutes / 60;
    if (!dist[b.day]) continue;
    LABELS.forEach((label, i) => {
      const ini = 8 * 60 + i * 30;
      const ov = Math.min(b.startMinutes + b.durationMinutes, ini + 30) - Math.max(b.startMinutes, ini);
      if (ov > 0) dist[b.day][label] += ov / 60;
    });
  }
  return { horas, dist };
}
const rendimiento = (cupos, min) => (!cupos || !min ? 0 : Math.round((cupos / (min / 60)) * 100) / 100);

// ---- 1. Leer planillas y agrupar profesionales por servicio destino ----
const porServicio = new Map(); // servicio -> [{ pr, profesion, especialidad }]
const serviciosNuevos = new Map(); // servicio -> { specialtyCatalog, base } (se crea si no existe)
const externalIdFijo = new Map(); // servicio -> externalId de una agenda creada en la plataforma
const omitidas = [];
for (const cfg of ARCHIVOS.filter((c) => !SOLO || c.archivo.toLowerCase().includes(SOLO.toLowerCase()))) {
  if (ORIGEN && !fs.existsSync(path.join(CARPETA, cfg.archivo))) { console.log(`  (no está en la carpeta) ${cfg.archivo}`); continue; }
  let buf = fs.readFileSync(path.join(CARPETA, cfg.archivo));
  // Planillas de una sola hoja "Hoja1" (formato simple por profesional): el lector la excluye por
  // nombre, así que se renombra con el nombre del archivo.
  {
    const wb = XLSX.read(buf);
    if (wb.SheetNames.length === 1 && wb.SheetNames[0] === 'Hoja1') {
      const nuevo = path.basename(cfg.archivo, '.xlsx').slice(0, 30);
      wb.Sheets[nuevo] = wb.Sheets.Hoja1; delete wb.Sheets.Hoja1; wb.SheetNames[0] = nuevo;
      buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    }
  }
  const parsed = parseAgendaWorkbook(buf);
  for (const o of parsed.omitidas) if (!/^\d+$/.test(o.sheet.trim()) && !/referencia/.test(o.motivo)) omitidas.push(`${cfg.archivo} › ${o.sheet}: ${o.motivo}`);
  for (const prOriginal of parsed.profesionales) {
    const pr = cfg.completar ? cfg.completar(prOriginal) : prOriginal;
    if (cfg.excluir?.(pr)) { omitidas.push(`${cfg.archivo} › ${pr.sheet}: excluida (no es profesional programable)`); continue; }
    if (PROFESIONAL && !normalizeText(pr.nombre).includes(normalizeText(PROFESIONAL))) continue;
    const servicio = cfg.programa && cfg.programa !== 'MEDICA' ? `${cfg.destino(pr)}#${cfg.programa}` : cfg.destino(pr);
    if (!porServicio.has(servicio)) porServicio.set(servicio, []);
    // Atención cerrada con turno: todo a Hospitalizado y el turno como Otras Actividades Clínicas.
    const conTurno = cfg.turnoCerrado && pr.bloques.some((b) => /^TURNO/.test(normalizeText(b.actividad)));
    const renombrar = conTurno
      ? (texto, profesion) => {
          if (/^TURNO/.test(normalizeText(texto))) return { actividad: 'Otras Actividades Clínicas', proceso: 'Hospitalizado' };
          const r = cfg.renombrar?.(texto, profesion);
          return { ...(typeof r === 'object' && r ? r : { actividad: r || equivalencia(texto, profesion, 'Kinesiología')?.actividad || texto }), proceso: 'Hospitalizado' };
        }
      : cfg.renombrar;
    porServicio.get(servicio).push({ pr, profesion: cfg.profesion(pr), especialidad: cfg.especialidad(pr), archivo: cfg.archivo, renombrar, hasTurno: conTurno });
    if (cfg.externalId) externalIdFijo.set(servicio, cfg.externalId);
    if (cfg.servicioNuevo) serviciosNuevos.set(servicio, cfg.servicioNuevo);
  }
}

// ---- 2. Resolver actividades contra el catálogo ----
// Solo el catálogo de las profesiones que se cargan (bajar el catálogo completo es lento en la red del hospital).
const profesionesUsadas = [...new Set([...porServicio.values()].flat().map((x) => x.profesion).filter(Boolean))];
console.log(`Leyendo catálogo de: ${profesionesUsadas.join(', ')}…`);
const catalogo = await retry(() => prisma.catalogActivity.findMany({ where: { profession: { in: profesionesUsadas } } }), 'catálogo');
console.log(`  ${catalogo.length} actividades`);
const usadas = new Map(); // "origen → destino" -> { n, revisar, servicios }
const errores = [];
const plan = [];
for (const [claveServicio, profs] of porServicio) {
  // "Cardiología#ENFERMERIA" = programación de enfermería del servicio Cardiología.
  const [servicioNombre, programa = 'MEDICA'] = claveServicio.split('#');
  const nuevo = serviciosNuevos.get(claveServicio);
  let servicio = await retry(() => prisma.service.findUnique({ where: { name: servicioNombre } }), 'servicio');
  if (!servicio && nuevo) servicio = { id: null, name: servicioNombre, specialtyCatalog: nuevo.specialtyCatalog, chiefName: null, crear: true };
  if (!servicio) { errores.push(`No existe el servicio "${servicioNombre}"`); continue; }
  const agenda2026 = servicio.id && PERIODO !== 2026
    ? await retry(() => prisma.agenda.findFirst({ where: { serviceId: servicio.id, planningPeriod: 2026 }, orderBy: { updatedAt: 'desc' } }), 'agenda 2026')
    : null;
  const base = (agenda2026?.externalId || nuevo?.base || servicioNombre).replace(/-20\d\d$/, '');
  const SUFIJO_PROGRAMA = { ENFERMERIA: 'enfermeria', TECNOLOGIA_MEDICA: 'tm' };
  const externalId = externalIdFijo.get(claveServicio) ?? (SUFIJO_PROGRAMA[programa] ? `${base}-${SUFIJO_PROGRAMA[programa]}-${PERIODO}` : `${base}-${PERIODO}`);
  const existe = await retry(() => prisma.agenda.findUnique({ where: { externalId }, include: { _count: { select: { audits: { where: { NOT: { userName: 'DDI (importación)' } } } } } } }), 'existe');
  if (PARCIAL && !existe) { errores.push(`${PROFESIONAL ? '--profesional' : '--actualizar'} requiere que exista la agenda ${externalId}.`); continue; }
  if (PROFESIONAL) {
    if (profs.length !== 1) { errores.push(`--profesional "${PROFESIONAL}" coincide con ${profs.length} hojas: ${profs.map((x) => x.pr.nombre).join(', ') || 'ninguna'}.`); continue; }
  } else if (existe && !REEMPLAZAR && !ACTUALIZAR && !ORIGEN) { errores.push(`Ya existe la agenda ${externalId} — no se duplica (usa --reemplazar para recrearla o --actualizar para cargar solo los profesionales de la planilla).`); continue; }
  if (!PARCIAL && existe && existe._count.audits > 0) { errores.push(`La agenda ${externalId} ya fue editada en la plataforma (${existe._count.audits} cambios) — no se reemplaza.`); continue; }
  if (ACTUALIZAR) {
    // Vista previa de a quién se reconoce en la agenda y a quién se agrega.
    const actuales = await retry(() => prisma.agendaProfessional.findMany({ where: { agendaId: existe.id }, include: { blocks: { select: { durationMinutes: true } } } }), 'profesionales');
    const vistos = new Set();
    for (const { pr } of profs) {
      const prof = buscarProfesional(actuales, pr);
      const horasPlanilla = pr.bloques.reduce((s, b) => s + b.duracionMin, 0) / 60;
      if (prof && vistos.has(prof.id)) { errores.push(`${externalId}: dos hojas de la planilla corresponden a ${prof.name}.`); continue; }
      if (prof) vistos.add(prof.id);
      const horasAgenda = prof ? prof.blocks.reduce((s, b) => s + b.durationMinutes, 0) / 60 : 0;
      console.log(`  ${externalId} › ${pr.nombre}: ${prof ? `actualiza a ${prof.name} (${horasAgenda.toFixed(1)} h → ${horasPlanilla.toFixed(1)} h)` : `NUEVO en la agenda (${horasPlanilla.toFixed(1)} h)`}`);
    }
    const quedan = actuales.filter((a) => !vistos.has(a.id)).map((a) => a.name);
    if (quedan.length) console.log(`  ${externalId}: sin cambios ${quedan.length} profesional(es): ${quedan.join(', ')}`);
  }

  const profesionales = [];
  for (const { pr, profesion, especialidad, renombrar, archivo, hasTurno } of profs) {
    if (!profesion) { errores.push(`${servicioNombre} › ${pr.nombre}: profesión desconocida`); continue; }
    const esp = especialidad || servicio.specialtyCatalog;
    const candidatos = catalogo.filter((c) => c.profession === profesion && (c.specialty === esp || c.specialty === 'No Aplica'));
    const buscar = (texto, proceso) => {
      const filas = candidatos.filter((c) => (c.activity === texto || normalizeText(c.activity) === normalizeText(texto))
        && (!proceso || c.process === proceso));
      filas.sort((a, b) => (a.specialty === esp ? 0 : 1) - (b.specialty === esp ? 0 : 1) || (a.process === 'Ambulatorio' ? 0 : 1) - (b.process === 'Ambulatorio' ? 0 : 1));
      return filas[0] || null;
    };
    const bloques = [];
    for (const b of pr.bloques) {
      const rn = typeof renombrar === 'function' ? renombrar(b.actividad, profesion) : undefined;
      const renombre = typeof rn === 'object' && rn ? rn.actividad : rn;
      let cat = buscar(renombre || b.actividad, typeof rn === 'object' ? rn?.proceso : undefined);
      let eq = null;
      if (renombre && cat) {
        const key = `${b.actividad}  →  ${cat.process}: ${cat.activity}`;
        const u = usadas.get(key) || { n: 0, revisar: !!rn?.revisar || /VISITA DOMICILIARIA/.test(normalizeText(b.actividad)), servicios: new Set() };
        u.n++; u.servicios.add(servicioNombre); usadas.set(key, u);
      }
      if (!cat) {
        eq = equivalencia(b.actividad, profesion, servicioNombre);
        if (eq?.actividad) cat = buscar(eq.actividad);
      }
      if (!cat && !eq?.turno) {
        errores.push(`${servicioNombre} › ${pr.nombre} (${profesion}/${esp}): "${b.actividad}"${eq ? ` → "${eq.actividad}" no existe para esa profesión/especialidad` : ' sin equivalencia'}`);
        continue;
      }
      if (eq) {
        const key = `${b.actividad}  →  ${eq.turno ? '[TURNO]' : `${cat.process}: ${cat.activity}`}`;
        const u = usadas.get(key) || { n: 0, revisar: eq.revisar, servicios: new Set() };
        u.n++; u.servicios.add(servicioNombre); usadas.set(key, u);
      }
      bloques.push(eq?.turno
        ? { day: b.dia, startMinutes: b.inicioMin, durationMinutes: b.duracionMin, sourceActivity: String(b.actividad).trim(), process: null, activity: eq.etiqueta, isShift: true, isClinical: true, hasPerformance: false, performance: 0, box: b.box, observations: `Planilla: ${b.actividad}` }
        : { day: b.dia, startMinutes: b.inicioMin, durationMinutes: b.duracionMin, sourceActivity: String(b.actividad).trim(), process: cat.process, activity: cat.activity, catalogActivityId: cat.id, isShift: false, isClinical: cat.isClinical, hasPerformance: cat.hasPerformance && b.cupos != null, performance: rendimiento(b.cupos, b.duracionMin), box: b.box, ...(renombre && normalizeText(renombre) !== normalizeText(b.actividad) && rn?.revisar ? { observations: `Planilla: ${b.actividad}` } : {}) });
    }
    profesionales.push({ pr, profesion, especialidad, bloques, archivo, hasTurno });
  }
  plan.push({ servicio, programa, agenda2026: programa === 'MEDICA' ? agenda2026 : null, externalId, profesionales, reemplazaId: existe?.id ?? null, parcial: PARCIAL ? existe : null });
}

if (ORIGEN) {
  let total = 0;
  for (const p of plan.filter((x) => x.parcial)) {
    const actuales = await retry(() => prisma.agendaProfessional.findMany({ where: { agendaId: p.parcial.id } }), 'profesionales');
    const fila = { pid: [], day: [], st: [], du: [], src: [] };
    for (const x of p.profesionales) {
      const prof = buscarProfesional(actuales, x.pr);
      if (!prof) { console.log(`  ${p.externalId} › ${x.pr.nombre}: no está en la agenda`); continue; }
      for (const b of x.pr.bloques) {
        fila.pid.push(prof.id); fila.day.push(b.dia); fila.st.push(b.inicioMin); fila.du.push(b.duracionMin); fila.src.push(String(b.actividad).trim());
      }
    }
    if (!fila.pid.length) continue;
    const n = await retry(() => prisma.$executeRawUnsafe(
      `UPDATE "AgendaBlock" b SET "sourceActivity" = v.src
         FROM (SELECT unnest($1::text[]) pid, unnest($2::text[]) dia, unnest($3::int[]) st, unnest($4::int[]) du, unnest($5::text[]) src) v
        WHERE b."professionalId" = v.pid AND b.day = v.dia AND b."startMinutes" = v.st AND b."durationMinutes" = v.du AND b."sourceActivity" IS NULL`,
      fila.pid, fila.day, fila.st, fila.du, fila.src), 'origen');
    total += n;
    console.log(`  ✔ ${p.externalId}: ${n} bloques con prestación original (de ${fila.pid.length} en la planilla)`);
  }
  console.log(`\nORIGEN: ${total} bloques completados.`);
  await prisma.$disconnect();
  process.exit();
}

// ---- 3. Informe ----
console.log(`\n===== PERIODO ${PERIODO} (${VIGENCIA.desde} a ${VIGENCIA.hasta}) — ${APLICAR ? 'APLICANDO' : 'SIMULACIÓN'} =====`);
for (const p of plan) {
  const nb = p.profesionales.reduce((s, x) => s + x.bloques.length, 0);
  const { horas } = horasYDistribucion(p.profesionales.flatMap((x) => x.bloques));
  const otrasEsp = p.profesionales.filter((x) => x.especialidad).map((x) => `${x.pr.nombre} (${x.especialidad})`);
  const tipos = {}; p.profesionales.forEach((x) => (tipos[x.profesion] = (tipos[x.profesion] || 0) + 1));
  console.log(`\n▶ ${p.servicio.name}${p.programa !== 'MEDICA' ? ` [${p.programa}]` : ''} → nueva agenda ${p.externalId}  [2026: ${p.agenda2026?.externalId || '—'}]`);
  console.log(`  ${p.profesionales.length} profesionales ${JSON.stringify(tipos)}, ${nb} bloques, horas ${JSON.stringify(Object.fromEntries(Object.entries(horas).map(([k, v]) => [k, Math.round(v * 10) / 10])))}`);
  if (otrasEsp.length) console.log(`  con especialidad propia: ${otrasEsp.join('; ')}`);
}
console.log('\n--- Hojas omitidas (vacías o sin formato de horario) ---');
omitidas.forEach((o) => console.log('  ' + o));
console.log('\n--- Equivalencias aplicadas (texto planilla → catálogo) [bloques] ---');
const filas = [...usadas.entries()].sort((a, b) => Number(b[1].revisar) - Number(a[1].revisar) || a[0].localeCompare(b[0]));
for (const [k, u] of filas) console.log(`  ${u.revisar ? '⚠ REVISAR ' : '          '}${k}  [${u.n}] (${[...u.servicios].join(', ')})`);
if (errores.length) {
  console.log('\n--- ERRORES (no se guarda nada) ---');
  errores.forEach((e) => console.log('  ✖ ' + e));
  process.exitCode = 1;
  await prisma.$disconnect();
  process.exit();
}

// ---- 4. Guardar ----
if (!APLICAR) {
  console.log('\nSIMULACIÓN OK: no se guardó nada. Ejecuta con --aplicar para guardar.');
  await prisma.$disconnect();
  process.exit();
}
const fecha = new Date().toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/Santiago' });
await retry(() => prisma.$transaction(async (tx) => {
  for (const p of plan) {
    if (p.parcial) {
      // Recarga de un solo profesional: se reemplazan sus bloques y se recalculan las horas.
      const agenda = p.parcial;
      for (const x of p.profesionales) {
        const rutDigits = x.pr.rut ? x.pr.rut.replace(/[^0-9kK]/g, '').slice(0, -1) : null;
        const actuales = await tx.agendaProfessional.findMany({ where: { agendaId: agenda.id } });
        let prof = buscarProfesional(actuales, x.pr);
        let nuevo = false;
        if (!prof && ACTUALIZAR) {
          // No estaba en la agenda: se agrega al final.
          prof = await tx.agendaProfessional.create({
            data: {
              agendaId: agenda.id,
              externalId: `${p.externalId}-${rutDigits ? x.pr.rut.replace(/[^0-9kK]/g, '') : x.pr.sheet.replace(/\W+/g, '')}`,
              name: x.pr.nombre, type: x.profesion, professionCatalog: x.profesion, rut: rutDigits,
              specialtyCatalog: x.especialidad, sortOrder: actuales.reduce((m, a) => Math.max(m, a.sortOrder), -1) + 1, hasTurno: !!x.hasTurno,
            },
          });
          nuevo = true;
        }
        if (!prof) throw new Error(`${x.pr.nombre} no está en la agenda ${p.externalId}.`);
        if (!nuevo && rutDigits && !prof.rut) await tx.agendaProfessional.update({ where: { id: prof.id }, data: { rut: rutDigits } });
        if (x.hasTurno && !prof.hasTurno) await tx.agendaProfessional.update({ where: { id: prof.id }, data: { hasTurno: true } });
        const borrados = await tx.agendaBlock.deleteMany({ where: { professionalId: prof.id } });
        if (x.bloques.length) await tx.agendaBlock.createMany({ data: x.bloques.map((b) => ({ ...b, agendaId: agenda.id, professionalId: prof.id })) });
        const todos = await tx.agendaBlock.findMany({ where: { agendaId: agenda.id } });
        const { horas, dist } = horasYDistribucion(todos);
        await tx.agenda.update({
          where: { id: agenda.id },
          data: { hoursJson: JSON.stringify(horas), distributionJson: JSON.stringify(dist), lastUpdated: BigInt(Date.now()) },
        });
        const ultimo = await tx.agendaHistory.findFirst({ where: { agendaId: agenda.id }, orderBy: { sortOrder: 'desc' } });
        await tx.agendaHistory.create({
          data: {
            agendaId: agenda.id, dateLabel: fecha, action: nuevo ? `${prof.name} agregado(a) desde la planilla` : `Programación de ${prof.name} recargada desde la planilla`, userName: 'DDI',
            sortOrder: (ultimo?.sortOrder ?? -1) + 1,
            comment: nuevo ? `Se agregó con los ${x.bloques.length} bloques de la planilla.` : `Se reemplazaron sus ${borrados.count} bloques por los ${x.bloques.length} de la planilla actualizada.`,
          },
        });
        await tx.agendaAudit.create({
          data: { agendaId: agenda.id, userName: 'DDI (importación)', action: nuevo ? 'add_professional' : 'reload_professional', entityType: 'professional', entityId: prof.externalId, payloadJson: JSON.stringify({ archivo: x.archivo || SOLO, bloquesAntes: borrados.count, bloquesNuevos: x.bloques.length }) },
        });
        console.log(nuevo ? `  ✔ ${p.externalId} › ${prof.name}: agregado(a) con ${x.bloques.length} bloques` : `  ✔ ${p.externalId} › ${prof.name}: ${borrados.count} bloques reemplazados por ${x.bloques.length}`);
      }
      continue;
    }
    if (p.reemplazaId) await tx.agenda.delete({ where: { id: p.reemplazaId } });
    if (p.servicio.crear) {
      p.servicio = await tx.service.create({ data: { name: p.servicio.name, specialtyCatalog: p.servicio.specialtyCatalog } });
      console.log(`  ✔ servicio "${p.servicio.name}" creado`);
    }
    const todos = p.profesionales.flatMap((x) => x.bloques);
    const { horas, dist } = horasYDistribucion(todos);
    const agenda = await tx.agenda.create({
      data: {
        externalId: p.externalId,
        serviceId: p.servicio.id,
        serviceSpecialty: p.servicio.specialtyCatalog,
        serviceName: p.servicio.name,
        programa: p.programa,
        chiefName: p.agenda2026?.chiefName || (p.programa === 'MEDICA' ? p.servicio.chiefName : null) || 'Sin jefe',
        chiefUserId: p.agenda2026?.chiefUserId ?? null,
        monthLabel: VIGENCIA.label,
        planningPeriod: PERIODO,
        validFrom: new Date(VIGENCIA.desde),
        validTo: new Date(VIGENCIA.hasta),
        status: 'borrador',
        version: 1,
        lastUpdated: BigInt(Date.now()),
        hoursJson: JSON.stringify(horas),
        distributionJson: JSON.stringify(dist),
      },
    });
    const idsUsados = new Set();
    for (const [i, x] of p.profesionales.entries()) {
      const rutDigits = x.pr.rut ? x.pr.rut.replace(/[^0-9kK]/g, '') : null;
      // Un RUT repetido en la planilla (error de digitación) no debe impedir la carga: el segundo
      // profesional usa el nombre de la hoja como identificador.
      let extId = `${p.externalId}-${rutDigits || x.pr.sheet.replace(/\W+/g, '')}`;
      if (idsUsados.has(extId)) extId = `${p.externalId}-${rutDigits || ''}-${x.pr.sheet.replace(/\W+/g, '')}-${i}`;
      idsUsados.add(extId);
      const prof = await tx.agendaProfessional.create({
        data: {
          agendaId: agenda.id,
          externalId: extId,
          name: x.pr.nombre,
          type: x.profesion,
          professionCatalog: x.profesion,
          rut: rutDigits ? rutDigits.slice(0, -1) : null,
          specialtyCatalog: x.especialidad,
          sortOrder: i,
          hasTurno: !!x.hasTurno,
        },
      });
      if (x.bloques.length) await tx.agendaBlock.createMany({ data: x.bloques.map((b) => ({ ...b, agendaId: agenda.id, professionalId: prof.id })) });
    }
    await tx.agendaHistory.create({
      data: {
        agendaId: agenda.id, dateLabel: fecha, action: `Creada para el periodo ${PERIODO} por importación de planilla`, userName: 'DDI', sortOrder: 0,
        comment: `Carga inicial de la programación ${PERIODO} desde la carpeta "Agendas de Especialidades ${PERIODO}".`,
      },
    });
    console.log(`  ✔ ${p.externalId} creada`);
  }
}, { maxWait: 30000, timeout: 900000 }), 'transacción'); // 15 min: cargas grandes por la red del hospital
console.log(`\nAPLICADO: agendas ${PERIODO} guardadas.`);
await prisma.$disconnect();
