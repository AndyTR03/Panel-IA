// Guarda cada tarea en datos/tareas/<id>.json y su bitácora en <id>.log (una línea JSON por evento).
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { config } = require('./config');
const { nuevoId, leerJson, escribirJson } = require('./util');

const DIR = path.join(config.datos, 'tareas');
const bus = new EventEmitter();
bus.setMaxListeners(200);
const cache = new Map();

// El orden es el del flujo principal. "comentarios" solo corre cuando el usuario deja comentarios de revisión.
const ETAPAS = [
  { id: 'investigar', nombre: 'Investigar' },
  { id: 'planificar', nombre: 'Planificar' },
  { id: 'aprobar', nombre: 'Aprobación' },
  { id: 'preparar', nombre: 'Crear rama' },
  { id: 'implementar', nombre: 'Implementar' },
  { id: 'probar', nombre: 'Probar' },
  { id: 'revisar', nombre: 'Revisar' },
  { id: 'verificar', nombre: 'QA de criterios' },
  { id: 'guia', nombre: 'Guía y entrega' },
  { id: 'lecciones', nombre: 'Lecciones' },
  { id: 'finalizar', nombre: 'Finalizar' },
  { id: 'comentarios', nombre: 'Ajuste' },
];

// Valores por defecto de cada tarea; también completa tareas guardadas por versiones anteriores del panel.
function completar(t) {
  const listas = ['pasos', 'commits', 'pruebas', 'revisiones', 'verificaciones', 'avisos', 'comentarios',
    'leccionesPropuestas', 'denegaciones', 'historialPlan', 'senalesVistas', 'commitsTrabajo', 'preguntas',
    'documentacion', // páginas del manual del sistema que eligió el análisis: [{ ruta, por_que }]
    'memorias', // notas de la memoria de Claude Code del proyecto que eligió el análisis: [{ archivo, por_que }]
    'navegador', // cada prueba en el navegador: [{ etiqueta, fecha, segundos, comparado, pantallas: [{ ruta, errores, captura… }] }]
    'navegadorPantallas']; // rutas ya probadas en el navegador: en los ajustes se vuelven a abrir
  if (!t.costoEtapas || typeof t.costoEtapas !== 'object') t.costoEtapas = {};
  if (!t.tiempoEtapas || typeof t.tiempoEtapas !== 'object') t.tiempoEtapas = {}; // segundos por agente
  if (!t.tokensEtapas || typeof t.tokensEtapas !== 'object') t.tokensEtapas = {}; // tokens leídos y escritos por agente
  // Carpeta donde se tuvo cada conversación guardada (tu carpeta o la copia de trabajo): { [id]: dir }
  if (!t.dirSesiones || typeof t.dirSesiones !== 'object') t.dirSesiones = {};
  // Tokens de contexto de cada conversación guardada al terminar su último agente: { [id]: tokens }
  if (!t.tamanoSesiones || typeof t.tamanoSesiones !== 'object') t.tamanoSesiones = {};
  // Temas de lecciones que eligió el análisis (además de las generales). null: tarea anterior, reciben todas.
  if (t.leccionesTemas === undefined) t.leccionesTemas = null;
  // Resumen en lenguaje sencillo de cada ajuste: { [ronda]: { texto, fecha } }
  if (!t.resumenesAjuste || typeof t.resumenesAjuste !== 'object') t.resumenesAjuste = {};
  if (t.fusion === undefined) t.fusion = null; // { base, commit, corto, anterior, asunto, fecha, subida } al fusionar
  // Archivos que la tarea cambió en otros repos (API de los PDF, su copia local, documentación…), sin commit:
  // { repos: [{ nombre, dir, papel: 'api'|'copia'|'editable'|'modulo', base, rama, trabajo, archivos: [{ ruta }] }] }
  // (sin rama: cambios sin commit de versiones anteriores del panel, con archivos: [{ ruta, original, hash }])
  if (t.api === undefined) t.api = null;
  // Fecha en que la marcaste como terminada (deja de salir en la lista; las fusionadas tampoco salen).
  if (t.archivada === undefined) t.archivada = null;
  // Tareas anteriores del mismo issue que la IA toma como punto de partida.
  if (!Array.isArray(t.antecedentes)) t.antecedentes = [];
  // Tarea traída de otro proyecto (por ejemplo, del PRO 3 al PRO 4): { desde, dir, issueAnterior, urlAnterior, tareaAnterior, fecha }.
  if (t.migrada === undefined) t.migrada = null;
  // Al continuar, la IA vuelve a analizar en este proyecto con lo hecho en el otro como referencia.
  if (t.actualizarContexto === undefined) t.actualizarContexto = false;
  if (t.api && !Array.isArray(t.api.repos)) {
    // Tareas de cuando solo existía el API: { repo, local }.
    t.api = { repos: [t.api.repo && { ...t.api.repo, papel: 'api' }, t.api.local && { ...t.api.local, papel: 'copia' }].filter(Boolean) };
  }
  for (const campo of listas) if (!Array.isArray(t[campo])) t[campo] = [];
  t.etapas = t.etapas || {};
  for (const e of ETAPAS) if (!t.etapas[e.id]) t.etapas[e.id] = { estado: 'pendiente' };
  if (t.entrega === undefined) t.entrega = null;
  if (t.rondasComentarios === undefined) t.rondasComentarios = 0;
  if (t.reanudaciones === undefined) t.reanudaciones = 0;
  if (t.reanudarDesde === undefined) t.reanudarDesde = null;
  if (t.correccionPendiente === undefined) t.correccionPendiente = null;
  if (t.antesDeProbar === undefined) t.antesDeProbar = [];
  return t;
}

const ACTIVOS = ['en_cola', 'ejecutando'];

function archivo(id, ext = 'json') {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error('Id de tarea inválido');
  return path.join(DIR, `${id}.${ext}`);
}

function cargar() {
  fs.mkdirSync(DIR, { recursive: true });
  for (const nombre of fs.readdirSync(DIR)) {
    if (!nombre.endsWith('.json') || nombre.includes('.previos.')) continue;
    const t = leerJson(path.join(DIR, nombre), null);
    if (!t || !t.id) continue;
    completar(t);
    // Una pregunta que se estaba respondiendo cuando se cerró el panel queda sin respuesta.
    for (const p of t.preguntas) {
      if (p.estado === 'pensando') Object.assign(p, { estado: 'error', respuesta: 'Se cerró el panel antes de responder: vuelve a preguntar.' });
    }
    // Lo que estaba corriendo cuando se cerró el panel quedó a medias.
    if (t.estado === 'ejecutando') {
      t.estado = 'interrumpida';
      t.error = 'El panel se cerró mientras la tarea trabajaba. Usa "Restaurar" para volver a tu rama.';
      for (const e of Object.values(t.etapas)) if (e.estado === 'en_curso') e.estado = 'error';
      escribirJson(path.join(DIR, nombre), t);
    }
    cache.set(t.id, t);
  }
}

function crear({ proyecto, origen, issue, rama, ramaBase }) {
  const t = completar({
    id: nuevoId(),
    proyecto,
    origen,
    issue,
    rama,
    ramaBase,
    ramaOriginal: null,
    ramaCreada: false,
    estado: 'en_cola',
    fase: 'analisis',
    etapaActual: null,
    investigacion: null,
    plan: null,
    comentarioPlan: '',
    guia: '',
    error: null,
    costoUsd: 0,
    creada: new Date().toISOString(),
    actualizada: new Date().toISOString(),
  });
  guardar(t);
  return t;
}

function resumen(t) {
  return {
    id: t.id,
    proyecto: t.proyecto,
    origen: t.origen,
    issue: { iid: t.issue.iid, titulo: t.issue.titulo, url: t.issue.url },
    rama: t.rama,
    ramaBase: t.ramaBase,
    estado: t.estado,
    fase: t.fase,
    etapaActual: t.etapaActual,
    etapas: Object.fromEntries(Object.entries(t.etapas).map(([k, v]) => [k, v.estado])),
    commits: t.commits.length,
    avisos: t.avisos.length,
    ramaCreada: t.ramaCreada,
    comentariosPendientes: t.comentarios.filter((c) => c.estado === 'pendiente').length,
    rondasComentarios: t.rondasComentarios,
    reanudarDesde: t.reanudarDesde,
    pausaUsuario: Boolean(t.pausaUsuario),
    pausaEnCola: Boolean(t.pausaEnCola),
    archivada: t.archivada,
    antecedentes: t.antecedentes.length,
    actualizarContexto: t.actualizarContexto,
    migrada: t.migrada ? { desde: t.migrada.desde, issueAnterior: t.migrada.issueAnterior } : null,
    reanudaciones: t.reanudaciones,
    segundosTrabajo: Object.values(t.tiempoEtapas).reduce((s, v) => s + v, 0),
    preguntando: t.preguntas.some((p) => p.estado === 'pensando'),
    fusion: t.fusion ? {
      base: t.fusion.base, corto: t.fusion.corto, asunto: t.fusion.asunto, subida: t.fusion.subida,
      otros: (t.fusion.otros || []).map((f) => ({ nombre: f.nombre, dir: f.dir, base: f.base, corto: f.corto, asunto: f.asunto, subida: f.subida })),
    } : null,
    // Archivos que la tarea cambió en otros repos, por repo: { <carpeta>: cantidad }
    api: t.api ? Object.fromEntries(t.api.repos.filter((x) => x.archivos.length).map((x) => [x.nombre, x.archivos.length])) : null,
    // Hay algo que no conviene rehacer: "Continuar" retoma desde aquí en vez de empezar de cero.
    tieneProgreso: Boolean(t.investigacion || t.plan || t.commits.length),
    error: t.error,
    costoUsd: t.costoUsd,
    creada: t.creada,
    actualizada: t.actualizada,
  };
}

// Las que eliminaste: un agente que termina después (por ejemplo, una pregunta en curso) no las vuelve a crear.
const eliminadas = new Set();

function guardar(t) {
  if (eliminadas.has(t.id)) return;
  t.actualizada = new Date().toISOString();
  cache.set(t.id, t);
  escribirJson(archivo(t.id), t);
  bus.emit('evento', { tipo: 'tarea', tarea: resumen(t) });
}

function obtener(id) {
  return cache.get(id) || null;
}

function listar({ proyecto } = {}) {
  return [...cache.values()]
    .filter((t) => !proyecto || t.proyecto === proyecto)
    .sort((a, b) => b.creada.localeCompare(a.creada));
}

function eliminar(id) {
  eliminadas.add(id);
  cache.delete(id);
  for (const ext of ['json', 'log', 'previos.json']) {
    try { fs.unlinkSync(archivo(id, ext)); } catch { /* no existe */ }
  }
  bus.emit('evento', { tipo: 'tarea_eliminada', id });
}

function registrar(id, etapa, tipo, texto) {
  if (eliminadas.has(id)) return;
  const entrada = { t: new Date().toISOString(), etapa, tipo, texto: String(texto) };
  fs.appendFileSync(archivo(id, 'log'), `${JSON.stringify(entrada)}\n`);
  bus.emit('evento', { tipo: 'log', id, entrada });
}

function leerLog(id, max = 800) {
  try {
    const lineas = fs.readFileSync(archivo(id, 'log'), 'utf8').trim().split('\n');
    return lineas.slice(-max).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

// Archivos sin seguimiento que ya existían antes de que la tarea empezara (no se incluyen en los commits).
function guardarPrevios(id, lista) { escribirJson(archivo(id, 'previos.json'), lista); }
function leerPrevios(id) { return leerJson(archivo(id, 'previos.json'), []); }

// Rama en la que estaba cada proyecto antes de pulsar "Probar", para poder volver.
const ARCHIVO_PRUEBAS = path.join(config.datos, 'probando.json');
function ramaAntesDeProbar(proyecto) { return leerJson(ARCHIVO_PRUEBAS, {})[proyecto] || null; }
function recordarRamaAntesDeProbar(proyecto, rama) {
  const datos = leerJson(ARCHIVO_PRUEBAS, {});
  if (rama) datos[proyecto] = rama; else delete datos[proyecto];
  escribirJson(ARCHIVO_PRUEBAS, datos);
}

module.exports = {
  ETAPAS, ACTIVOS, bus, cargar, crear, completar, guardar, obtener, listar, eliminar, resumen,
  registrar, leerLog, guardarPrevios, leerPrevios, ramaAntesDeProbar, recordarRamaAntesDeProbar,
};
