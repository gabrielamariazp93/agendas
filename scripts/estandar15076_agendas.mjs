// Escribe en las agendas 2027 el estándar de turno Ley 15.076 de cada residente (no liberado de
// guardia): un día de turno genérico (domingo desde las 08:00) con las actividades del estándar de
// su unidad una tras otra, por las horas de su contrato. La planilla Minsal proyecta el año con
// esas horas (turno: horas/7 × rendimiento × días disponibles); los bloques de urgencia llevan el
// rendimiento que hace calzar la proyección con la producción histórica.
// Uso: node scripts/estandar15076_agendas.mjs [--aplicar]   (sin --aplicar solo muestra)
import { PrismaClient } from '@prisma/client';
import { estandarDeUnidad, produccionUrgenciaAnual } from '../server/lib/estandarTurno.js';
import { esTurno15076, marcarLiberados } from '../server/lib/rotacion.js';
import { PLANTAS_PROFESIONALES } from '../server/lib/resumenMinisterial.js';
import { normalizeText } from '../server/lib/hr.js';

const prisma = new PrismaClient();
const APLICAR = process.argv.includes('--aplicar');
const PERIODO = 2027;
// Día genérico: domingo desde las 00:00; lo que pasa de 24 h (contrato de 28 h) sigue el lunes de
// madrugada, sin toparse con la jornada diurna.
const DIAS = ['Domingo', 'Lunes'];
const INICIO = 0;
const PREFIJO = 'est15076-';

// Unidad de la Dotación -> agenda donde se programa su turno (por nombre de servicio). La primera
// es la preferida para agregar a quien no está; si ya está en otra de la lista, se usa esa.
const AGENDAS_UNIDAD = {
  'U. URGENCIA ADULTOS': ['Urgencias'],
  'U. URGENCIA PEDIATRICA': ['Urgencias Pediátricas'],
  'U.PACIENTES CRITICOS ADULTOS': ['Unidad Paciente Crítico'],
  'U. PABELLON Y RECUP. CENTRAL': ['Pabelón Central'],
  'UPC NEONATAL': ['Neonatología'],
  'SERV. CLIN. OBSTETRICIA': ['Obstetricia', 'Ginecología'],
  'UTI PEDIATRICA': ['Urgencias Pediátricas'],
  'UPC CORONARIA': ['Cardiología'],
  'SERV. CLIN. MEDICINA INT. 1': ['Medicina Interna'],
  'SERV. CLIN. MEDICINA INT.': ['Medicina Interna'],
  'SERV. CLIN. CIRUGIA INFANTIL': ['Cirugía Pediátrica'],
  'U. CARDIOLOGIA': ['Cardiología'],
  'SERV. CLIN. CIRUGIA': ['Cirugía Adulto'],
  'HEMATOLOGIA INTENSIVA': ['Hematología Adulto'],
  'SERV. CLIN. PEDIATRIA': ['Pediatría'],
};
const clave = (u) => normalizeText(u || '').replace(/[^A-Z0-9]/g, '');
const agendasDeUnidad = new Map(Object.entries(AGENDAS_UNIDAD).map(([u, a]) => [clave(u), a]));

const hoy = new Date();
const [contratosTodos, manuales, agendas] = await Promise.all([
  prisma.hrContract.findMany(),
  prisma.hrLiberadoGuardia.findMany({ select: { rut: true } }),
  prisma.agenda.findMany({
    where: { planningPeriod: PERIODO },
    select: { id: true, serviceName: true, serviceSpecialty: true, professionals: { select: { id: true, name: true, rut: true, type: true, specialtyCatalog: true } } },
  }),
]);
const liberados = new Set([...manuales.map((r) => r.rut), ...contratosTodos.filter((c) => c.observacion === 'LG').map((c) => c.rut)]);
const vigente = (c) => (!c.fechaInicioContrato || c.fechaInicioContrato <= hoy) && (!c.fechaTerminoContrato || c.fechaTerminoContrato >= hoy);
const vistos = new Set();
const contratos = marcarLiberados(contratosTodos, liberados).filter((c) => {
  const k = [c.rut, c.dispositivo || 'HOSPITAL', c.correlativo || '', c.ley || '', c.numeroHoras ?? ''].join('|');
  if (vistos.has(k)) return false;
  vistos.add(k);
  return vigente(c) && PLANTAS_PROFESIONALES.includes(normalizeText(c.planta)) && esTurno15076(c) && (c.numeroHoras || 0) > 0
    && estandarDeUnidad(c.unidadDescripcion);
});

// Puede haber varias agendas con el mismo nombre (p. ej. la médica y la de enfermería): se
// consideran todas y se prefiere la que tiene más médicos.
const medicos = (a) => a.professionals.filter((p) => /^MEDICO/.test(normalizeText(p.type))).length;
const agendasPorNombre = new Map();
for (const a of agendas) { if (!agendasPorNombre.has(a.serviceName)) agendasPorNombre.set(a.serviceName, []); agendasPorNombre.get(a.serviceName).push(a); }
// Especialidad de la jornada (para Obstetricia '*'): la del profesional en sus otras agendas.
const espDeRut = (rut) => {
  for (const a of agendas) for (const p of a.professionals) if (p.rut === rut && p.specialtyCatalog) return p.specialtyCatalog;
  for (const a of agendas) if (a.professionals.some((p) => p.rut === rut) && /OBSTETRICIA|GINECOLOG/.test(normalizeText(a.serviceSpecialty))) return a.serviceSpecialty;
  return null;
};

// Rendimiento de urgencia: producción anual / (horas semanales de la categoría × días disponibles / 7).
const prod = produccionUrgenciaAnual();
const horasPorAct = new Map();
for (const c of contratos) {
  const est = estandarDeUnidad(c.unidadDescripcion);
  for (const a of est.actividades) if (a.porProduccion) horasPorAct.set(a.actividad, (horasPorAct.get(a.actividad) || 0) + (c.numeroHoras * a.horas) / est.total);
}
const rendDe = (act) => (prod && horasPorAct.get(act) ? Math.round((prod.porActividad.get(act) / (horasPorAct.get(act) * (prod.diasDisponibles / 7))) * 100) / 100 : 0);

// Corta en la medianoche: cada tramo queda en su día (Domingo, Lunes).
const partirEnDias = (bloques) => bloques.flatMap((b) => {
  const tramos = [];
  let ini = b.inicio, resto = b.min;
  while (resto > 0) {
    const d = Math.floor(ini / 1440), desde = ini % 1440, toma = Math.min(resto, 1440 - desde);
    tramos.push({ ...b, dia: DIAS[d], inicio: desde, min: toma });
    ini += toma; resto -= toma;
  }
  return tramos;
});

const plan = [];
const sinAgenda = [];
for (const c of contratos) {
  const est = estandarDeUnidad(c.unidadDescripcion);
  const nombres = agendasDeUnidad.get(clave(c.unidadDescripcion)) || [];
  const candidatas = nombres.flatMap((n) => (agendasPorNombre.get(n) || []).slice().sort((a, b) => medicos(b) - medicos(a)));
  if (!candidatas.length) { sinAgenda.push(`${c.nombreFuncionario} (${c.unidadDescripcion})`); continue; }
  const yaEsta = candidatas.find((a) => a.professionals.some((p) => p.rut === c.rut));
  const agenda = yaEsta || candidatas[0];
  const prof = agenda.professionals.find((p) => p.rut === c.rut) || null;
  const especialidad = est.especialidad === '*' ? (espDeRut(c.rut) || 'OBSTETRICIA') : est.especialidad;
  // Minutos enteros por actividad que suman exacto las horas del contrato.
  const totalMin = Math.round(c.numeroHoras * 60);
  let usados = 0;
  const bloques = est.actividades.map((a, n) => {
    const min = n === est.actividades.length - 1 ? totalMin - usados : Math.round((totalMin * a.horas) / est.total);
    const b = { proceso: a.proceso, actividad: a.actividad, inicio: INICIO + usados, min, rend: a.porProduccion ? rendDe(a.actividad) : 0,
      clinica: !/NO CLINICAS/.test(normalizeText(a.actividad)) };
    usados += min;
    return b;
  });
  plan.push({ c, agenda, prof, especialidad, bloques });
}

const resumen = {};
for (const x of plan) {
  const k = `${x.agenda.serviceName}`;
  resumen[k] ||= { residentes: 0, nuevos: 0, horas: 0 };
  resumen[k].residentes += 1;
  if (!x.prof) resumen[k].nuevos += 1;
  resumen[k].horas += x.c.numeroHoras;
}
console.table(resumen);
const ej = plan.find((x) => x.bloques.length > 2) || plan[0];
console.log('Ejemplo:', ej && { agenda: ej.agenda.serviceName, especialidad: ej.especialidad, bloques: partirEnDias(ej.bloques).map((b) => `${b.dia} ${b.inicio / 60}h +${b.min}min ${b.actividad} rend ${b.rend}`) });
console.log('Rendimiento urgencia:', Object.fromEntries([...horasPorAct.keys()].map((a) => [a, rendDe(a)])));
if (sinAgenda.length) console.log('Sin agenda para su unidad:', sinAgenda);

if (APLICAR) {
  const tocadas = new Set();
  for (const x of plan) {
    let profId = x.prof?.id;
    if (!profId) {
      const nuevo = await prisma.agendaProfessional.create({
        data: { agendaId: x.agenda.id, name: x.c.nombreFuncionario, type: 'Médico(a) Cirujano(a)', rut: x.c.rut, specialtyCatalog: x.especialidad,
          externalId: `${PREFIJO}${x.c.rut}`, sortOrder: 900 },
      });
      profId = nuevo.id;
    }
    await prisma.agendaBlock.deleteMany({ where: { agendaId: x.agenda.id, professionalId: profId, externalId: { startsWith: PREFIJO } } });
    await prisma.agendaBlock.createMany({
      data: partirEnDias(x.bloques).map((b, n) => ({
        externalId: `${PREFIJO}${profId}-${n}`, agendaId: x.agenda.id, professionalId: profId, day: b.dia, startMinutes: b.inicio, durationMinutes: b.min,
        process: b.proceso, activity: b.actividad, isClinical: b.clinica, hasPerformance: b.rend > 0, performance: b.rend,
        ley: 'LEY 15.076', specialty: x.especialidad, sourceActivity: 'Estándar turno Ley 15.076',
        observations: 'Día de turno genérico: estándar de la unidad por las horas del contrato. La planilla proyecta el año con estas horas.',
      })),
    });
    tocadas.add(x.agenda.id);
  }
  await prisma.agenda.updateMany({ where: { id: { in: [...tocadas] } }, data: { lastUpdated: new Date() } }).catch(() => {});
  console.log(`Aplicado: ${plan.length} residentes en ${tocadas.size} agendas.`);
}
await prisma.$disconnect();
