// Genera el "Formato de agenda" en Excel para que los equipos elaboren su programación mientras
// se publica la plataforma. Una planilla por profesión, con listas desplegables del catálogo
// oficial (proceso -> actividad), compatible con "Cargar agenda desde Excel" del sistema
// (server/lib/agendaImport.js: bloque RUT/NOMBRE/ESPECIALIDAD + grilla DIA/DESDE/HASTA/.../ACTIVIDAD).
//
// Uso: node scripts/generar_formato_agenda.mjs --salida <carpeta> [--periodo 2027]
import fs from 'fs';
import path from 'path';
import XLSX from 'xlsx';
import { PrismaClient } from '@prisma/client';
import { parseAgendaWorkbook } from '../server/lib/agendaImport.js';

const args = process.argv.slice(2);
const SALIDA = args.includes('--salida') ? args[args.indexOf('--salida') + 1] : 'formatos_agenda';
const PERIODO = args.includes('--periodo') ? Number(args[args.indexOf('--periodo') + 1]) : 2027;
const N_PROFESIONALES = 15;
const FILA_ENCABEZADO = 8; // fila (1-based) con DIA / DESDE / HASTA ...
const FILAS_BLOQUES = 80;
const PRIMERA = FILA_ENCABEZADO + 1;
const ULTIMA = FILA_ENCABEZADO + FILAS_BLOQUES;
const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const LEYES = ['Ley 19.664 (jornada)', 'Ley 15.076 (turno)', 'Ley 18.834', 'Honorarios'];
const COLUMNAS = ['DIA', 'DESDE', 'HASTA', '∆ HORAS', 'PROCESO', 'ACTIVIDAD', 'BOX', 'CUPOS', 'OBSERVACIÓN'];

const prisma = new PrismaClient();
const catalogo = await prisma.catalogActivity.findMany({
  select: { profession: true, specialty: true, process: true, activity: true, isClinical: true, hasPerformance: true },
});
await prisma.$disconnect();

const profesiones = [...new Set(catalogo.map((c) => c.profession))].sort((a, b) => a.localeCompare(b, 'es'));
const esMedico = (p) => /M[ée]dico\(a\) Cirujano/i.test(p);
const slug = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\(a\)/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function hojaInstrucciones(profesion) {
  const filas = [
    [`FORMATO DE AGENDA ${PERIODO} — ${profesion.toUpperCase()}`],
    [],
    ['Para qué sirve'],
    ['Elaborar la programación semanal de cada profesional mientras se publica la plataforma de agendas. Esta misma planilla se sube después al sistema sin volver a digitarla.'],
    [],
    ['Cómo completarla'],
    ['1. En la hoja «Datos agenda», indique servicio o unidad, programación (médica o de enfermería), jefatura y vigencia.'],
    ['2. Use una hoja por profesional («Profesional 1», «Profesional 2»…). Puede cambiar el nombre de la hoja por el del profesional. Las hojas que queden vacías se ignoran.'],
    ['3. Arriba de cada hoja: RUT con guion y dígito verificador (ej. 12345678-9), nombre completo, especialidad, horas contratadas y ley del contrato.'],
    ['4. Una fila por bloque de actividad: día, hora de inicio y de término (formato 08:00), proceso y actividad.'],
    ['5. Elija primero el PROCESO: la lista de ACTIVIDAD muestra solo las actividades del catálogo ministerial para ese proceso.'],
    ['6. CUPOS: pacientes que se atienden en el bloque completo (solo en actividades con rendimiento, como consultas, controles o sesiones). El sistema calcula el rendimiento por hora.'],
    ['7. No escriba actividades a mano: si una actividad no aparece en la lista, anótela en OBSERVACIÓN y consulte al referente de programación.'],
    ['8. Incluya todas las horas del contrato (clínicas y no clínicas). La columna ∆ HORAS y el total «Horas programadas» se calculan solos.'],
    [],
    ['Reglas que conviene revisar antes de enviar'],
    ['• Los bloques de un mismo profesional no deben superponerse.'],
    ['• Las horas programadas deben coincidir con las horas contratadas.'],
    ['• No cambie los títulos de las columnas ni inserte columnas o filas arriba de la grilla: el sistema los usa para leer la planilla.'],
    ['• La hoja «Ejemplo» es solo de referencia y el sistema no la carga.'],
    [],
    ['Al terminar'],
    ['Envíe la planilla al referente de programación. Cuando la plataforma esté publicada, se carga en «Cargar agenda desde Excel», eligiendo la profesión y la especialidad indicadas en «Datos agenda».'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(filas);
  ws['!cols'] = [{ wch: 140 }];
  return ws;
}

function hojaDatos(profesion, especialidades) {
  const filas = [
    ['DATOS DE LA AGENDA', ''],
    [],
    ['Servicio / unidad', ''],
    ['Programación', 'Médica'],
    ['Jefatura responsable', ''],
    ['Correo de contacto', ''],
    ['Profesión', profesion],
    ['Especialidad del catálogo', esMedico(profesion) ? '' : 'No Aplica'],
    ['Vigencia desde', `01-01-${PERIODO}`],
    ['Vigencia hasta', `31-12-${PERIODO}`],
    ['Periodo de programación', PERIODO],
  ];
  const ws = XLSX.utils.aoa_to_sheet(filas);
  ws['!cols'] = [{ wch: 28 }, { wch: 60 }];
  return {
    ws,
    validaciones: [
      { sqref: 'B4', tipo: 'list', formula: `"Médica,Enfermería"` },
      ...(especialidades.length ? [{ sqref: 'B8', tipo: 'list', formula: 'Especialidades' }] : []),
    ],
  };
}

function hojaProfesional(ejemplo = null) {
  const filas = [
    ['RUT', null, null, null, ejemplo?.rut ?? null],
    ['NOMBRE', null, null, null, ejemplo?.nombre ?? null],
    ['ESPECIALIDAD', null, null, null, ejemplo?.especialidad ?? null],
    ['EQUIPO CLINICO', null, null, null, ejemplo?.equipo ?? null],
    ['HORAS CONTRATADAS SEMANALES', null, null, null, ejemplo?.horas ?? null, null, 'HORAS PROGRAMADAS'],
    ['LEY / CONTRATO', null, null, null, ejemplo?.ley ?? null],
    [],
    COLUMNAS,
  ];
  const ws = XLSX.utils.aoa_to_sheet(filas);
  // Total programado (horas decimales) a partir de la columna ∆.
  ws.H5 = { t: 'n', f: `ROUND(SUM(D${PRIMERA}:D${ULTIMA})*24,2)`, v: 0 };
  for (let r = PRIMERA; r <= ULTIMA; r++) {
    const b = ejemplo?.bloques?.[r - PRIMERA];
    if (b) {
      ws[`A${r}`] = { t: 's', v: b[0] };
      ws[`B${r}`] = { t: 'n', v: b[1] / 1440, z: 'hh:mm' };
      ws[`C${r}`] = { t: 'n', v: b[2] / 1440, z: 'hh:mm' };
      ws[`E${r}`] = { t: 's', v: b[3] };
      ws[`F${r}`] = { t: 's', v: b[4] };
      if (b[5] != null) ws[`H${r}`] = { t: 'n', v: b[5] };
      if (b[6]) ws[`I${r}`] = { t: 's', v: b[6] };
    }
    ws[`D${r}`] = { t: 'n', f: `IF(AND(ISNUMBER(B${r}),ISNUMBER(C${r})),C${r}-B${r},"")`, v: b ? (b[2] - b[1]) / 1440 : 0, z: '[h]:mm' };
  }
  ws['!ref'] = `A1:I${ULTIMA}`;
  ws['!cols'] = [{ wch: 12 }, { wch: 8 }, { wch: 8 }, { wch: 9 }, { wch: 16 }, { wch: 55 }, { wch: 10 }, { wch: 8 }, { wch: 40 }];
  ws['!merges'] = [0, 1, 2, 3, 4, 5].map((r) => ({ s: { r, c: 0 }, e: { r, c: 3 } }));
  const rango = (c) => `${c}${PRIMERA}:${c}${ULTIMA}`;
  return {
    ws,
    validaciones: [
      { sqref: rango('A'), tipo: 'list', formula: `"${DIAS.join(',')}"`, error: 'Elija un día de la lista.' },
      { sqref: `${rango('B')} ${rango('C')}`, tipo: 'time', op: 'between', formula: '0', formula2: '0.999305555555556', error: 'Escriba la hora como 08:00.' },
      { sqref: rango('E'), tipo: 'list', formula: 'Procesos', error: 'Elija el proceso de la lista.' },
      {
        sqref: rango('F'),
        tipo: 'list',
        formula: `OFFSET(Catalogo!$B$1,MATCH($E${PRIMERA},Catalogo!$A:$A,0)-1,0,COUNTIF(Catalogo!$A:$A,$E${PRIMERA}),1)`,
        error: 'Elija primero el PROCESO y luego una actividad de la lista (catálogo ministerial).',
      },
      { sqref: rango('H'), tipo: 'whole', op: 'greaterThanOrEqual', formula: '0', error: 'Los cupos son un número entero.' },
      { sqref: 'E6', tipo: 'list', formula: `"${LEYES.join(',')}"` },
    ],
  };
}

function xmlValidaciones(lista) {
  const items = lista.map((v) => {
    const attrs = [`type="${v.tipo}"`, 'allowBlank="1"', 'showErrorMessage="1"', 'showInputMessage="0"', `sqref="${v.sqref}"`];
    if (v.op) attrs.splice(1, 0, `operator="${v.op}"`);
    if (v.error) attrs.push('errorTitle="Valor no válido"', `error="${xmlEsc(v.error)}"`);
    return `<dataValidation ${attrs.join(' ')}><formula1>${xmlEsc(v.formula)}</formula1>${v.formula2 ? `<formula2>${v.formula2}</formula2>` : ''}</dataValidation>`;
  });
  return `<dataValidations count="${items.length}">${items.join('')}</dataValidations>`;
}

// SheetJS (edición comunitaria) no escribe validaciones de datos: se agregan al XML de cada hoja.
function inyectarValidaciones(buffer, porHoja) {
  const zip = XLSX.CFB.read(buffer, { type: 'buffer' });
  for (const [indice, lista] of porHoja) {
    if (!lista.length) continue;
    const entrada = XLSX.CFB.find(zip, `/xl/worksheets/sheet${indice + 1}.xml`);
    let xml = Buffer.from(entrada.content).toString('utf8');
    const bloque = xmlValidaciones(lista);
    // Orden del esquema OOXML: dataValidations va antes de todos estos elementos.
    const antes = ['<hyperlinks', '<printOptions', '<pageMargins', '<pageSetup', '<headerFooter', '<rowBreaks', '<colBreaks',
      '<ignoredErrors', '<drawing', '<legacyDrawing', '<tableParts', '<extLst', '</worksheet>']
      .map((t) => xml.indexOf(t)).filter((i) => i >= 0);
    const pos = Math.min(...antes);
    xml = xml.slice(0, pos) + bloque + xml.slice(pos);
    entrada.content = Buffer.from(xml, 'utf8');
  }
  // CFB deja un archivo marcador propio ("Sh33tJ5") que no es parte del libro.
  const marcador = zip.FullPaths.find((p) => /Sh33tJ5$/.test(p));
  if (marcador) XLSX.CFB.utils.cfb_del(zip, marcador.slice(marcador.indexOf('/')));
  return Buffer.from(XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }));
}

function ejemploPara(filasCat) {
  // Primera actividad que calce, en orden de preferencia (ambulatoria antes que otros procesos).
  const elegir = (...res) => {
    for (const re of res) {
      const c = filasCat.find((x) => x.process === 'Ambulatorio' && re.test(x.activity)) || filasCat.find((x) => re.test(x.activity));
      if (c) return c;
    }
    return filasCat[0];
  };
  const clinica = elegir(/^Consulta Nueva Presencial \(ESPECIALIDADES\)/i, /^Consulta Nueva de especialidad Presencial/i,
    /^Evaluaci[oó]n inicial PRESENCIAL/i, /^Consulta Nueva Presencial/i, /^Consulta/i, /^Atenci[oó]n/i);
  const control = elegir(/^Consulta Control +Presencial \(ESPECIALIDADES\)/i, /^Consulta Control de especialidad Presencial/i,
    /^Sesiones de Rehabilitaci[oó]n PRESENCIAL/i, /^Evaluaci[oó]n intermedia PRESENCIAL/i, /^Consulta Control/i, /Control/i);
  const noClin = elegir(/^Otras Actividades No Cl[ií]nicas/i, /administrativ/i);
  const reunion = elegir(/^Reuni[oó]n Cl[ií]nica/i, /^Comit[eé]/i, /^Reuni[oó]n/i);
  const bloques = [];
  for (const dia of ['Lunes', 'Martes', 'Miércoles', 'Jueves']) {
    bloques.push([dia, 480, 720, clinica.process, clinica.activity, 8, null]);
    bloques.push([dia, 720, 780, noClin.process, noClin.activity, null, 'Registro clínico y estadístico']);
    bloques.push([dia, 780, 1020, control.process, control.activity, 8, null]);
  }
  bloques.push(['Viernes', 480, 600, reunion.process, reunion.activity, null, null]);
  bloques.push(['Viernes', 600, 960, clinica.process, clinica.activity, 12, null]);
  return { rut: '12345678-9', nombre: 'Nombre Apellido Ejemplo', especialidad: 'Indique la especialidad', equipo: '', horas: 44, ley: LEYES[0], bloques };
}

fs.mkdirSync(SALIDA, { recursive: true });
const resumen = [];
for (const profesion of profesiones) {
  const filasProf = catalogo.filter((c) => c.profession === profesion);
  // Actividades únicas por proceso (las específicas de especialidad se validan al subir la planilla).
  const unicas = new Map();
  for (const c of filasProf) {
    const k = `${c.process}|${c.activity}`;
    if (!unicas.has(k)) unicas.set(k, { ...c, especialidades: new Set() });
    unicas.get(k).especialidades.add(c.specialty);
  }
  const filasCat = [...unicas.values()].sort((a, b) => a.process.localeCompare(b.process, 'es') || a.activity.localeCompare(b.activity, 'es'));
  const procesos = [...new Set(filasCat.map((c) => c.process))];
  const especialidades = esMedico(profesion)
    ? [...new Set(filasProf.map((c) => c.specialty))].filter((e) => e && e !== 'No Aplica').sort((a, b) => a.localeCompare(b, 'es'))
    : [];

  const wb = XLSX.utils.book_new();
  const validaciones = new Map();
  XLSX.utils.book_append_sheet(wb, hojaInstrucciones(profesion), 'Instrucciones');
  const datos = hojaDatos(profesion, especialidades);
  XLSX.utils.book_append_sheet(wb, datos.ws, 'Datos agenda');
  validaciones.set(1, datos.validaciones);
  const ej = hojaProfesional(ejemploPara(filasCat));
  XLSX.utils.book_append_sheet(wb, ej.ws, 'Ejemplo');
  validaciones.set(2, ej.validaciones);
  for (let i = 1; i <= N_PROFESIONALES; i++) {
    const h = hojaProfesional();
    XLSX.utils.book_append_sheet(wb, h.ws, `Profesional ${i}`);
    validaciones.set(2 + i, h.validaciones);
  }
  // Catálogo (oculto): fuente de las listas desplegables.
  const cat = XLSX.utils.aoa_to_sheet([
    ['Proceso', 'Actividad', 'Clínica', 'Requiere rendimiento', 'Solo especialidades', 'Procesos', 'Especialidades'],
    ...filasCat.map((c, i) => [
      c.process, c.activity, c.isClinical ? 'Sí' : 'No', c.hasPerformance ? 'Sí' : 'No',
      c.especialidades.has('No Aplica') ? '' : [...c.especialidades].join(', '),
      procesos[i] ?? null, especialidades[i] ?? null,
    ]),
    ...especialidades.slice(filasCat.length).map((e) => [null, null, null, null, null, null, e]),
  ]);
  cat['!cols'] = [{ wch: 14 }, { wch: 60 }, { wch: 8 }, { wch: 10 }, { wch: 30 }, { wch: 14 }, { wch: 40 }];
  XLSX.utils.book_append_sheet(wb, cat, 'Catalogo');
  wb.Workbook = {
    Names: [
      { Name: 'Procesos', Ref: `Catalogo!$F$2:$F$${procesos.length + 1}` },
      ...(especialidades.length ? [{ Name: 'Especialidades', Ref: `Catalogo!$G$2:$G$${especialidades.length + 1}` }] : []),
    ],
    Sheets: wb.SheetNames.map((n) => ({ Hidden: n === 'Catalogo' ? 1 : 0 })),
  };

  const buf = inyectarValidaciones(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), validaciones);
  const archivo = path.join(SALIDA, `Formato agenda ${PERIODO} - ${slug(profesion).replace(/_/g, ' ')}.xlsx`);
  fs.writeFileSync(archivo, buf);

  // Control: la planilla vuelve a leerse con el mismo lector del sistema (solo debe aparecer el ejemplo).
  const leido = parseAgendaWorkbook(fs.readFileSync(archivo));
  resumen.push(`${path.basename(archivo)}: ${filasCat.length} actividades en ${procesos.length} procesos${especialidades.length ? `, ${especialidades.length} especialidades` : ''} — lector del sistema: ${leido.profesionales.map((p) => `${p.sheet} (${p.bloques.length} bloques)`).join(', ') || 'sin hojas con datos'}`);
}
console.log(resumen.join('\n'));
