// Trabajo sin conexión sobre una agenda: se descarga una copia en HTML (réplica del editor de
// programación, con la agenda y el catálogo de sus profesiones incrustados) y el archivo .json que
// esa página exporta se vuelve a cargar en la plataforma reemplazando profesionales y bloques.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { serializeAgenda, normalizarLeyBloque } from './agendas.js';
import { normalizarRotacion } from './rotacion.js';

const PLANTILLA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../templates/agenda_offline.html');
const DIAS_VALIDOS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];


export async function construirHtmlOffline(prisma, record) {
  const agenda = serializeAgenda(record);
  const especialidadServicio = record.serviceSpecialty
    || (record.serviceId ? (await prisma.service.findUnique({ where: { id: record.serviceId }, select: { specialtyCatalog: true } }))?.specialtyCatalog : null)
    || 'No Aplica';

  // Catálogo: todas las profesiones (para poder agregar profesionales de otro tipo), limitado a
  // actividades transversales + especialidad del servicio + especialidades de sus profesionales.
  // Los médicos pueden tener otra especialidad: se incluyen las especialidades médicas completas.
  const filas = await prisma.catalogActivity.findMany({
    select: { profession: true, specialty: true, process: true, activity: true, isClinical: true, hasPerformance: true },
  });
  const espAgenda = new Set(['No Aplica', especialidadServicio, ...agenda.profesionales.flatMap((p) => [p.especialidad, ...(p.otrasEspecialidades || [])]).filter(Boolean)]);
  const agrupado = new Map();
  for (const c of filas) {
    if (!espAgenda.has(c.specialty)) continue;
    const k = `${c.profession}\u0000${c.process}\u0000${c.activity}`;
    if (!agrupado.has(k)) agrupado.set(k, { ...c, esp: new Set() });
    agrupado.get(k).esp.add(c.specialty);
  }
  const catalogo = {};
  for (const c of [...agrupado.values()].sort((a, b) => a.activity.localeCompare(b.activity, 'es'))) {
    (catalogo[c.profession] ||= []).push([c.process, c.activity, c.isClinical ? 1 : 0, c.hasPerformance ? 1 : 0, c.esp.has('No Aplica') ? 0 : [...c.esp]]);
  }
  const especialidades = [...new Set(filas.map((c) => c.specialty))].filter((e) => e && e !== 'No Aplica').sort((a, b) => a.localeCompare(b, 'es'));

  const ahora = new Date();
  const datos = {
    agenda: {
      servicio: agenda.servicio, mes: agenda.mes, version: agenda.version, periodo: agenda.periodo,
      profesionales: agenda.profesionales, bloquesProf: agenda.bloquesProf,
    },
    catalogo,
    especialidadServicio,
    especialidades,
    base: {
      externalId: record.externalId,
      version: record.version,
      lastUpdated: String(record.lastUpdated),
      actualizada: record.updatedAt?.toISOString?.() ?? null,
      generado: ahora.getTime(),
      generadoTexto: ahora.toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    },
  };
  const html = fs.readFileSync(PLANTILLA, 'utf8')
    .replace('__TITULO__', () => agenda.servicio.replace(/[<>&]/g, ''))
    // Bloque <script type="application/json">: basta con que no aparezca ningún "<" literal.
    .replace('__DATOS__', () => JSON.stringify(datos).replace(/</g, '\\u003c'));
  // Mismo nombre que sugiere la página al guardar, para que el equipo sobrescriba este archivo.
  return { html, nombre: `Agenda ${agenda.periodo} - ${agenda.servicio}.html`.replace(/[\\/:*?"<>|]/g, '-') };
}

// Reemplaza solo profesionales y bloques (el historial y los datos de la agenda no se tocan).
export async function reemplazarProfesionalesYBloques(tx, agendaId, { profesionales, bloquesProf }) {
  await tx.agendaBlock.deleteMany({ where: { agendaId } });
  await tx.agendaProfessional.deleteMany({ where: { agendaId } });
  const ids = new Map();
  if (profesionales.length) {
    await tx.agendaProfessional.createMany({
      data: profesionales.map((p, i) => {
        const id = randomUUID();
        ids.set(p.id, id);
        return {
          id, agendaId, externalId: p.id, name: p.nombre, type: p.tipo, professionCatalog: p.tipo,
          trainingLevel: p.nivelFormacion ?? null, hasTurno: !!p.tieneTurno, isShiftOnly: !!p.esSoloTurno,
          rut: p.rut ?? null, specialtyCatalog: p.especialidad || null, hrContrato: p.contrato || null, sortOrder: i,
          otherSpecialties: Array.isArray(p.otrasEspecialidades) ? p.otrasEspecialidades.filter(Boolean) : [],
          rotacionSemanas: p.rotacion?.semanas ?? null, rotacionInicio: p.rotacion?.inicio ?? null,
          comisionServicio: !!p.comision, comisionOrigen: p.comision?.origen || null, comisionHoras: p.comision?.horas || null,
        };
      }),
    });
  }
  if (bloquesProf.length) {
    await tx.agendaBlock.createMany({
      data: bloquesProf.map((b) => ({
        id: randomUUID(), agendaId, professionalId: ids.get(b.profesionalId), externalId: b.id,
        day: b.dia, startMinutes: b.inicioMin, durationMinutes: b.duracionMin, process: b.proceso, activity: b.actividad,
        isClinical: b.clinica, hasPerformance: b.tieneRendimiento, performance: b.rendimiento, box: b.box,
        observations: b.observaciones, sourceActivity: b.actividadOrigen || null, isShift: b.esTurno, ley: b.ley, specialty: b.especialidad || null,
      })),
    });
  }
}

// El archivo que devuelve el equipo es la misma página HTML con los cambios guardados dentro:
// se extrae el bloque de datos y se arma el trabajo a cargar.
export function trabajoDesdeHtml(html) {
  const m = /<script id="datos-agenda" type="application\/json">([\s\S]*?)<\/script>/.exec(String(html || ''));
  if (!m) throw new Error('El archivo no es una agenda descargada de la plataforma para trabajar sin conexión.');
  const d = JSON.parse(m[1]);
  return {
    tipo: 'agenda-sin-conexion', formato: 2,
    externalId: d.base?.externalId, servicio: d.agenda?.servicio, base: d.base,
    exportado: d.trabajo?.guardadoTexto || null, cambios: d.trabajo?.cambios || 0,
    profesionales: d.agenda?.profesionales, bloquesProf: d.agenda?.bloquesProf,
  };
}

// Valida y normaliza el archivo exportado por la página. Devuelve { profesionales, bloquesProf } en
// el formato de serializeAgenda, listo para writeAgendaGraph, o lanza un Error con el motivo.
export function normalizarTrabajoOffline(archivo, externalId) {
  if (!archivo || archivo.tipo !== 'agenda-sin-conexion') throw new Error('El archivo no es un trabajo sin conexión de la plataforma.');
  if (String(archivo.externalId) !== String(externalId)) throw new Error(`El archivo es de otra agenda (${archivo.servicio || archivo.externalId}).`);
  if (!Array.isArray(archivo.profesionales) || !Array.isArray(archivo.bloquesProf)) throw new Error('El archivo está incompleto.');
  const ids = new Set();
  const profesionales = archivo.profesionales.map((p) => {
    const id = String(p.id ?? '').trim();
    const nombre = String(p.nombre ?? '').trim();
    if (!id || !nombre) throw new Error('Hay un profesional sin nombre.');
    if (ids.has(id)) throw new Error(`Profesional repetido: ${nombre}.`);
    ids.add(id);
    return {
      id, nombre: nombre.slice(0, 200), tipo: p.tipo ? String(p.tipo) : null,
      nivelFormacion: p.nivelFormacion ?? null, esSoloTurno: !!p.esSoloTurno, tieneTurno: !!p.tieneTurno,
      rut: p.rut ? String(p.rut).replace(/[^0-9]/g, '') || null : null, especialidad: p.especialidad || null,
      contrato: p.contrato ? String(p.contrato).slice(0, 120) : null,
      otrasEspecialidades: Array.isArray(p.otrasEspecialidades) ? p.otrasEspecialidades.map((e) => String(e || '').trim()).filter(Boolean).slice(0, 10) : [],
      rotacion: normalizarRotacion(p.rotacion?.semanas, p.rotacion?.inicio),
      comision: p.comision && typeof p.comision === 'object'
        ? { origen: p.comision.origen ? String(p.comision.origen).slice(0, 200) : null, horas: Number(p.comision.horas) > 0 ? Math.min(Number(p.comision.horas), 200) : null }
        : null,
    };
  });
  const bloquesProf = archivo.bloquesProf.map((b, i) => {
    if (!ids.has(String(b.profesionalId))) throw new Error(`El bloque ${i + 1} no pertenece a ningún profesional.`);
    if (!DIAS_VALIDOS.includes(b.dia)) throw new Error(`Día inválido en el bloque ${i + 1}: ${b.dia}.`);
    const inicio = Number(b.inicioMin); const dur = Number(b.duracionMin);
    if (!Number.isFinite(inicio) || inicio < 0 || inicio >= 1440 || !Number.isFinite(dur) || dur <= 0 || dur > 1440) {
      throw new Error(`Horario inválido en el bloque ${i + 1} (${b.dia}).`);
    }
    return {
      id: String(b.id || `b-${i}`), profesionalId: String(b.profesionalId), dia: b.dia, inicioMin: Math.round(inicio), duracionMin: Math.round(dur),
      proceso: b.proceso || null, actividad: b.actividad || null, clinica: b.clinica !== false, tieneRendimiento: !!b.tieneRendimiento,
      rendimiento: b.tieneRendimiento ? Math.max(0, Number(b.rendimiento) || 0) : 0,
      box: b.box ? String(b.box).slice(0, 60) : null, observaciones: b.observaciones ? String(b.observaciones).slice(0, 500) : null,
      actividadOrigen: b.actividadOrigen ? String(b.actividadOrigen).slice(0, 300) : null,
      esTurno: !!b.esTurno, ley: normalizarLeyBloque(b.ley),
      especialidad: b.especialidad ? String(b.especialidad).slice(0, 200) : null,
    };
  });
  return { profesionales, bloquesProf };
}
