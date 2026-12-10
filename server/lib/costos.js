// Módulo RRHH Costos: Dotación COMPLETA (todas las plantas) distribuida en centros de costo, para
// tributar al sistema de costos. Es independiente de la Dotación de programación (HrContract).
//
// Cómo se decide el centro de costo de un contrato:
//   1. Distribución propia del contrato (CostoDistribucion, porcentajes que suman 100).
//   2. Si no tiene, la regla de su unidad (CostoReglaUnidad): 100% al centro de la unidad.
//   3. Si tampoco hay regla: queda "sin distribuir".
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import multer from 'multer';
import XLSX from 'xlsx';
import { normalizeText, parseDotacionWorkbook } from './hr.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
const JORNADA_COMPLETA = 44;
// Cuántas copias de la Dotación cargada se guardan (las anteriores se borran).
const COPIAS_DOTACION = 3;

export const claveCosto = (c) => `${c.rut}|${c.correlativo || ''}|${c.ley || ''}`;
const r2 = (n) => Math.round(n * 100) / 100;

const FILAS_POR_PARTE = 250;
const DIR_CACHE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.cache');

async function conReintentos(fn, intentos = 6) {
  for (let i = 1; ; i += 1) {
    try { return await fn(); } catch (error) {
      const conexion = /Can't reach|P1001|P1017|P2024|ECONNRESET|connection|Timed out/i.test(error.message);
      if (!conexion || i >= intentos) throw error;
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

export function registrarRutasCostos(app, { prisma, requireRoles, roles }) {
  let carga = null; // carga de Dotación en curso o la última terminada (en memoria de este servidor)
  // Contratos en memoria: la Dotación completa solo cambia al cargar un archivo nuevo, y bajarla
  // entera en cada consulta es lento en la red del hospital.
  // La Dotación vigente es la del último archivo DOTACION terminado de cargar (su lote).
  const loteVigente = () => conReintentos(() => prisma.costoArchivo.findFirst({
    where: { tipo: 'DOTACION', lote: { not: null } }, orderBy: { createdAt: 'desc' },
    select: { lote: true, nombre: true, resumen: true, createdAt: true },
  }));
  let cache = { lote: undefined, filas: [] };
  // Copia en disco por lote: bajar ~3.000 contratos desde Neon tarda minutos en la red del
  // hospital, así un reinicio del servidor local no tiene que volver a bajarlos.
  const archivoCache = (lote) => path.resolve(DIR_CACHE, `costos_dotacion_${lote}.json.gz`);
  function leerCacheDisco(lote) {
    try {
      const filas = JSON.parse(zlib.gunzipSync(fs.readFileSync(archivoCache(lote))));
      for (const c of filas) for (const k of ['fechaInicioContrato', 'fechaTerminoContrato', 'createdAt']) if (c[k]) c[k] = new Date(c[k]);
      return filas;
    } catch { return null; }
  }
  function guardarCacheDisco(lote, filas) {
    try {
      fs.mkdirSync(DIR_CACHE, { recursive: true });
      for (const viejo of fs.readdirSync(DIR_CACHE).filter((n) => n.startsWith('costos_dotacion_'))) fs.rmSync(path.join(DIR_CACHE, viejo), { force: true });
      fs.writeFileSync(archivoCache(lote), zlib.gzipSync(JSON.stringify(filas)));
    } catch (error) { console.error('No se pudo guardar la caché de costos:', error.message); }
  }
  function prepararFilas(lote, filas) {
    filas.sort((a, b) => a.nombreFuncionario.localeCompare(b.nombreFuncionario, 'es') || String(a.correlativo || '').localeCompare(String(b.correlativo || ''), 'es', { numeric: true }));
    // Clave única por contrato: si la planilla repite RUT+correlativo+ley (ej. reemplazos), la
    // repetición lleva un sufijo para no mezclar sus distribuciones.
    const vistas = new Map();
    for (const c of filas) {
      const base = claveCosto(c);
      const n = (vistas.get(base) || 0) + 1;
      vistas.set(base, n);
      c.clave = n === 1 ? base : `${base}#${n}`;
    }
    cache = { lote, filas };
    return filas;
  }
  async function contratos() {
    const vigente = await loteVigente();
    const lote = vigente?.lote || null;
    if (cache.lote === lote) return cache.filas;
    if (!lote) return prepararFilas(null, []);
    const enDisco = leerCacheDisco(lote);
    if (enDisco) return prepararFilas(lote, enDisco);
    const filas = await conReintentos(() => prisma.costoContrato.findMany({ where: { lote } }));
    guardarCacheDisco(lote, filas);
    return prepararFilas(lote, filas);
  }

  async function estadoDistribucion() {
    const [centros, reglas, distribuciones] = await Promise.all([
      prisma.centroCosto.findMany({ orderBy: { codigo: 'asc' } }),
      prisma.costoReglaUnidad.findMany(),
      prisma.costoDistribucion.findMany(),
    ]);
    const reglaPorUnidad = new Map(reglas.map((r) => [r.unidad, r.centroId]));
    const distPorClave = new Map();
    for (const d of distribuciones) {
      if (!distPorClave.has(d.clave)) distPorClave.set(d.clave, []);
      distPorClave.get(d.clave).push({ centroId: d.centroId, porcentaje: d.porcentaje });
    }
    return { centros, reglaPorUnidad, distPorClave };
  }

  // Distribución efectiva de un contrato: propia, por unidad o ninguna.
  function distribucionDe(c, { reglaPorUnidad, distPorClave }) {
    const propia = distPorClave.get(c.clave);
    if (propia?.length) return { origen: 'manual', items: propia };
    const centroId = c.unidadDescripcion ? reglaPorUnidad.get(c.unidadDescripcion) : null;
    if (centroId) return { origen: 'unidad', items: [{ centroId, porcentaje: 100 }] };
    return { origen: null, items: [] };
  }

  const usuario = (req) => req.authUser?.name || req.authUser?.email || null;

  // ---- Estado general del módulo ----
  app.get('/api/costos/estado', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const [vigente, centros, archivos] = await Promise.all([
      loteVigente(),
      prisma.centroCosto.count(),
      prisma.costoArchivo.findMany({
        orderBy: { createdAt: 'desc' },
        select: { id: true, tipo: true, nombre: true, descripcion: true, tamano: true, resumen: true, cargadoPor: true, createdAt: true, lote: true },
      }),
    ]);
    const contratosVigentes = vigente ? await prisma.costoContrato.count({ where: { lote: vigente.lote } }) : 0;
    res.json({
      dotacion: { contratos: contratosVigentes, fecha: vigente?.createdAt ?? null, archivo: vigente?.nombre ?? null },
      carga,
      centros,
      archivos: archivos.map(({ lote, ...a }) => ({ ...a, conArchivo: a.tipo !== 'DOTACION' })),
    });
  });

  // ---- Dotación completa ----
  // La red del hospital a la base es lenta: insertar ~3.000 contratos puede tardar más de 10
  // minutos. Por eso la carga corre en segundo plano, por partes y con reintentos, en un lote
  // nuevo; la Dotación anterior sigue vigente hasta que el lote nuevo termina.
  app.post('/api/costos/dotacion', upload.single('file'), async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    if (!req.file) { res.status(400).json({ error: 'Falta el archivo.' }); return; }
    if (carga?.estado === 'cargando') { res.status(409).json({ error: `Ya se está cargando "${carga.archivo}" (${carga.avance} de ${carga.total}). Espera a que termine.` }); return; }
    let parsed;
    try {
      parsed = parseDotacionWorkbook(req.file.buffer);
    } catch (error) {
      res.status(400).json({ error: `No se pudo leer el archivo: ${error.message}` });
      return;
    }
    const filas = parsed.contracts || [];
    if (!filas.length) { res.status(400).json({ error: 'El archivo no trae contratos.' }); return; }
    // La hoja RRHH de la planilla de programación Minsal solo trae profesionales: no es la Dotación
    // completa que necesita costos.
    if (Array.isArray(parsed.deis)) {
      res.status(400).json({ error: 'Este archivo es la planilla de programación (hoja RRHH, solo profesionales). Para costos se necesita el reporte de Dotación completo del SIRH (con "Descripción Planta").' });
      return;
    }
    const plantas = [...new Set(filas.map((c) => c.planta).filter(Boolean))];
    const aviso = plantas.length && plantas.every((p) => ['MEDICOS', 'ODONTOLOGOS', 'FARMACEUTICOS', 'PROFESIONALES'].includes(p))
      ? 'El archivo solo trae plantas profesionales: revisa que sea el reporte de Dotación completo (con técnicos, administrativos y auxiliares).'
      : null;
    const lote = randomUUID();
    // id determinístico por fila: si un reintento repite una parte que sí alcanzó a guardarse, no se duplica.
    const datos = filas.map((c, i) => ({
      id: `${lote}-${i}`, lote,
      rut: c.rut, dv: c.dv || '', correlativo: c.correlativo ?? null, nombreFuncionario: c.nombreFuncionario,
      planta: c.planta || '', calidadJuridica: c.calidadJuridica || '', ley: c.ley || '', numeroHoras: c.numeroHoras ?? null,
      unidadDescripcion: c.unidadDescripcion ?? null, cargo: c.cargo ?? null, funcionDescripcion: c.funcionDescripcion ?? null,
      fechaInicioContrato: c.fechaInicioContrato ?? null, fechaTerminoContrato: c.fechaTerminoContrato ?? null,
    }));
    const porPlanta = {};
    for (const c of datos) porPlanta[c.planta || '(sin planta)'] = (porPlanta[c.planta || '(sin planta)'] || 0) + 1;
    const resumen = `${datos.length} contratos · ${Object.entries(porPlanta).map(([p, n]) => `${p}: ${n}`).join(', ')}`;
    carga = { estado: 'cargando', archivo: req.file.originalname, total: datos.length, avance: 0, porPlanta, hoja: parsed.sheetName, aviso, error: null, inicio: new Date(), fin: null };
    procesarCarga({ datos, lote, nombre: req.file.originalname, tamano: req.file.size, mime: req.file.mimetype, resumen, quien: usuario(req) });
    res.status(202).json(carga);
  });

  async function procesarCarga({ datos, lote, nombre, tamano, mime, resumen, quien }) {
    try {
      for (let i = 0; i < datos.length; i += FILAS_POR_PARTE) {
        const parte = datos.slice(i, i + FILAS_POR_PARTE);
        await conReintentos(() => prisma.costoContrato.createMany({ data: parte, skipDuplicates: true }));
        carga.avance = Math.min(i + FILAS_POR_PARTE, datos.length);
      }
      // Recién ahora la Dotación nueva pasa a ser la vigente.
      await conReintentos(() => prisma.costoArchivo.create({ data: { tipo: 'DOTACION', nombre, mime, tamano, resumen, cargadoPor: quien, lote } }));
      guardarCacheDisco(lote, datos);
      prepararFilas(lote, datos.map((d) => ({ ...d })));
      carga = { ...carga, estado: 'listo', fin: new Date() };
    } catch (error) {
      console.error('Carga de Dotación (costos) fallida:', error.message);
      carga = { ...carga, estado: 'error', error: 'Se perdió la conexión con la base de datos durante la carga. La Dotación anterior sigue vigente; vuelve a subir el archivo.', fin: new Date() };
      await prisma.costoContrato.deleteMany({ where: { lote } }).catch(() => {});
      return;
    }
    // Limpieza (no crítica): filas de cargas anteriores y registros de Dotación antiguos.
    try {
      await conReintentos(() => prisma.costoContrato.deleteMany({ where: { OR: [{ lote: { not: lote } }, { lote: null }] } }));
      const viejas = await prisma.costoArchivo.findMany({ where: { tipo: 'DOTACION' }, orderBy: { createdAt: 'desc' }, skip: COPIAS_DOTACION, select: { id: true } });
      if (viejas.length) await prisma.costoArchivo.deleteMany({ where: { id: { in: viejas.map((v) => v.id) } } });
    } catch (error) {
      console.error('Limpieza de cargas anteriores (costos):', error.message);
    }
  }

  app.get('/api/costos/dotacion', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    // La Dotación cargada ES el corte que se distribuye (ej. el reporte mensual): se usan todos sus
    // contratos, sin filtrar por la fecha de hoy (un reporte de noviembre tiene contratos a plazo
    // que ya terminaron y que igual deben ir a costos de ese mes).
    const [filas, estado] = await Promise.all([contratos(), estadoDistribucion()]);
    const items = [];
    for (const c of filas) {
      const d = distribucionDe(c, estado);
      items.push({
        clave: c.clave, rut: c.rut, dv: c.dv, nombre: c.nombreFuncionario, planta: c.planta, calidad: c.calidadJuridica,
        ley: c.ley, correlativo: c.correlativo, horas: c.numeroHoras, unidad: c.unidadDescripcion, cargo: c.cargo,
        funcion: c.funcionDescripcion, inicio: c.fechaInicioContrato, termino: c.fechaTerminoContrato,
        origen: d.origen, distribucion: d.items,
      });
    }
    // Resumen por unidad (para asignar el centro de una unidad completa de una vez).
    const unidades = new Map();
    for (const i of items) {
      const u = i.unidad || '';
      if (!unidades.has(u)) unidades.set(u, { unidad: u, contratos: 0, horas: 0, sinDistribuir: 0, manuales: 0 });
      const x = unidades.get(u);
      x.contratos += 1; x.horas += i.horas || 0;
      if (!i.origen) x.sinDistribuir += 1;
      if (i.origen === 'manual') x.manuales += 1;
    }
    res.json({
      items,
      centros: estado.centros,
      unidades: [...unidades.values()].map((u) => ({ ...u, horas: r2(u.horas), centroId: estado.reglaPorUnidad.get(u.unidad) || null }))
        .sort((a, b) => a.unidad.localeCompare(b.unidad, 'es')),
    });
  });

  // ---- Centros de costo ----
  app.get('/api/costos/centros', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    res.json(await prisma.centroCosto.findMany({ orderBy: { codigo: 'asc' } }));
  });

  const datosCentro = (body) => ({
    codigo: typeof body?.codigo === 'string' ? body.codigo.trim().slice(0, 40) : '',
    nombre: typeof body?.nombre === 'string' ? body.nombre.trim().slice(0, 200) : '',
  });

  app.post('/api/costos/centros', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const { codigo, nombre } = datosCentro(req.body);
    if (!codigo || !nombre) { res.status(400).json({ error: 'Código y nombre son obligatorios.' }); return; }
    if (await prisma.centroCosto.findUnique({ where: { codigo } })) { res.status(409).json({ error: `Ya existe el centro de costo ${codigo}.` }); return; }
    res.status(201).json(await prisma.centroCosto.create({ data: { codigo, nombre } }));
  });

  app.put('/api/costos/centros/:id', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const actual = await prisma.centroCosto.findUnique({ where: { id: req.params.id } });
    if (!actual) { res.status(404).json({ error: 'Centro de costo no encontrado.' }); return; }
    const { codigo, nombre } = datosCentro(req.body);
    if (codigo && codigo !== actual.codigo && await prisma.centroCosto.findUnique({ where: { codigo } })) {
      res.status(409).json({ error: `Ya existe el centro de costo ${codigo}.` });
      return;
    }
    res.json(await prisma.centroCosto.update({
      where: { id: actual.id },
      data: { codigo: codigo || actual.codigo, nombre: nombre || actual.nombre, ...(typeof req.body?.activo === 'boolean' ? { activo: req.body.activo } : {}) },
    }));
  });

  app.delete('/api/costos/centros/:id', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const centro = await prisma.centroCosto.findUnique({
      where: { id: req.params.id }, include: { _count: { select: { distribuciones: true, reglas: true } } },
    });
    if (!centro) { res.status(404).json({ error: 'Centro de costo no encontrado.' }); return; }
    // Si está en uso solo se desactiva: borrarlo dejaría contratos con porcentajes que no suman 100.
    if (centro._count.distribuciones || centro._count.reglas) {
      await prisma.centroCosto.update({ where: { id: centro.id }, data: { activo: false } });
      res.json({ desactivado: true, enUso: centro._count.distribuciones + centro._count.reglas });
      return;
    }
    await prisma.centroCosto.delete({ where: { id: centro.id } });
    res.status(204).end();
  });

  // Excel con la lista de centros: busca una columna de código y otra de nombre/descripción.
  app.post('/api/costos/centros/importar', upload.single('file'), async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    if (!req.file) { res.status(400).json({ error: 'Falta el archivo.' }); return; }
    let filas;
    try {
      const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
      filas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, blankrows: false });
    } catch (error) {
      res.status(400).json({ error: `No se pudo leer el archivo: ${error.message}` });
      return;
    }
    const iHeader = filas.findIndex((r) => r.some((v) => /COD/.test(normalizeText(v))) && r.some((v) => /NOMBRE|DESCRIP|CENTRO/.test(normalizeText(v)) && !/COD/.test(normalizeText(v))));
    if (iHeader < 0) { res.status(400).json({ error: 'No se encontraron columnas de código y nombre (ej. "Código" y "Centro de costo").' }); return; }
    const header = filas[iHeader].map((v) => normalizeText(v));
    const iCod = header.findIndex((h) => /COD/.test(h));
    const iNom = header.findIndex((h, i) => i !== iCod && /NOMBRE|DESCRIP|CENTRO/.test(h));
    let creados = 0; let actualizados = 0;
    const existentes = new Map((await prisma.centroCosto.findMany()).map((c) => [c.codigo, c]));
    for (const r of filas.slice(iHeader + 1)) {
      const codigo = r[iCod] != null ? String(r[iCod]).trim() : '';
      const nombre = r[iNom] != null ? String(r[iNom]).trim() : '';
      if (!codigo || !nombre) continue;
      const e = existentes.get(codigo);
      if (!e) { await prisma.centroCosto.create({ data: { codigo, nombre } }); creados += 1; }
      else if (e.nombre !== nombre) { await prisma.centroCosto.update({ where: { id: e.id }, data: { nombre } }); actualizados += 1; }
    }
    await prisma.costoArchivo.create({
      data: { tipo: 'CENTROS', nombre: req.file.originalname, mime: req.file.mimetype, tamano: req.file.size, contenido: req.file.buffer, resumen: `${creados} creados, ${actualizados} actualizados`, cargadoPor: usuario(req) },
    });
    res.json({ creados, actualizados });
  });

  // ---- Distribución ----
  // { claves: [...], items: [{ centroId, porcentaje }] } — items vacío = quitar la distribución propia
  // (el contrato vuelve a la regla de su unidad).
  app.put('/api/costos/distribucion', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const claves = Array.isArray(req.body?.claves) ? [...new Set(req.body.claves.map(String))] : [];
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!claves.length) { res.status(400).json({ error: 'No se indicaron contratos.' }); return; }
    const porCentro = new Map();
    for (const it of items) {
      const p = Number(it?.porcentaje);
      if (!it?.centroId || !Number.isFinite(p) || p <= 0) continue;
      porCentro.set(String(it.centroId), (porCentro.get(String(it.centroId)) || 0) + p);
    }
    const total = [...porCentro.values()].reduce((s, p) => s + p, 0);
    if (porCentro.size && Math.abs(total - 100) > 0.01) {
      res.status(400).json({ error: `Los porcentajes deben sumar 100 (suman ${r2(total)}).` });
      return;
    }
    if (porCentro.size) {
      const validos = await prisma.centroCosto.count({ where: { id: { in: [...porCentro.keys()] } } });
      if (validos !== porCentro.size) { res.status(400).json({ error: 'Hay un centro de costo que no existe.' }); return; }
    }
    const quien = usuario(req);
    await prisma.$transaction(async (tx) => {
      await tx.costoDistribucion.deleteMany({ where: { clave: { in: claves } } });
      if (porCentro.size) {
        await tx.costoDistribucion.createMany({
          data: claves.flatMap((clave) => [...porCentro].map(([centroId, porcentaje]) => ({ clave, centroId, porcentaje: r2(porcentaje), updatedBy: quien }))),
        });
      }
    }, { maxWait: 20000, timeout: 60000 });
    res.json({ contratos: claves.length });
  });

  // Centro de costo por defecto de una unidad completa. centroId null = quitar la regla.
  app.put('/api/costos/reglas', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const unidad = typeof req.body?.unidad === 'string' ? req.body.unidad : null;
    if (unidad == null) { res.status(400).json({ error: 'Falta la unidad.' }); return; }
    const centroId = req.body?.centroId ? String(req.body.centroId) : null;
    if (!centroId) {
      await prisma.costoReglaUnidad.deleteMany({ where: { unidad } });
      res.json({ unidad, centroId: null });
      return;
    }
    if (!await prisma.centroCosto.findUnique({ where: { id: centroId } })) { res.status(400).json({ error: 'El centro de costo no existe.' }); return; }
    await prisma.costoReglaUnidad.upsert({
      where: { unidad }, create: { unidad, centroId, updatedBy: usuario(req) }, update: { centroId, updatedBy: usuario(req) },
    });
    res.json({ unidad, centroId });
  });

  // ---- Exportación para el sistema de costos ----
  app.get('/api/costos/exportar', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const hoy = new Date();
    const [filas, estado] = await Promise.all([contratos(), estadoDistribucion()]);
    const centroPorId = new Map(estado.centros.map((c) => [c.id, c]));
    const detalle = [];
    const sinDistribuir = [];
    const porCentro = new Map();
    for (const c of filas) {
      const d = distribucionDe(c, estado);
      const base = [Number(c.rut) || c.rut, c.dv, c.nombreFuncionario, c.planta, c.calidadJuridica, c.ley, c.correlativo || '', c.unidadDescripcion || '', c.cargo || '', c.numeroHoras ?? ''];
      if (!d.items.length) { sinDistribuir.push(base); continue; }
      for (const it of d.items) {
        const centro = centroPorId.get(it.centroId);
        const horas = r2(((c.numeroHoras || 0) * it.porcentaje) / 100);
        detalle.push([...base, centro?.codigo || '', centro?.nombre || '', it.porcentaje / 100, horas, d.origen === 'manual' ? 'Distribución propia' : 'Regla de la unidad']);
        const k = it.centroId;
        if (!porCentro.has(k)) porCentro.set(k, { centro, personas: new Set(), contratos: 0, horas: 0, plantas: {} });
        const x = porCentro.get(k);
        x.personas.add(c.rut); x.contratos += 1; x.horas += horas;
        x.plantas[c.planta] = (x.plantas[c.planta] || 0) + horas;
      }
    }
    const plantas = [...new Set(filas.map((c) => c.planta))].sort();
    const wb = XLSX.utils.book_new();
    const cab = ['RUT', 'DV', 'Nombre', 'Planta', 'Calidad jurídica', 'Ley', 'Correlativo', 'Unidad', 'Cargo', 'Horas contrato'];
    const wsDet = XLSX.utils.aoa_to_sheet([[...cab, 'Código CC', 'Centro de costo', '% asignado', 'Horas asignadas', 'Origen'], ...detalle]);
    for (let r = 1; r <= detalle.length; r += 1) {
      const cell = wsDet[XLSX.utils.encode_cell({ r, c: 12 })];
      if (cell) cell.z = '0.0%';
    }
    wsDet['!cols'] = [10, 4, 34, 16, 14, 12, 8, 34, 28, 8, 10, 34, 9, 9, 18].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsDet, 'Distribución');
    const resumen = [...porCentro.values()].sort((a, b) => String(a.centro?.codigo).localeCompare(String(b.centro?.codigo)))
      .map((x) => [x.centro?.codigo || '', x.centro?.nombre || '', x.personas.size, x.contratos, r2(x.horas), r2(x.horas / JORNADA_COMPLETA), ...plantas.map((p) => r2(x.plantas[p] || 0))]);
    const wsRes = XLSX.utils.aoa_to_sheet([['Código CC', 'Centro de costo', 'Personas', 'Contratos', 'Horas semanales', `Jornadas (${JORNADA_COMPLETA} h)`, ...plantas.map((p) => `Horas ${p}`)], ...resumen]);
    wsRes['!cols'] = [10, 34, 9, 9, 10, 10, ...plantas.map(() => 12)].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsRes, 'Resumen por centro');
    const wsSin = XLSX.utils.aoa_to_sheet([cab, ...sinDistribuir]);
    wsSin['!cols'] = [10, 4, 34, 16, 14, 12, 8, 34, 28, 8].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsSin, 'Sin distribuir');
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const fecha = hoy.toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="Distribucion_centros_costo_${fecha}.xlsx"`);
    res.send(buffer);
  });

  // ---- Otros archivos (insumos que se procesarán más adelante) ----
  app.post('/api/costos/archivos', upload.single('file'), async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    if (!req.file) { res.status(400).json({ error: 'Falta el archivo.' }); return; }
    const descripcion = typeof req.body?.descripcion === 'string' ? req.body.descripcion.trim().slice(0, 300) || null : null;
    const a = await prisma.costoArchivo.create({
      data: { tipo: 'OTRO', nombre: req.file.originalname, descripcion, mime: req.file.mimetype, tamano: req.file.size, contenido: req.file.buffer, cargadoPor: usuario(req) },
      select: { id: true, tipo: true, nombre: true, descripcion: true, tamano: true, cargadoPor: true, createdAt: true },
    });
    res.status(201).json(a);
  });

  app.get('/api/costos/archivos/:id', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const a = await prisma.costoArchivo.findUnique({ where: { id: req.params.id } });
    if (!a) { res.status(404).json({ error: 'Archivo no encontrado.' }); return; }
    if (!a.contenido) { res.status(404).json({ error: 'De la Dotación no se guarda el archivo, solo sus contratos.' }); return; }
    res.setHeader('Content-Type', a.mime || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.nombre)}`);
    res.send(Buffer.from(a.contenido));
  });

  app.delete('/api/costos/archivos/:id', async (req, res) => {
    if (!requireRoles(req, res, roles)) return;
    const a = await prisma.costoArchivo.findUnique({ where: { id: req.params.id }, select: { id: true, tipo: true } });
    if (!a) { res.status(404).json({ error: 'Archivo no encontrado.' }); return; }
    if (a.tipo !== 'OTRO') { res.status(400).json({ error: 'Solo se pueden borrar los archivos de "Otros insumos".' }); return; }
    await prisma.costoArchivo.delete({ where: { id: a.id } });
    res.status(204).end();
  });
}
