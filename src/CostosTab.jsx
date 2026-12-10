// Módulo RRHH Costos: la Dotación completa (todas las plantas) distribuida en centros de costo para
// tributar al sistema de costos. Independiente de la Dotación de programación (Recursos Humanos).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Loader2, Plus, Search, Trash2, Upload, X } from 'lucide-react';
import {
  actualizarCentroCosto, crearCentroCosto, descargarArchivoCosto, eliminarArchivoCosto, eliminarCentroCosto,
  exportarDistribucionCostos, fetchCostosDotacion, fetchCostosEstado, guardarDistribucionCosto,
  guardarReglaUnidadCosto, subirArchivoCosto, subirCentrosCosto, subirCostosDotacion,
} from './lib/api.js';

const VERDE = '#4C7C74';
const POR_PAGINA = 100;
const mensajeError = (err) => { try { return JSON.parse(err.message).error || err.message; } catch { return err.message; } };
const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
const fmtHoras = (n) => (n == null ? '—' : Number(n).toLocaleString('es-CL', { maximumFractionDigits: 1 }));
const fmtFecha = (d) => (d ? new Date(d).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtTamano = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const rutTexto = (i) => `${Number(i.rut).toLocaleString('es-CL')}-${i.dv}`;

function Aviso({ aviso, onCerrar }) {
  if (!aviso) return null;
  const error = aviso.tipo === 'error';
  return (
    <div className={`mb-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${error ? 'border-red-200 bg-red-50 text-red-700' : 'border-[#4C7C74]/30 bg-[#EBF5F2] text-slate-700'}`}>
      <div className="flex-1 whitespace-pre-line">{aviso.texto}</div>
      <button onClick={onCerrar} className="text-slate-400 hover:text-slate-600"><X size={13} /></button>
    </div>
  );
}

function BotonArchivo({ etiqueta, onArchivo, cargando, accept = '.xlsx,.xls,.xlsm', primario = false }) {
  const ref = useRef(null);
  return (
    <>
      <input ref={ref} type="file" accept={accept} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onArchivo(f); }} />
      <button
        onClick={() => ref.current?.click()}
        disabled={cargando}
        style={primario ? { background: VERDE } : undefined}
        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60 ${primario ? 'text-white' : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
      >
        {cargando ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} {etiqueta}
      </button>
    </>
  );
}

function ChipsDistribucion({ item, centroPorId }) {
  if (!item.distribucion.length) return <span className="text-[11px] font-medium text-[#B45309]">Sin distribuir</span>;
  return (
    <div className="flex flex-wrap gap-1">
      {item.distribucion.map((d) => {
        const c = centroPorId.get(d.centroId);
        return (
          <span key={d.centroId} title={c ? `${c.codigo} · ${c.nombre}` : ''} className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] ${item.origen === 'unidad' ? 'bg-slate-100 text-slate-600' : 'bg-[#EBF5F2] text-[#2F5D55]'}`}>
            <span className="font-semibold">{c?.codigo || '?'}</span>
            <span className="max-w-[140px] truncate">{c?.nombre || 'Centro eliminado'}</span>
            {d.porcentaje !== 100 && <span className="font-semibold">{Number(d.porcentaje).toLocaleString('es-CL', { maximumFractionDigits: 2 })}%</span>}
          </span>
        );
      })}
      {item.origen === 'unidad' && <span className="text-[9px] uppercase tracking-wide text-slate-400 self-center">por unidad</span>}
    </div>
  );
}

function SelectorCentro({ centros, valor, onCambiar, vacio = 'Elegir centro…', className = '' }) {
  return (
    <select value={valor || ''} onChange={(e) => onCambiar(e.target.value || null)} className={`rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs ${className}`}>
      <option value="">{vacio}</option>
      {centros.filter((c) => c.activo || c.id === valor).map((c) => <option key={c.id} value={c.id}>{c.codigo} · {c.nombre}{c.activo ? '' : ' (inactivo)'}</option>)}
    </select>
  );
}

// Editor de la distribución de uno o varios contratos (los mismos porcentajes para todos).
function DistribuirDialog({ items, centros, onGuardar, onCerrar }) {
  const uno = items.length === 1 ? items[0] : null;
  const inicial = uno?.origen === 'manual' ? uno.distribucion.map((d) => ({ centroId: d.centroId, porcentaje: String(d.porcentaje) })) : [{ centroId: uno?.distribucion[0]?.centroId || '', porcentaje: '100' }];
  const [filas, setFilas] = useState(inicial);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const total = filas.reduce((s, f) => s + (Number(String(f.porcentaje).replace(',', '.')) || 0), 0);
  const ok = filas.every((f) => f.centroId) && Math.abs(total - 100) < 0.01 && new Set(filas.map((f) => f.centroId)).size === filas.length;
  const horasDe = (pct) => (uno?.horas ? fmtHoras((uno.horas * pct) / 100) : null);

  function partesIguales() {
    const n = filas.length;
    const base = Math.floor((100 / n) * 100) / 100;
    setFilas(filas.map((f, i) => ({ ...f, porcentaje: String(i === n - 1 ? Math.round((100 - base * (n - 1)) * 100) / 100 : base) })));
  }
  async function guardar(itemsAGuardar) {
    setGuardando(true); setError('');
    try { await onGuardar(items.map((i) => i.clave), itemsAGuardar); } catch (err) { setError(mensajeError(err)); setGuardando(false); }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(30,46,51,0.5)' }} onClick={onCerrar}>
      <div className="w-full max-w-lg rounded-xl bg-white p-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 text-sm font-semibold text-slate-800">Distribuir en centros de costo</div>
        <div className="mb-3 text-xs text-slate-500">
          {uno
            ? <>{uno.nombre} · RUT {rutTexto(uno)} · {uno.planta} · {uno.ley}{uno.correlativo ? ` (correl. ${uno.correlativo})` : ''} · <b>{fmtHoras(uno.horas)} h</b>{uno.unidad ? <><br />{uno.unidad}</> : null}</>
            : <>{items.length} contratos seleccionados: se les aplicará la misma distribución.</>}
        </div>
        <div className="space-y-1.5">
          {filas.map((f, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <SelectorCentro centros={centros} valor={f.centroId} onCambiar={(v) => setFilas(filas.map((x, j) => (j === i ? { ...x, centroId: v || '' } : x)))} className="min-w-0 flex-1" />
              <input
                value={f.porcentaje}
                onChange={(e) => setFilas(filas.map((x, j) => (j === i ? { ...x, porcentaje: e.target.value.replace(/[^0-9.,]/g, '') } : x)))}
                inputMode="decimal"
                className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 text-right text-xs"
              />
              <span className="text-xs text-slate-500">%</span>
              {horasDe(Number(String(f.porcentaje).replace(',', '.')) || 0) && <span className="w-14 text-right text-[11px] text-slate-400">{horasDe(Number(String(f.porcentaje).replace(',', '.')) || 0)} h</span>}
              <button onClick={() => setFilas(filas.filter((_, j) => j !== i))} disabled={filas.length === 1} className="text-slate-400 hover:text-red-600 disabled:opacity-30"><X size={14} /></button>
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-3 text-xs">
          <button onClick={() => setFilas([...filas, { centroId: '', porcentaje: '' }])} className="inline-flex items-center gap-1 text-[#4C7C74] hover:underline"><Plus size={12} /> Agregar centro</button>
          {filas.length > 1 && <button onClick={partesIguales} className="text-[#4C7C74] hover:underline">Partes iguales</button>}
          <span className={`ml-auto font-semibold ${Math.abs(total - 100) < 0.01 ? 'text-[#2F5D55]' : 'text-[#B45309]'}`}>Total {total.toLocaleString('es-CL', { maximumFractionDigits: 2 })}%</span>
        </div>
        {new Set(filas.map((f) => f.centroId).filter(Boolean)).size !== filas.filter((f) => f.centroId).length && <div className="mt-1 text-[11px] text-[#B45309]">Hay un centro repetido.</div>}
        {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button onClick={() => guardar(filas.map((f) => ({ centroId: f.centroId, porcentaje: Number(String(f.porcentaje).replace(',', '.')) })))} disabled={!ok || guardando} style={{ background: VERDE }} className="rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
            {guardando ? 'Guardando…' : 'Guardar'}
          </button>
          {(items.some((i) => i.origen === 'manual')) && (
            <button onClick={() => guardar([])} disabled={guardando} className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50" title="Quita la distribución propia: el contrato vuelve al centro de su unidad (si la unidad tiene uno asignado)">
              Volver al centro de la unidad
            </button>
          )}
          <button onClick={onCerrar} className="ml-auto text-xs text-slate-500">Cancelar</button>
        </div>
      </div>
    </div>
  );
}

export default function CostosTab() {
  const [vista, setVista] = useState('distribucion');
  const [estado, setEstado] = useState(null);
  const [datos, setDatos] = useState(null); // { items, centros, unidades }
  const [cargando, setCargando] = useState(true);
  const [aviso, setAviso] = useState(null);
  const [subiendo, setSubiendo] = useState('');

  async function recargar() {
    setCargando(true);
    try {
      const [e, d] = await Promise.all([fetchCostosEstado(), fetchCostosDotacion()]);
      setEstado(e); setDatos(d);
    } catch (err) {
      setAviso({ tipo: 'error', texto: `No se pudo cargar el módulo de costos: ${mensajeError(err)}` });
    } finally {
      setCargando(false);
    }
  }
  useEffect(() => { recargar(); }, []);

  // Carga de Dotación en segundo plano: se consulta el avance cada 3 s hasta que termine.
  const cargaEnCurso = estado?.carga?.estado === 'cargando';
  useEffect(() => {
    if (!cargaEnCurso) return undefined;
    const id = setInterval(async () => {
      try {
        const e = await fetchCostosEstado();
        if (e.carga?.estado === 'cargando') { setEstado(e); return; }
        clearInterval(id);
        if (e.carga?.estado === 'listo') {
          const c = e.carga;
          const plantas = Object.entries(c.porPlanta || {}).map(([p, n]) => `${p}: ${n}`).join(' · ');
          setAviso({ texto: `Dotación cargada: ${c.total.toLocaleString('es-CL')} contratos (hoja "${c.hoja}").\n${plantas}${c.aviso ? `\n⚠ ${c.aviso}` : ''}` });
        } else if (e.carga?.estado === 'error') {
          setAviso({ tipo: 'error', texto: e.carga.error });
        }
        await recargar();
      } catch (_err) { /* sin conexión momentánea: se reintenta en el próximo ciclo */ }
    }, 3000);
    return () => clearInterval(id);
  }, [cargaEnCurso]);

  async function subir(tipo, fn, ...args) {
    setSubiendo(tipo); setAviso(null);
    try {
      const r = await fn(...args);
      await recargar();
      return r;
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeError(err) });
      return null;
    } finally {
      setSubiendo('');
    }
  }

  const centros = datos?.centros || [];
  const centroPorId = useMemo(() => new Map(centros.map((c) => [c.id, c])), [centros]);
  const items = datos?.items || [];
  const totales = useMemo(() => {
    const t = { contratos: items.length, personas: new Set(items.map((i) => i.rut)).size, horas: 0, sinDistribuir: 0, horasSin: 0 };
    for (const i of items) { t.horas += i.horas || 0; if (!i.distribucion.length) { t.sinDistribuir += 1; t.horasSin += i.horas || 0; } }
    return t;
  }, [items]);

  const VISTAS = [
    { id: 'distribucion', label: 'Distribución por contrato' },
    { id: 'unidades', label: 'Por unidad' },
    { id: 'centros', label: `Centros de costo${centros.length ? ` (${centros.length})` : ''}` },
    { id: 'archivos', label: 'Archivos' },
  ];

  return (
    <div className="p-3 md:p-5">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-800">RRHH Costos</h2>
          <p className="text-xs text-slate-500">Dotación completa (todas las plantas) distribuida en centros de costo para el sistema de costos.</p>
        </div>
        <button
          onClick={async () => { try { await exportarDistribucionCostos(); } catch (err) { setAviso({ tipo: 'error', texto: mensajeError(err) }); } }}
          disabled={!items.length}
          style={{ background: VERDE }}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
        >
          <Download size={14} /> Exportar para costos (Excel)
        </button>
      </div>

      <Aviso aviso={aviso} onCerrar={() => setAviso(null)} />
      {cargaEnCurso && (
        <div className="mb-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
          <Loader2 size={13} className="animate-spin text-[#4C7C74]" />
          Cargando Dotación “{estado.carga.archivo}”: {estado.carga.avance.toLocaleString('es-CL')} de {estado.carga.total.toLocaleString('es-CL')} contratos
        </div>
      )}

      {datos && (
        <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
          {[
            ['Contratos en la Dotación', totales.contratos.toLocaleString('es-CL'), `${totales.personas.toLocaleString('es-CL')} personas`],
            ['Horas semanales', fmtHoras(totales.horas), `${fmtHoras(totales.horas / 44)} jornadas de 44 h`],
            ['Distribuidos', totales.contratos ? `${Math.round(((totales.contratos - totales.sinDistribuir) / totales.contratos) * 100)}%` : '—', `${(totales.contratos - totales.sinDistribuir).toLocaleString('es-CL')} contratos`],
            ['Sin distribuir', totales.sinDistribuir.toLocaleString('es-CL'), `${fmtHoras(totales.horasSin)} h`],
          ].map(([t, v, s]) => (
            <div key={t} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">{t}</div>
              <div className="text-lg font-semibold text-slate-800">{v}</div>
              <div className="text-[10px] text-slate-400">{s}</div>
            </div>
          ))}
        </div>
      )}

      <div className="mb-3 flex gap-1 overflow-x-auto border-b border-slate-200">
        {VISTAS.map((v) => (
          <button key={v.id} onClick={() => setVista(v.id)} className={`whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium ${vista === v.id ? 'border-[#4C7C74] text-slate-800' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {v.label}
          </button>
        ))}
      </div>

      {cargando && !datos ? (
        <div className="flex items-center gap-2 py-10 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Cargando dotación…</div>
      ) : (
        <>
          {(vista === 'distribucion' || vista === 'unidades') && !items.length && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600">
              Aún no hay Dotación completa cargada.
              <div className="mt-1 text-xs text-slate-500">Sube el reporte de Dotación del SIRH (todas las plantas) en la pestaña <b>Archivos</b>. {centros.length ? '' : 'También necesitas la lista de centros de costo.'}</div>
              <button onClick={() => setVista('archivos')} className="mt-3 text-xs font-medium text-[#4C7C74] hover:underline">Ir a Archivos</button>
            </div>
          )}
          {vista === 'distribucion' && items.length > 0 && (
            <VistaDistribucion items={items} centros={centros} centroPorId={centroPorId} onCambio={recargar} setAviso={setAviso} />
          )}
          {vista === 'unidades' && items.length > 0 && (
            <VistaUnidades unidades={datos.unidades} centros={centros} onCambio={recargar} setAviso={setAviso} />
          )}
          {vista === 'centros' && (
            <VistaCentros centros={centros} onCambio={recargar} setAviso={setAviso} subiendo={subiendo} onImportar={(f) => subir('centros', subirCentrosCosto, f).then((r) => r && setAviso({ texto: `Centros de costo: ${r.creados} creados, ${r.actualizados} actualizados.` }))} />
          )}
          {vista === 'archivos' && (
            <VistaArchivos
              estado={estado}
              subiendo={subiendo}
              onDotacion={async (f) => {
                setSubiendo('dotacion'); setAviso(null);
                try {
                  const c = await subirCostosDotacion(f);
                  setEstado((e) => ({ ...(e || {}), carga: c }));
                } catch (err) {
                  setAviso({ tipo: 'error', texto: mensajeError(err) });
                } finally {
                  setSubiendo('');
                }
              }}
              onCentros={(f) => subir('centros', subirCentrosCosto, f).then((r) => r && setAviso({ texto: `Centros de costo: ${r.creados} creados, ${r.actualizados} actualizados.` }))}
              onOtro={(f, desc) => subir('otro', subirArchivoCosto, f, desc).then((r) => r && setAviso({ texto: `Archivo "${r.nombre}" guardado.` }))}
              onEliminar={async (a) => { if (!window.confirm(`¿Eliminar "${a.nombre}"?`)) return; try { await eliminarArchivoCosto(a.id); await recargar(); } catch (err) { setAviso({ tipo: 'error', texto: mensajeError(err) }); } }}
              setAviso={setAviso}
            />
          )}
        </>
      )}
    </div>
  );
}

function VistaDistribucion({ items, centros, centroPorId, onCambio, setAviso }) {
  const [busqueda, setBusqueda] = useState('');
  const [planta, setPlanta] = useState('');
  const [unidad, setUnidad] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [centroFiltro, setCentroFiltro] = useState('');
  const [pagina, setPagina] = useState(0);
  const [seleccion, setSeleccion] = useState(new Set());
  const [dialogo, setDialogo] = useState(null);

  const plantas = useMemo(() => [...new Set(items.map((i) => i.planta))].sort(), [items]);
  const unidades = useMemo(() => [...new Set(items.map((i) => i.unidad || ''))].sort((a, b) => a.localeCompare(b, 'es')), [items]);
  const filtrados = useMemo(() => {
    const q = sinTildes(busqueda.trim());
    const qRut = busqueda.replace(/[^0-9]/g, '');
    return items.filter((i) => (!planta || i.planta === planta)
      && (!unidad || (i.unidad || '') === unidad)
      && (!filtroEstado || (filtroEstado === 'sin' ? !i.origen : i.origen === filtroEstado))
      && (!centroFiltro || i.distribucion.some((d) => d.centroId === centroFiltro))
      && (!q || sinTildes(`${i.nombre} ${i.cargo || ''} ${i.funcion || ''}`).includes(q) || (qRut.length >= 4 && String(i.rut).includes(qRut))));
  }, [items, busqueda, planta, unidad, filtroEstado, centroFiltro]);
  useEffect(() => { setPagina(0); }, [busqueda, planta, unidad, filtroEstado, centroFiltro]);
  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const visibles = filtrados.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);
  const seleccionados = items.filter((i) => seleccion.has(i.clave));
  const todosVisiblesMarcados = visibles.length > 0 && visibles.every((i) => seleccion.has(i.clave));

  function alternar(clave) {
    const s = new Set(seleccion);
    if (s.has(clave)) s.delete(clave); else s.add(clave);
    setSeleccion(s);
  }
  async function guardar(claves, itemsDist) {
    await guardarDistribucionCosto(claves, itemsDist);
    setDialogo(null);
    setSeleccion(new Set());
    setAviso({ texto: itemsDist.length ? `Distribución guardada en ${claves.length} contrato(s).` : `Se quitó la distribución propia de ${claves.length} contrato(s).` });
    await onCambio();
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={13} className="absolute left-2 top-2 text-slate-400" />
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Nombre, RUT o cargo…" className="w-52 rounded-lg border border-slate-300 py-1.5 pl-7 pr-2 text-xs" />
        </div>
        <select value={planta} onChange={(e) => setPlanta(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
          <option value="">Todas las plantas</option>
          {plantas.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select value={unidad} onChange={(e) => setUnidad(e.target.value)} className="max-w-[220px] rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
          <option value="">Todas las unidades</option>
          {unidades.map((u) => <option key={u} value={u}>{u || '(sin unidad)'}</option>)}
        </select>
        <select value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs">
          <option value="">Todos</option>
          <option value="sin">Sin distribuir</option>
          <option value="unidad">Por regla de la unidad</option>
          <option value="manual">Con distribución propia</option>
        </select>
        <SelectorCentro centros={centros} valor={centroFiltro} onCambiar={(v) => setCentroFiltro(v || '')} vacio="Cualquier centro" className="max-w-[220px]" />
        <span className="ml-auto text-xs text-slate-500">{filtrados.length.toLocaleString('es-CL')} contratos · {fmtHoras(filtrados.reduce((s, i) => s + (i.horas || 0), 0))} h</span>
      </div>

      {seleccion.size > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#4C7C74]/30 bg-[#EBF5F2] px-3 py-2 text-xs">
          <b>{seleccion.size} seleccionados</b>
          <button onClick={() => setDialogo(seleccionados)} disabled={!centros.length} style={{ background: VERDE }} className="rounded-lg px-3 py-1 font-medium text-white disabled:opacity-50">Distribuir…</button>
          <button onClick={() => setSeleccion(new Set(filtrados.map((i) => i.clave)))} className="text-[#4C7C74] hover:underline">Seleccionar los {filtrados.length} filtrados</button>
          <button onClick={() => setSeleccion(new Set())} className="ml-auto text-slate-500 hover:underline">Limpiar selección</button>
        </div>
      )}
      {!centros.length && <div className="mb-2 text-xs text-[#B45309]">Primero crea o importa los centros de costo (pestaña “Centros de costo”).</div>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="w-8 px-2 py-2"><input type="checkbox" checked={todosVisiblesMarcados} onChange={() => { const s = new Set(seleccion); visibles.forEach((i) => (todosVisiblesMarcados ? s.delete(i.clave) : s.add(i.clave))); setSeleccion(s); }} /></th>
              <th className="px-2 py-2 text-left font-medium">Funcionario</th>
              <th className="px-2 py-2 text-left font-medium">Planta / ley</th>
              <th className="px-2 py-2 text-right font-medium">Horas</th>
              <th className="px-2 py-2 text-left font-medium">Unidad / cargo</th>
              <th className="px-2 py-2 text-left font-medium">Centro(s) de costo</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {visibles.map((i) => (
              <tr key={i.clave} className={`border-t border-slate-100 ${seleccion.has(i.clave) ? 'bg-[#F4FAF8]' : ''}`}>
                <td className="px-2 py-1.5 text-center"><input type="checkbox" checked={seleccion.has(i.clave)} onChange={() => alternar(i.clave)} /></td>
                <td className="px-2 py-1.5">
                  <div className="font-medium text-slate-700">{i.nombre}</div>
                  <div className="text-[10px] text-slate-400">{rutTexto(i)}{i.correlativo ? ` · correl. ${i.correlativo}` : ''}</div>
                </td>
                <td className="px-2 py-1.5">
                  <div className="text-slate-600">{i.planta}</div>
                  <div className="text-[10px] text-slate-400">{i.ley}{i.calidad ? ` · ${i.calidad}` : ''}</div>
                </td>
                <td className="px-2 py-1.5 text-right font-medium text-slate-700">{fmtHoras(i.horas)}</td>
                <td className="max-w-[240px] px-2 py-1.5">
                  <div className="truncate text-slate-600" title={i.unidad || ''}>{i.unidad || '—'}</div>
                  <div className="truncate text-[10px] text-slate-400" title={i.cargo || ''}>{i.cargo || ''}</div>
                </td>
                <td className="px-2 py-1.5"><ChipsDistribucion item={i} centroPorId={centroPorId} /></td>
                <td className="px-2 py-1.5 text-right">
                  <button onClick={() => setDialogo([i])} disabled={!centros.length} className="whitespace-nowrap text-[11px] font-medium text-[#4C7C74] hover:underline disabled:opacity-40">Distribuir</button>
                </td>
              </tr>
            ))}
            {!visibles.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No hay contratos con esos filtros.</td></tr>}
          </tbody>
        </table>
      </div>
      {paginas > 1 && (
        <div className="mt-2 flex items-center justify-end gap-2 text-xs text-slate-500">
          <button onClick={() => setPagina(Math.max(0, pagina - 1))} disabled={pagina === 0} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Anterior</button>
          Página {pagina + 1} de {paginas}
          <button onClick={() => setPagina(Math.min(paginas - 1, pagina + 1))} disabled={pagina >= paginas - 1} className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40">Siguiente</button>
        </div>
      )}
      {dialogo && <DistribuirDialog items={dialogo} centros={centros} onGuardar={guardar} onCerrar={() => setDialogo(null)} />}
    </div>
  );
}

function VistaUnidades({ unidades, centros, onCambio, setAviso }) {
  const [guardando, setGuardando] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [soloSin, setSoloSin] = useState(false);
  const lista = unidades.filter((u) => (!busqueda || sinTildes(u.unidad).includes(sinTildes(busqueda))) && (!soloSin || !u.centroId));
  async function asignar(u, centroId) {
    setGuardando(u.unidad);
    try {
      await guardarReglaUnidadCosto(u.unidad, centroId);
      await onCambio();
    } catch (err) {
      setAviso({ tipo: 'error', texto: mensajeError(err) });
    } finally {
      setGuardando('');
    }
  }
  return (
    <div>
      <p className="mb-2 text-xs text-slate-500">El centro de una unidad se aplica al 100% a todos sus contratos, salvo a los que tengan una distribución propia (que se respeta).</p>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search size={13} className="absolute left-2 top-2 text-slate-400" />
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar unidad…" className="w-56 rounded-lg border border-slate-300 py-1.5 pl-7 pr-2 text-xs" />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={soloSin} onChange={(e) => setSoloSin(e.target.checked)} /> Solo unidades sin centro</label>
        <span className="ml-auto text-xs text-slate-500">{unidades.filter((u) => u.centroId).length} de {unidades.length} unidades con centro</span>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Unidad (Dotación)</th>
              <th className="px-2 py-2 text-right font-medium">Contratos</th>
              <th className="px-2 py-2 text-right font-medium">Horas</th>
              <th className="px-2 py-2 text-right font-medium">Sin distribuir</th>
              <th className="px-2 py-2 text-right font-medium" title="Contratos con distribución propia (no usan el centro de la unidad)">Propia</th>
              <th className="px-3 py-2 text-left font-medium">Centro de costo de la unidad</th>
            </tr>
          </thead>
          <tbody>
            {lista.map((u) => (
              <tr key={u.unidad} className="border-t border-slate-100">
                <td className="px-3 py-1.5 text-slate-700">{u.unidad || '(sin unidad)'}</td>
                <td className="px-2 py-1.5 text-right">{u.contratos}</td>
                <td className="px-2 py-1.5 text-right">{fmtHoras(u.horas)}</td>
                <td className={`px-2 py-1.5 text-right ${u.sinDistribuir ? 'font-semibold text-[#B45309]' : 'text-slate-400'}`}>{u.sinDistribuir}</td>
                <td className="px-2 py-1.5 text-right text-slate-500">{u.manuales || ''}</td>
                <td className="px-3 py-1.5">
                  <div className="flex items-center gap-2">
                    <SelectorCentro centros={centros} valor={u.centroId} onCambiar={(v) => asignar(u, v)} vacio={centros.length ? 'Sin centro' : 'Primero crea centros de costo'} className="w-72" />
                    {guardando === u.unidad && <Loader2 size={13} className="animate-spin text-slate-400" />}
                  </div>
                </td>
              </tr>
            ))}
            {!lista.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">No hay unidades con ese filtro.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function VistaCentros({ centros, onCambio, setAviso, subiendo, onImportar }) {
  const [codigo, setCodigo] = useState('');
  const [nombre, setNombre] = useState('');
  const [editando, setEditando] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  async function accion(fn, okTexto) {
    try { const r = await fn(); await onCambio(); if (okTexto) setAviso({ texto: typeof okTexto === 'function' ? okTexto(r) : okTexto }); return true; } catch (err) { setAviso({ tipo: 'error', texto: mensajeError(err) }); return false; }
  }
  const lista = centros.filter((c) => !busqueda || sinTildes(`${c.codigo} ${c.nombre}`).includes(sinTildes(busqueda)));
  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <div className="space-y-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-2 text-xs font-semibold text-slate-700">Nuevo centro de costo</div>
          <input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="Código (ej. 101)" className="mb-1.5 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs" />
          <input value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Nombre (ej. Pabellón Central)" className="mb-2 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs" />
          <button
            onClick={async () => { if (await accion(() => crearCentroCosto(codigo.trim(), nombre.trim()), 'Centro de costo creado.')) { setCodigo(''); setNombre(''); } }}
            disabled={!codigo.trim() || !nombre.trim()}
            style={{ background: VERDE }}
            className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            <Plus size={13} /> Crear
          </button>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-1 text-xs font-semibold text-slate-700">Importar desde Excel</div>
          <p className="mb-2 text-[11px] text-slate-500">Primera hoja con una columna de <b>código</b> y otra de <b>nombre</b> (o “centro de costo”/“descripción”). Los existentes se actualizan por código.</p>
          <BotonArchivo etiqueta="Subir lista de centros" onArchivo={onImportar} cargando={subiendo === 'centros'} />
        </div>
      </div>
      <div>
        <div className="mb-2 flex items-center gap-2">
          <div className="relative">
            <Search size={13} className="absolute left-2 top-2 text-slate-400" />
            <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="Buscar centro…" className="w-56 rounded-lg border border-slate-300 py-1.5 pl-7 pr-2 text-xs" />
          </div>
          <span className="ml-auto text-xs text-slate-500">{centros.filter((c) => c.activo).length} activos de {centros.length}</span>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Código</th>
                <th className="px-2 py-2 text-left font-medium">Nombre</th>
                <th className="px-2 py-2 text-left font-medium">Estado</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {lista.map((c) => (
                <tr key={c.id} className={`border-t border-slate-100 ${c.activo ? '' : 'text-slate-400'}`}>
                  {editando?.id === c.id ? (
                    <>
                      <td className="px-3 py-1"><input value={editando.codigo} onChange={(e) => setEditando({ ...editando, codigo: e.target.value })} className="w-24 rounded border border-slate-300 px-1.5 py-1 text-xs" /></td>
                      <td className="px-2 py-1"><input value={editando.nombre} onChange={(e) => setEditando({ ...editando, nombre: e.target.value })} className="w-full rounded border border-slate-300 px-1.5 py-1 text-xs" /></td>
                      <td />
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        <button onClick={async () => { if (await accion(() => actualizarCentroCosto(c.id, { codigo: editando.codigo.trim(), nombre: editando.nombre.trim() }))) setEditando(null); }} className="mr-2 text-[11px] font-medium text-[#4C7C74] hover:underline">Guardar</button>
                        <button onClick={() => setEditando(null)} className="text-[11px] text-slate-500">Cancelar</button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-3 py-1.5 font-semibold">{c.codigo}</td>
                      <td className="px-2 py-1.5">{c.nombre}</td>
                      <td className="px-2 py-1.5">
                        <button onClick={() => accion(() => actualizarCentroCosto(c.id, { activo: !c.activo }))} className={`rounded-full px-2 py-0.5 text-[10px] ${c.activo ? 'bg-[#EBF5F2] text-[#2F5D55]' : 'bg-slate-100 text-slate-500'}`}>{c.activo ? 'Activo' : 'Inactivo'}</button>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <button onClick={() => setEditando({ id: c.id, codigo: c.codigo, nombre: c.nombre })} className="mr-3 text-[11px] text-[#4C7C74] hover:underline">Editar</button>
                        <button
                          onClick={() => { if (window.confirm(`¿Eliminar el centro ${c.codigo} · ${c.nombre}? Si está en uso solo se desactivará.`)) accion(() => eliminarCentroCosto(c.id), (r) => (r?.desactivado ? `El centro está en uso (${r.enUso} asignaciones): se desactivó en vez de eliminarse.` : 'Centro de costo eliminado.')); }}
                          className="text-slate-400 hover:text-red-600"
                          title="Eliminar"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
              {!lista.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-slate-400">{centros.length ? 'Ningún centro coincide.' : 'Aún no hay centros de costo: créalos o impórtalos desde Excel.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function VistaArchivos({ estado, subiendo, onDotacion, onCentros, onOtro, onEliminar, setAviso }) {
  const [descripcion, setDescripcion] = useState('');
  const archivos = estado?.archivos || [];
  const TIPOS = { DOTACION: 'Dotación completa', CENTROS: 'Centros de costo', OTRO: 'Otro insumo' };
  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs font-semibold text-slate-700">1. Dotación completa</div>
          <p className="my-1.5 text-[11px] text-slate-500">Reporte de Dotación del SIRH con <b>todas las plantas</b> (directivos, profesionales, técnicos, administrativos, auxiliares). Reemplaza la carga anterior; las distribuciones se conservan por RUT + correlativo + ley.</p>
          <div className="mb-2 text-[11px] text-slate-600">
            {estado?.dotacion?.contratos ? <>Cargada: <b>{estado.dotacion.contratos.toLocaleString('es-CL')}</b> contratos · {fmtFecha(estado.dotacion.fecha)}</> : <span className="text-[#B45309]">Sin cargar</span>}
          </div>
          {estado?.carga?.estado === 'cargando' ? (
            <div className="text-[11px] text-slate-600">
              Cargando “{estado.carga.archivo}”: {estado.carga.avance.toLocaleString('es-CL')} de {estado.carga.total.toLocaleString('es-CL')} contratos…
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-[#4C7C74] transition-all" style={{ width: `${Math.round((estado.carga.avance / Math.max(estado.carga.total, 1)) * 100)}%` }} /></div>
              <div className="mt-1 text-[10px] text-slate-400">Puede tardar varios minutos con la red lenta. Puedes seguir usando el sistema; la Dotación anterior sigue vigente hasta que termine.</div>
            </div>
          ) : (
            <BotonArchivo etiqueta="Subir Dotación" onArchivo={onDotacion} cargando={subiendo === 'dotacion'} primario />
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs font-semibold text-slate-700">2. Centros de costo</div>
          <p className="my-1.5 text-[11px] text-slate-500">Excel con código y nombre de cada centro. También se pueden crear a mano en la pestaña “Centros de costo”.</p>
          <div className="mb-2 text-[11px] text-slate-600">{estado?.centros ? <><b>{estado.centros}</b> centros registrados</> : <span className="text-[#B45309]">Sin centros</span>}</div>
          <BotonArchivo etiqueta="Subir centros" onArchivo={onCentros} cargando={subiendo === 'centros'} />
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-xs font-semibold text-slate-700">3. Otros insumos</div>
          <p className="my-1.5 text-[11px] text-slate-500">Cualquier otro archivo para costos (remuneraciones, horas extra, etc.). Se guarda tal cual para procesarlo cuando se defina su formato.</p>
          <input value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder="Descripción (ej. Remuneraciones noviembre)" className="mb-2 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs" />
          <BotonArchivo etiqueta="Subir archivo" accept="*" onArchivo={(f) => { onOtro(f, descripcion); setDescripcion(''); }} cargando={subiendo === 'otro'} />
        </div>
      </div>

      <div>
        <div className="mb-2 text-xs font-semibold text-slate-700">Archivos cargados</div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Tipo</th>
                <th className="px-2 py-2 text-left font-medium">Archivo</th>
                <th className="px-2 py-2 text-left font-medium">Detalle</th>
                <th className="px-2 py-2 text-left font-medium">Cargado</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {archivos.map((a) => (
                <tr key={a.id} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-3 py-1.5">{TIPOS[a.tipo] || a.tipo}</td>
                  <td className="px-2 py-1.5"><div className="text-slate-700">{a.nombre}</div><div className="text-[10px] text-slate-400">{fmtTamano(a.tamano)}</div></td>
                  <td className="max-w-[320px] px-2 py-1.5 text-slate-500">{a.descripcion || a.resumen || '—'}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{fmtFecha(a.createdAt)}{a.cargadoPor ? <div className="text-[10px] text-slate-400">{a.cargadoPor}</div> : null}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    {a.conArchivo && <button onClick={async () => { try { await descargarArchivoCosto(a.id, a.nombre); } catch (err) { setAviso({ tipo: 'error', texto: mensajeError(err) }); } }} className="mr-3 text-slate-500 hover:text-[#4C7C74]" title="Descargar"><Download size={13} /></button>}
                    {a.tipo === 'OTRO' && <button onClick={() => onEliminar(a)} className="text-slate-400 hover:text-red-600" title="Eliminar"><Trash2 size={13} /></button>}
                  </td>
                </tr>
              ))}
              {!archivos.length && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">Aún no se han cargado archivos.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
