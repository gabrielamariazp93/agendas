// Agrega a una o más agendas existentes los profesionales de una planilla Excel (formato estándar
// RUT/NOMBRE/ESPECIALIDAD + grilla DIA/DESDE/HASTA/ACTIVIDAD/BOX/CUPOS), sin tocar a los que ya
// están. Un profesional cuyo RUT ya existe en la agenda se omite.
//
// Uso:
//   node scripts/agregar_profesionales_planilla.mjs --archivo <xlsx> --agendas id1,id2 \
//     --profesion "Tecnólogo(a) Médico(a)" --especialidad "OFTALMOLOGÍA" [--aplicar]
// Sin --aplicar solo simula e informa.
import fs from 'fs';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { parseAgendaWorkbook } from '../server/lib/agendaImport.js';
import { normalizeText } from '../server/lib/hr.js';

const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
const ARCHIVO = arg('--archivo');
const AGENDAS = (arg('--agendas') || '').split(',').map((s) => s.trim()).filter(Boolean);
const PROFESION = arg('--profesion');
const ESPECIALIDAD = arg('--especialidad') || 'No Aplica';
const APLICAR = args.includes('--aplicar');
if (!ARCHIVO || !AGENDAS.length || !PROFESION) {
  console.error('Faltan --archivo, --agendas o --profesion.');
  process.exit(1);
}

// Nombres habituales de las planillas que no son el texto exacto del catálogo.
const EQUIVALENCIAS = {
  'CONSULTA NUEVA PRESENCIAL': 'Consulta Nueva Presencial (ESPECIALIDADES)',
  'CONSULTA CONTROL PRESENCIAL': 'Consulta Control  Presencial (ESPECIALIDADES)',
  'CONSULTA ABREVIADA': 'Consulta Abreviada no Médica',
  'ACTIVIDADES ADMINISTRATIVAS': 'OANC Actividades administrativas',
  'OTROS ACTIVIDADES CLINICAS': 'Otras Actividades Clínicas',
  'OTROS ACTIVIDADES NO CLINICAS': 'Otras Actividades No Clínicas',
};
const PROCESOS_HORAS = ['Ambulatorio', 'Hospitalizado', 'Quirúrgico', 'Urgencia'];
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const ETIQUETAS = []; for (let t = 8 * 60; t < 20 * 60; t += 30) ETIQUETAS.push(t);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const prisma = new PrismaClient();
const catalogo = await prisma.catalogActivity.findMany({
  where: { profession: PROFESION, specialty: { in: [ESPECIALIDAD, 'No Aplica'] } },
});
const buscar = (texto) => {
  const filas = catalogo.filter((c) => normalizeText(c.activity) === normalizeText(texto));
  filas.sort((a, b) => (a.specialty === ESPECIALIDAD ? 0 : 1) - (b.specialty === ESPECIALIDAD ? 0 : 1));
  return filas[0] || null;
};

const { profesionales } = parseAgendaWorkbook(fs.readFileSync(ARCHIVO));
const errores = [];
const equivalencias = new Map();
const omitidosFila = [];
const planilla = profesionales.map((pr) => {
  const rut = pr.rut ? pr.rut.replace(/[^0-9kK]/g, '').slice(0, -1) : null;
  const bloques = [];
  for (const b of pr.bloques) {
    if (!normalizeText(b.actividad).replace(/[^A-Z0-9]/g, '')) { omitidosFila.push(`${pr.nombre} ${b.dia} ${hhmm(b.inicioMin)}: actividad vacía ("${b.actividad}")`); continue; }
    let cat = buscar(b.actividad);
    if (!cat && EQUIVALENCIAS[normalizeText(b.actividad)]) {
      cat = buscar(EQUIVALENCIAS[normalizeText(b.actividad)]);
      if (cat) equivalencias.set(`${b.actividad} → ${cat.process}: ${cat.activity}`, (equivalencias.get(`${b.actividad} → ${cat.process}: ${cat.activity}`) || 0) + 1);
    }
    if (!cat) { errores.push(`${pr.nombre}: "${b.actividad}" sin equivalencia en el catálogo de ${PROFESION} / ${ESPECIALIDAD}`); continue; }
    bloques.push({
      day: b.dia, startMinutes: b.inicioMin, durationMinutes: b.duracionMin, process: cat.process, activity: cat.activity,
      catalogActivityId: cat.id, isClinical: cat.isClinical, hasPerformance: cat.hasPerformance && b.cupos != null,
      performance: cat.hasPerformance && b.cupos ? Math.round((b.cupos / (b.duracionMin / 60)) * 100) / 100 : 0,
      box: b.box, isShift: false,
    });
  }
  return { nombre: pr.nombre, rut, bloques, horas: bloques.reduce((s, b) => s + b.durationMinutes / 60, 0) };
});

console.log(`\n${ARCHIVO.split(/[\\/]/).pop()} — ${PROFESION} / ${ESPECIALIDAD} — ${APLICAR ? 'APLICANDO' : 'SIMULACIÓN'}`);
planilla.forEach((p) => console.log(`  ${p.nombre} (RUT ${p.rut || '—'}): ${p.bloques.length} bloques, ${p.horas.toFixed(1)} h`));
if (equivalencias.size) { console.log('\nEquivalencias aplicadas:'); equivalencias.forEach((n, k) => console.log(`  ${k} [${n}]`)); }
if (omitidosFila.length) { console.log('\nFilas omitidas:'); omitidosFila.forEach((o) => console.log(`  ${o}`)); }
if (errores.length) { console.log('\nERRORES (no se guarda nada):'); [...new Set(errores)].forEach((e) => console.log(`  ✖ ${e}`)); await prisma.$disconnect(); process.exit(1); }

for (const externalId of AGENDAS) {
  const agenda = await prisma.agenda.findUnique({ where: { externalId }, include: { professionals: true } });
  if (!agenda) { console.log(`\n✖ No existe la agenda ${externalId}`); continue; }
  const ruts = new Set(agenda.professionals.map((p) => p.rut).filter(Boolean));
  const nuevos = planilla.filter((p) => !p.rut || !ruts.has(p.rut));
  const repetidos = planilla.filter((p) => p.rut && ruts.has(p.rut));
  console.log(`\n▶ ${externalId} (${agenda.serviceName}, ${agenda.planningPeriod}, ${agenda.status}): ${agenda.professionals.length} profesionales hoy; se agregan ${nuevos.length}${repetidos.length ? `, se omiten ${repetidos.length} ya presentes (${repetidos.map((p) => p.nombre).join(', ')})` : ''}`);
  if (!APLICAR || !nuevos.length) continue;
  const orden = Math.max(-1, ...agenda.professionals.map((p) => p.sortOrder)) + 1;
  await prisma.$transaction(async (tx) => {
    for (const [i, p] of nuevos.entries()) {
      const prof = await tx.agendaProfessional.create({
        data: {
          agendaId: agenda.id, externalId: `${externalId}-${p.rut || randomUUID().slice(0, 8)}`, name: p.nombre,
          type: PROFESION, professionCatalog: PROFESION, rut: p.rut, specialtyCatalog: ESPECIALIDAD, sortOrder: orden + i,
        },
      });
      if (p.bloques.length) {
        await tx.agendaBlock.createMany({ data: p.bloques.map((b) => ({ ...b, id: randomUUID(), externalId: randomUUID(), agendaId: agenda.id, professionalId: prof.id })) });
      }
    }
    // Horas por proceso y distribución horaria, con el mismo criterio que el servidor.
    const todos = await tx.agendaBlock.findMany({ where: { agendaId: agenda.id } });
    const horas = Object.fromEntries(PROCESOS_HORAS.map((x) => [x, 0]));
    const dist = Object.fromEntries(DIAS.map((d) => [d, Object.fromEntries(ETIQUETAS.map((t) => [`${hhmm(t)}–${hhmm(t + 30)}`, 0]))]));
    for (const b of todos) {
      if (b.isShift) continue;
      if (b.process in horas) horas[b.process] += b.durationMinutes / 60;
      if (!dist[b.day]) continue;
      ETIQUETAS.forEach((t) => { const ov = Math.min(b.startMinutes + b.durationMinutes, t + 30) - Math.max(b.startMinutes, t); if (ov > 0) dist[b.day][`${hhmm(t)}–${hhmm(t + 30)}`] += ov / 60; });
    }
    const ultimo = await tx.agendaHistory.findFirst({ where: { agendaId: agenda.id }, orderBy: { sortOrder: 'desc' } });
    await tx.agenda.update({ where: { id: agenda.id }, data: { hoursJson: JSON.stringify(horas), distributionJson: JSON.stringify(dist), lastUpdated: BigInt(Date.now()) } });
    await tx.agendaHistory.create({
      data: {
        agendaId: agenda.id, externalId: randomUUID(), userName: 'DDI',
        dateLabel: new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        action: `Agregados ${nuevos.length} profesionales desde planilla`, sortOrder: (ultimo?.sortOrder ?? -1) + 1,
        comment: `${PROFESION} (${nuevos.map((p) => p.nombre).join(', ')}) desde «${ARCHIVO.split(/[\\/]/).pop()}», ${nuevos.reduce((s, p) => s + p.bloques.length, 0)} bloques.`,
      },
    });
    await tx.agendaAudit.create({
      data: { agendaId: agenda.id, userName: 'DDI (importación)', action: 'add_professionals', entityType: 'agenda', entityId: externalId, payloadJson: JSON.stringify({ archivo: ARCHIVO.split(/[\\/]/).pop(), profesionales: nuevos.map((p) => p.nombre) }) },
    });
  }, { maxWait: 30000, timeout: 180000 });
  console.log(`  ✔ agregados en ${externalId}`);
}
await prisma.$disconnect();
