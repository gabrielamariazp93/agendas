// Metas de cumplimiento de CNE (% de consultas nuevas sobre nuevas + controles) por especialidad,
// según los grupos de exigencia ministeriales. Los nombres del catálogo de las agendas se cruzan
// normalizados (sin tildes, sin "ADULTO", sin el texto entre paréntesis).
const GRUPOS_CNE = [
  { grupo: 1, meta: 0.20, especialidades: ['GINECOLOGÍA ONCOLÓGICA', 'HEMATOLOGÍA', 'INFECTOLOGÍA', 'MASTOLOGÍA', 'MEDICINA DEL ADOLESCENTE', 'MEDICINA DEL DEPORTE', 'MEDICINA MATERNO INFANTIL', 'MEDICINA PALIATIVA Y DE MANEJO DEL DOLOR', 'MEDICINA REPRODUCTIVA E INFERTILIDAD', 'NEURORRADIOLOGIA', 'PSIQUIATRÍA ADULTO', 'PSIQUIATRÍA PEDIÁTRICA Y DE LA ADOLESCENCIA'] },
  { grupo: 2, meta: 0.25, especialidades: ['DIABETOLOGÍA', 'ENDOCRINOLOGÍA ADULTO', 'ENDOCRINOLOGÍA PEDIÁTRICA', 'ENFERMEDAD RESPIRATORIA PEDIÁTRICA (BRONCOPULMONAR INFANTIL)', 'INMUNOLOGÍA', 'NEFROLOGÍA ADULTO', 'NEFROLOGÍA PEDIÁTRICA', 'ONCOLOGÍA MÉDICA', 'RADIOTERAPIA ONCOLÓGICA', 'REUMATOLOGÍA'] },
  { grupo: 3, meta: 0.33, especialidades: ['CIRUGÍA DE CABEZA, CUELLO Y MAXILOFACIAL', 'CIRUGÍA PLÁSTICA Y REPARADORA', 'ENFERMEDAD RESPIRATORIA DE ADULTO (BRONCOPULMONAR)', 'GASTROENTEROLOGÍA PEDIÁTRICA', 'MEDICINA FAMILIAR', 'MEDICINA FÍSICA Y REHABILITACIÓN', 'NEONATOLOGÍA', 'NEUROLOGÍA ADULTO', 'NEUROLOGÍA PEDIÁTRICA', 'NUTRICIÓN CLÍNICA', 'PEDIATRÍA'] },
  { grupo: 4, meta: 0.40, especialidades: ['CARDIOLOGÍA', 'CIRUGÍA CARDIOVASCULAR', 'CIRUGÍA PEDIÁTRICA', 'CIRUGÍA TÓRAX', 'GASTROENTEROLOGÍA ADULTO', 'GERIATRÍA', 'MEDICINA INTERNA', 'NEUROCIRUGÍA', 'OBSTETRICIA Y GINECOLOGÍA', 'TRAUMATOLOGÍA Y ORTOPEDIA', 'UROLOGÍA'] },
  { grupo: 5, meta: 0.45, especialidades: ['CIRUGÍA DIGESTIVA (ALTA)', 'CIRUGÍA GENERAL', 'CIRUGÍA VASCULAR PERIFÉRICA', 'COLOPROCTOLOGÍA (CIRUGÍA DIGESTIVA BAJA)', 'DERMATOLOGÍA', 'GENÉTICA CLÍNICA', 'OFTALMOLOGÍA', 'OTORRINOLARINGOLOGÍA'] },
  { grupo: 6, meta: 0.75, especialidades: ['ANESTESIOLOGÍA'] },
];

// Nombres del catálogo que no calzan solo normalizando.
const ALIAS = {
  'MEDICINA PALIATIVA': 'MEDICINA PALIATIVA Y DE MANEJO DEL DOLOR',
  GINECOLOGIA: 'OBSTETRICIA Y GINECOLOGIA',
  OBSTETRICIA: 'OBSTETRICIA Y GINECOLOGIA',
  // Pediátricas que la lista no nombra: misma meta que su par adulto.
  'CARDIOLOGIA PEDIATRICA': 'CARDIOLOGIA',
  'REUMATOLOGIA PEDIATRICA': 'REUMATOLOGIA',
  'NUTRIOLOGO PEDIATRICO': 'NUTRICION CLINICA',
};

const normalizar = (texto) => String(texto || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toUpperCase()
  .replace(/\(.*?\)/g, ' ')
  .replace(/\bADULTOS?\b/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const METAS = new Map();
GRUPOS_CNE.forEach(({ grupo, meta, especialidades }) => especialidades.forEach((e) => METAS.set(normalizar(e), { grupo, meta })));

// { grupo, meta } (meta como fracción, ej. 0.4) o null si la especialidad no tiene meta definida.
export function metaCne(especialidad) {
  const k = normalizar(especialidad);
  return METAS.get(k) || METAS.get(ALIAS[k]) || null;
}
