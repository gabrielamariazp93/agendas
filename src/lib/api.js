const API_BASE = import.meta.env.VITE_API_URL || '/api';
const TOKEN_KEY = 'agenda_app_token';

function buildQuery(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    search.set(key, String(value));
  });
  const query = search.toString();
  return query ? `?${query}` : '';
}

async function request(path, options = {}) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  if (!response.ok) {
    const message = await response.text();
    const error = new Error(message || `Request failed: ${response.status}`);
    error.status = response.status; // 401 = sin sesión; 502/503/504 = servidor o base sin conexión
    throw error;
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

// Copia HTML de la agenda para trabajar sin conexión (se descarga como archivo).
export async function descargarAgendaOffline(externalId) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}/agendas/${encodeURIComponent(externalId)}/offline`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    const error = new Error((await response.text()) || `Request failed: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const disposition = response.headers.get('Content-Disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  return { blob: await response.blob(), nombre: m ? decodeURIComponent(m[1]) : 'agenda-sin-conexion.html' };
}

// Carga el trabajo hecho en la copia sin conexión (reemplaza profesionales y bloques).
// contenido = { html } (la misma página que guardó el equipo) o { archivo } (.json antiguo).
export async function cargarTrabajoOffline(externalId, contenido, forzar = false) {
  return request(`/agendas/${encodeURIComponent(externalId)}/offline`, {
    method: 'POST',
    body: JSON.stringify({ ...contenido, forzar }),
  });
}

export async function fetchHealth() {
  return request('/health');
}

export function getAuthToken() {
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token) {
  if (!token) {
    window.localStorage.removeItem(TOKEN_KEY);
    return;
  }
  window.localStorage.setItem(TOKEN_KEY, token);
}

export async function login(email, password) {
  const data = await request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function demoLogin(role) {
  const data = await request('/auth/demo-login', {
    method: 'POST',
    body: JSON.stringify({ role }),
  });
  setAuthToken(data.token);
  return data;
}

export async function fetchMe() {
  return request('/auth/me');
}

export async function logout() {
  const result = await request('/auth/logout', { method: 'POST' });
  setAuthToken(null);
  return result;
}

export async function fetchAgendas() {
  return request('/agendas');
}

export async function fetchAgenda(externalId) {
  return request(`/agendas/${externalId}`);
}

export async function fetchBootstrap() {
  return request('/bootstrap');
}

export async function fetchServices() {
  const data = await fetchBootstrap();
  return data.services;
}

export async function fetchNotifications() {
  return request('/notifications');
}

export async function createAgenda(payload) {
  return request('/agendas', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateAgenda(externalId, payload) {
  return request(`/agendas/${externalId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function updateAgendaFields(externalId, payload) {
  return request(`/agendas/${externalId}/fields`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteAgenda(externalId) {
  return request(`/agendas/${externalId}`, {
    method: 'DELETE',
  });
}

export async function confirmDraft(externalId) {
  return request(`/agendas/${externalId}/actions/confirm-draft`, {
    method: 'POST',
  });
}

export async function transitionAgenda(externalId, targetStatus, comment) {
  return request(`/agendas/${externalId}/actions/transition`, {
    method: 'POST',
    body: JSON.stringify({ targetStatus, comment }),
  });
}

export async function extendAgendaVigencia(externalId, vigenciaHasta) {
  return request(`/agendas/${externalId}/actions/extend-vigencia`, {
    method: 'POST',
    body: JSON.stringify({ vigenciaHasta }),
  });
}

export async function createProfessional(externalId, payload) {
  return request(`/agendas/${externalId}/professionals`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateProfessional(externalId, professionalId, payload) {
  return request(`/agendas/${externalId}/professionals/${professionalId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteProfessional(externalId, professionalId) {
  return request(`/agendas/${externalId}/professionals/${professionalId}`, {
    method: 'DELETE',
  });
}

export async function createBlock(externalId, payload) {
  return request(`/agendas/${externalId}/blocks`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateBlock(externalId, blockId, payload) {
  return request(`/agendas/${externalId}/blocks/${blockId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteBlock(externalId, blockId) {
  return request(`/agendas/${externalId}/blocks/${blockId}`, {
    method: 'DELETE',
  });
}

export async function fetchUsers() {
  return request('/users');
}

export async function createUser(payload) {
  return request('/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateUser(id, payload) {
  return request(`/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function fetchCatalogActivities(params) {
  return request(`/catalog/activities${buildQuery(params)}`);
}

export async function fetchCatalogProcesses(params) {
  return request(`/catalog/processes${buildQuery(params)}`);
}

export async function fetchCatalogProfessions() {
  return request('/catalog/professions');
}

export async function fetchReferencePerformance(params) {
  return request(`/catalog/reference-performance${buildQuery(params)}`);
}

export async function fetchShiftRoster(serviceId, from, to) {
  return request(`/services/${serviceId}/shift-roster${buildQuery({ from, to })}`);
}

export async function createShiftRotation(serviceId, payload) {
  return request(`/services/${serviceId}/shift-rotations`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateShiftRotation(serviceId, rotationId, payload) {
  return request(`/services/${serviceId}/shift-rotations/${rotationId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteShiftRotation(serviceId, rotationId) {
  return request(`/services/${serviceId}/shift-rotations/${rotationId}`, {
    method: 'DELETE',
  });
}

export async function createShiftOverride(serviceId, rotationId, payload) {
  return request(`/services/${serviceId}/shift-rotations/${rotationId}/overrides`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function deleteShiftOverride(serviceId, rotationId, overrideId) {
  return request(`/services/${serviceId}/shift-rotations/${rotationId}/overrides/${overrideId}`, {
    method: 'DELETE',
  });
}

export async function uploadHrDotacion(file, dispositivo) {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  // No se fija Content-Type a mano: el navegador arma el boundary de multipart solo si se lo
  // dejamos, por eso esto no pasa por request() (que siempre fuerza application/json).
  const response = await fetch(`${API_BASE}/hr/import${buildQuery({ dispositivo, modificado: file.lastModified })}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }
  return response.json();
}

// Descarga el Excel del resumen de programación en formato ministerial.
export async function downloadResumenMinisterial({ periodo, servicios, dispositivo }) {
  const token = getAuthToken();
  const query = buildQuery({ periodo, dispositivo, servicios: servicios?.length ? servicios.join('|') : '' });
  const response = await fetch(`${API_BASE}/reports/resumen-ministerial${query}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }
  const disposition = response.headers.get('Content-Disposition') || '';
  const nombre = /filename="([^"]+)"/.exec(disposition)?.[1] || `Resumen_programacion_${periodo}.xlsx`;
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Sube la planilla Minsal original (PM y PNM) y descarga la misma planilla con la programación del
// periodo escrita en sus hojas de ingreso. Devuelve los avisos del servidor (filas, sin RUT).
export async function llenarPlanillaMinsal({ periodo, file }) {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`${API_BASE}/reports/planilla-minsal${buildQuery({ periodo })}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!response.ok) {
    let mensaje = '';
    try { mensaje = (await response.json()).error; } catch { /* sin cuerpo JSON */ }
    throw new Error(mensaje || `No se pudo llenar la planilla (${response.status}).`);
  }
  const disposition = response.headers.get('Content-Disposition') || '';
  const nombre = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] || '') || `Planilla_programacion_${periodo}.xlsx`;
  let avisos = null;
  try { avisos = JSON.parse(decodeURIComponent(response.headers.get('X-Avisos') || '')); } catch { avisos = null; }
  const url = URL.createObjectURL(await response.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return avisos;
}

// Resumen Programación calculado en el sistema con las fórmulas de la planilla Minsal.
// desde: el "actualizado" que ya tiene la pantalla; si no hay nada más nuevo responde { sinCambios: true }.
export async function fetchResumenPlanilla({ periodo, dispositivo, detalle = false, desde = '' }) {
  return request(`/reports/resumen-planilla${buildQuery({ periodo, dispositivo, detalle: detalle ? 1 : '', desde })}`);
}

export async function fetchHrSummary(params) {
  return request(`/hr/summary${buildQuery(params)}`);
}

// tipo: 'DIRECTIVO' (gestión organizacional) o 'NO_CLINICO' (área no clínica, actividades administrativas).
export async function marcarDirectivo(rut, cargo, tipo = 'DIRECTIVO') {
  return request(`/hr/directivos/${encodeURIComponent(rut)}`, { method: 'PUT', body: JSON.stringify({ cargo, tipo }) });
}

export async function quitarDirectivo(rut) {
  return request(`/hr/directivos/${encodeURIComponent(rut)}`, { method: 'DELETE' });
}

// Liberado de guardia: conserva su contrato Ley 15.076 pero es diurno (esas horas son jornada).
export async function marcarLiberadoGuardia(rut, liberado) {
  return request(`/hr/liberados-guardia/${encodeURIComponent(rut)}`, { method: liberado ? 'PUT' : 'DELETE' });
}

export const vincularRutProfesional = (externalId, professionalId, datos) => request(`/agendas/${encodeURIComponent(externalId)}/professionals/${encodeURIComponent(professionalId)}/rut`, { method: 'PUT', body: JSON.stringify(datos) });
export const guardarEspecialidadesProfesional = (externalId, professionalId, datos) => request(`/agendas/${encodeURIComponent(externalId)}/professionals/${encodeURIComponent(professionalId)}/especialidades`, { method: 'PUT', body: JSON.stringify(datos) });
export const guardarRotacionProfesional = (externalId, professionalId, rotacion) => request(`/agendas/${encodeURIComponent(externalId)}/professionals/${encodeURIComponent(professionalId)}/rotacion`, { method: 'PUT', body: JSON.stringify({ rotacion }) });
export const guardarEspecialidadBloque = (externalId, blockId, especialidad) => request(`/agendas/${encodeURIComponent(externalId)}/blocks/${encodeURIComponent(blockId)}/especialidad`, { method: 'PUT', body: JSON.stringify({ especialidad }) });
export const fetchVinculosPorNombre = (periodo) => request(`/hr/vincular-por-nombre${buildQuery({ periodo })}`);
export const guardarVinculosPorNombre = (asignaciones) => request('/hr/vincular-por-nombre', { method: 'POST', body: JSON.stringify({ asignaciones }) });

export async function fetchHrPersonas(q, planta) {
  return request(`/hr/personas${buildQuery({ q, planta })}`);
}

export async function uploadPabellonPlan(file) {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  const response = await fetch(`${API_BASE}/pabellon/import`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }
  return response.json();
}

export async function fetchPabellonSummary(params) {
  return request(`/pabellon/summary${buildQuery(params)}`);
}

export async function fetchPabellonCapacidad(servicio) {
  return request(`/pabellon/capacidad${buildQuery({ servicio })}`);
}

export async function fetchCatalogSpecialties(profession) {
  return request(`/catalog/specialties${buildQuery({ profession })}`);
}

function buildAgendaImportForm(file, campos) {
  const form = new FormData();
  form.append('file', file);
  Object.entries(campos || {}).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') form.append(key, value);
  });
  return form;
}

async function postAgendaImportForm(path, file, campos) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: buildAgendaImportForm(file, campos),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body?.error || `Request failed: ${response.status}`);
    error.details = body;
    throw error;
  }
  return body;
}

export async function previewAgendaExcel(file, campos) {
  return postAgendaImportForm('/agendas/import-excel/preview', file, campos);
}

export async function applyAgendaExcel(file, campos) {
  return postAgendaImportForm('/agendas/import-excel/apply', file, campos);
}

// ---- RRHH Costos (Dotación completa → centros de costo) ----
async function subirArchivoCostos(path, file, campos = {}) {
  const token = getAuthToken();
  const form = new FormData();
  form.append('file', file);
  Object.entries(campos).forEach(([k, v]) => { if (v != null && v !== '') form.append(k, v); });
  const response = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }
  return response.json();
}

async function descargarCostos(path, nombrePorDefecto) {
  const token = getAuthToken();
  const response = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error((await response.text()) || `Request failed: ${response.status}`);
  const blob = await response.blob();
  const cd = response.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/) || cd.match(/filename="([^"]+)"/);
  const nombre = m ? decodeURIComponent(m[1]) : nombrePorDefecto;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const fetchCostosEstado = () => request('/costos/estado');
export const fetchCostosDotacion = (todos = false) => request(`/costos/dotacion${buildQuery({ todos: todos ? 1 : '' })}`);
export const subirCostosDotacion = (file) => subirArchivoCostos('/costos/dotacion', file);
export const subirCentrosCosto = (file) => subirArchivoCostos('/costos/centros/importar', file);
export const subirArchivoCosto = (file, descripcion) => subirArchivoCostos('/costos/archivos', file, { descripcion });
export const crearCentroCosto = (codigo, nombre) => request('/costos/centros', { method: 'POST', body: JSON.stringify({ codigo, nombre }) });
export const actualizarCentroCosto = (id, datos) => request(`/costos/centros/${id}`, { method: 'PUT', body: JSON.stringify(datos) });
export const eliminarCentroCosto = (id) => request(`/costos/centros/${id}`, { method: 'DELETE' });
export const guardarDistribucionCosto = (claves, items) => request('/costos/distribucion', { method: 'PUT', body: JSON.stringify({ claves, items }) });
export const guardarReglaUnidadCosto = (unidad, centroId) => request('/costos/reglas', { method: 'PUT', body: JSON.stringify({ unidad, centroId }) });
export const eliminarArchivoCosto = (id) => request(`/costos/archivos/${id}`, { method: 'DELETE' });
export const descargarArchivoCosto = (id, nombre) => descargarCostos(`/costos/archivos/${id}`, nombre);
export const exportarDistribucionCostos = () => descargarCostos('/costos/exportar', 'Distribucion_centros_costo.xlsx');

// Proyección de producción de una agenda (misma lógica de la planilla Minsal), por profesional y actividad.
export async function fetchProyeccionAgenda({ periodo, servicio }) {
  return request(`/reports/proyeccion-agenda${buildQuery({ periodo, servicio })}`);
}
