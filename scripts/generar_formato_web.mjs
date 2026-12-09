// Genera el "Formato de agenda" web: un único archivo HTML que funciona sin conexión (catálogo
// ministerial y librería de Excel incrustados). Los equipos programan cada profesional con listas
// desplegables del catálogo y exportan un .xlsx compatible con «Cargar agenda desde Excel».
//
// Uso: node scripts/generar_formato_web.mjs [--salida <carpeta>] [--periodo 2027] [--probar]
//   --probar: además llena un ejemplo con la lógica de la página y lo pasa por el lector y el
//             validador del sistema (server/lib/agendaImport.js).
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { PrismaClient } from '@prisma/client';

const args = process.argv.slice(2);
const SALIDA = args.includes('--salida') ? args[args.indexOf('--salida') + 1] : 'formatos_agenda_2027';
const PERIODO = args.includes('--periodo') ? Number(args[args.indexOf('--periodo') + 1]) : 2027;
const PROBAR = args.includes('--probar');
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const prisma = new PrismaClient();
const filas = await prisma.catalogActivity.findMany({
  select: { profession: true, specialty: true, process: true, activity: true, isClinical: true, hasPerformance: true },
});

// profesión -> proceso -> [actividad, clínica, requiere rendimiento, especialidades (0 = todas)]
const tmp = new Map();
for (const c of filas) {
  const k = `${c.profession}\u0000${c.process}\u0000${c.activity}`;
  if (!tmp.has(k)) tmp.set(k, { ...c, esp: new Set() });
  tmp.get(k).esp.add(c.specialty);
}
const catalogo = {};
for (const c of [...tmp.values()].sort((a, b) => a.activity.localeCompare(b.activity, 'es'))) {
  ((catalogo[c.profession] ||= {})[c.process] ||= []).push([
    c.activity, c.isClinical ? 1 : 0, c.hasPerformance ? 1 : 0, c.esp.has('No Aplica') ? 0 : [...c.esp].sort(),
  ]);
}

const xlsxJs = fs.readFileSync(path.join(raiz, 'node_modules/xlsx/dist/xlsx.mini.min.js'), 'utf8');
const fecha = new Date().toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric' });
const seguro = (t) => t.replace(/<\/script/gi, '<\\/script');
const html = fs.readFileSync(path.join(raiz, 'scripts/formato_web/plantilla.html'), 'utf8')
  .replaceAll('__PERIODO__', String(PERIODO))
  .replace('__FECHA_CATALOGO__', fecha)
  .replace('__CATALOGO__', () => seguro(JSON.stringify(catalogo)))
  .replace('__XLSX__', () => seguro(xlsxJs));

fs.mkdirSync(SALIDA, { recursive: true });
const archivo = path.join(SALIDA, `Formato de agenda ${PERIODO}.html`);
fs.writeFileSync(archivo, html);
console.log(`${archivo}: ${(html.length / 1024).toFixed(0)} KB, ${Object.keys(catalogo).length} profesiones, ${tmp.size} actividades`);

if (PROBAR) {
  // Ejecuta los scripts de la página sin navegador y exporta una agenda de prueba.
  const { parseAgendaWorkbook, validateAgendaImport } = await import('../server/lib/agendaImport.js');
  const ctx = vm.createContext({ console, Blob: class {}, URL: {}, setTimeout, document: { addEventListener() {} } });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  for (const s of scripts) vm.runInContext(s, ctx);
  const prueba = vm.runInContext(`(() => {
    const st = estadoVacio();
    st.agenda.servicio = 'Prueba'; st.agenda.jefe = 'Jefatura';
    st.profesionales = [
      { id: 'a', nombre: 'Ana Pérez', rut: '11111111-1', profesion: 'Fonoaudiólogo(a)', especialidad: '', equipo: '', horas: 44, ley: '', bloques: [
        { id: '1', dia: 'Lunes', desde: '08:00', hasta: '10:00', proceso: 'Ambulatorio', actividad: 'Sesiones de Rehabilitación PRESENCIAL', box: '3', cupos: '4', obs: '' },
        { id: '2', dia: 'Martes', desde: '10:00', hasta: '11:00', proceso: 'Hospitalizado', actividad: 'Evaluación inicial PRESENCIAL', box: '', cupos: '2', obs: 'Sala' } ] },
      { id: 'b', nombre: 'Juan Soto', rut: '22222222-2', profesion: 'Médico(a) Cirujano(a)', especialidad: 'CARDIOLOGÍA ADULTO', equipo: '', horas: 22, ley: 'Ley 19.664 (jornada)', bloques: [
        { id: '3', dia: 'Miércoles', desde: '08:00', hasta: '12:00', proceso: 'Ambulatorio', actividad: 'Consulta Nueva de especialidad Presencial', box: '', cupos: '12', obs: '' } ] },
    ];
    return { st, grupos: gruposExportacion(st), revision: st.profesionales.map((p) => revisarProfesional(p)) };
  })()`, ctx);
  console.log('revisión:', prueba.revision.map((r) => ({ errores: r.errores, avisos: r.avisos })));
  for (const g of prueba.grupos) {
    const buf = Buffer.from(vm.runInContext('(st, g) => libroGrupo(st, g)', ctx)(prueba.st, g));
    const leido = parseAgendaWorkbook(buf);
    const v = await validateAgendaImport(prisma, leido.profesionales, { profession: g.profesion, specialty: g.especialidad });
    console.log(`grupo ${g.profesion} / ${g.especialidad}: hojas ${leido.profesionales.map((p) => `${p.sheet} [${p.rut}] ${p.bloques.length} bloques`).join(', ')} · errores ${v.errores.length}`,
      leido.profesionales.flatMap((p) => p.bloques.map((b) => `${b.dia} ${b.inicioMin}-${b.inicioMin + b.duracionMin} ${b.proceso}/${b.actividad} cupos ${b.cupos} → ${v.catalogMap.get(b.proceso ? `${b.proceso}|${b.actividad}` : b.actividad)?.process}`)));
  }
}
await prisma.$disconnect();
