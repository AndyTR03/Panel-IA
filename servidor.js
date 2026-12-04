// Panel IA: servidor local (solo 127.0.0.1) con la API y la página.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { config, configProyecto, primeraVez } = require('./lib/config');
const { ErrorHttp } = require('./lib/util');
const proyectos = require('./lib/proyectos');
const git = require('./lib/git');
const issues = require('./lib/issues');
const tareas = require('./lib/tareas');
const pipeline = require('./lib/pipeline');
const preparar = require('./lib/preparar');
const lecciones = require('./lib/lecciones');
const mapa = require('./lib/mapa');
const claude = require('./lib/claude');
const { notificar } = require('./lib/avisos');
const { elegirPhp } = require('./lib/php');
const adjuntos = require('./lib/adjuntos');
const diseno = require('./lib/diseno');
const documentacion = require('./lib/documentacion');
const ajustes = require('./lib/ajustes');
const dianSimulada = require('./lib/dian-simulada');

const WEB = path.join(__dirname, 'web');
const VERSION = '2026-10-29.1';
// Sin límite práctico: un ajuste puede traer varias capturas (la página ya las reduce antes de enviarlas).
const LIMITE_CUERPO = 200 * 1024 * 1024;
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const LIMITE_DIFF = 1.5 * 1024 * 1024;

let versionClaude = null;

// ---------- Rutas ----------

const rutas = [];
function ruta(metodo, patron, manejador) {
  const re = new RegExp(`^${patron.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
  rutas.push({ metodo, re, manejador });
}

function validarRamaIa(rama) {
  if (!/^ia\/[A-Za-z0-9._\-/]+$/.test(String(rama || '')) || rama.includes('..')) {
    throw new ErrorHttp(400, 'Solo se pueden manejar ramas que empiecen por ia/.');
  }
}

function tareaDeRama(proyecto, rama) {
  return tareas.listar({ proyecto }).find((t) => t.rama === rama && t.ramaCreada) || null;
}

// Con copia de trabajo la IA no usa tu carpeta (salvo el ajuste de la rama que tienes abierta o una fusión): puedes cambiar de rama aunque esté trabajando.
function exigirCarpetaLibre(p) {
  if (preparar.enCurso(p.nombre)) throw new ErrorHttp(409, 'El panel está preparando el proyecto para probar. Espera a que termine.');
  if (pipeline.carpetaOcupada(p.nombre) || (pipeline.ocupado(p.nombre) && !pipeline.usaCopia(p.nombre))) {
    throw new ErrorHttp(409, 'La IA está trabajando en este proyecto. Espera a que termine.');
  }
}

async function exigirLimpio(p, accion) {
  const { cambios } = await git.estado(p.dir);
  if (cambios.length) {
    throw new ErrorHttp(409, `No se puede ${accion}: ${p.nombre} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 3).join(', ')}${cambios.length > 3 ? '…' : ''}). Haz commit o stash primero.`);
  }
}

// La página se sirve tal cual desde web/: si esos archivos cambian, una pestaña abierta sigue con los viejos.
function versionWeb() {
  try {
    return Math.max(...fs.readdirSync(WEB).map((f) => fs.statSync(path.join(WEB, f)).mtimeMs));
  } catch {
    return 0;
  }
}

ruta('GET', '/api/estado', async () => ({
  version: VERSION,
  web: versionWeb(),
  www: config.www,
  gitlab: issues.proveedor('gitlab').tieneToken(),
  github: issues.proveedor('github').tieneToken(),
  claude: versionClaude,
  modelo: config.claudeModelo || '(el predeterminado de tu Claude Code)',
  aprobarPlan: config.aprobarPlan,
  lecciones: config.lecciones,
  maxParalelo: config.maxParalelo,
  avisos: config.avisosWindows,
  pausaHasta: pipeline.estadoPausa(),
  // Falta lo básico: la página muestra cómo configurarlo.
  sinConfigurar: !versionClaude || !fs.existsSync(config.www) || !proyectos.listar().some((p) => p.git),
  // Todavía no se guardó ninguna configuración: la página abre Configuración sola.
  primeraVez: primeraVez(),
}));

// Configuración general (se guarda en .env) y por proyecto (config/proyectos.json).
ruta('GET', '/api/configuracion', async () => ajustes.leer());
ruta('POST', '/api/configuracion', async ({ cuerpo }) => {
  const r = await ajustes.guardar(cuerpo);
  versionClaude = await claude.version(); // por si cambió el comando de Claude Code
  return r;
});
ruta('GET', '/api/proyectos/:nombre/configuracion', async ({ params }) => ajustes.leerProyecto(params.nombre));
ruta('POST', '/api/proyectos/:nombre/preparar', async ({ params }) => proyectos.prepararGit(params.nombre));

ruta('POST', '/api/proyectos/:nombre/configuracion', async ({ params, cuerpo }) => {
  // Con varias tareas a la vez la copia se activa sola: también cuenta como cambiar dónde trabaja la IA.
  const varias = Number(cuerpo.paralelo) > 1;
  const quiereCopia = cuerpo.copia === undefined ? varias || pipeline.usaCopia(params.nombre) : Boolean(cuerpo.copia) || varias;
  if (quiereCopia !== pipeline.usaCopia(params.nombre) && pipeline.ocupado(params.nombre)) {
    throw new ErrorHttp(409, 'No se puede cambiar dónde trabaja la IA mientras tiene una tarea en curso en este proyecto.');
  }
  return ajustes.guardarProyecto(params.nombre, cuerpo);
});

ruta('POST', '/api/avisos/prueba', async () => {
  if (!config.avisosWindows) throw new ErrorHttp(400, 'Los avisos de Windows están desactivados (se activan en Configuración).');
  const ok = await notificar({ titulo: 'Panel IA', mensaje: 'Así te avisaré cuando un plan o una rama estén listos.', url: `http://localhost:${config.puerto}/` });
  if (!ok) throw new ErrorHttp(500, 'Windows no mostró el aviso. Revisa que las notificaciones estén activadas para Windows PowerShell.');
  return { ok: true };
});

ruta('GET', '/api/proyectos', async () => {
  const todas = tareas.listar();
  return proyectos.listar().map((p) => {
    const suyas = todas.filter((t) => t.proyecto === p.nombre);
    return {
      ...p,
      ocupado: pipeline.ocupado(p.nombre),
      enCola: suyas.filter((t) => t.estado === 'en_cola').length,
      esperando: suyas.filter((t) => t.estado === 'esperando_aprobacion').length,
      leccionesPropuestas: p.git ? lecciones.listar(p.nombre).filter(lecciones.porRevisar).length : 0,
    };
  });
});

ruta('GET', '/api/proyectos/:nombre', async ({ params }) => {
  const p = proyectos.obtener(params.nombre);
  const [ramaActual, estado, locales, ia] = await Promise.all([
    git.ramaActual(p.dir), git.estado(p.dir), git.ramasLocales(p.dir), git.ramasIa(p.dir),
  ]);
  const ramasIa = await Promise.all(ia.map(async (r) => {
    const t = tareaDeRama(p.nombre, r.rama);
    return {
      ...r,
      actual: r.rama === ramaActual,
      base: t ? t.ramaBase : null,
      commits: t ? await git.contarCommits(p.dir, t.ramaBase, r.rama) : null,
      tarea: t ? {
        id: t.id, estado: t.estado, issue: { iid: t.issue.iid, titulo: t.issue.titulo, url: t.issue.url },
        antesDeProbar: t.antesDeProbar, tieneGuia: Boolean(t.guia), avisos: t.avisos,
        comentariosPendientes: t.comentarios.filter((c) => c.estado === 'pendiente').length,
        fusion: t.fusion ? { base: t.fusion.base, corto: t.fusion.corto, subida: t.fusion.subida } : null,
      } : null,
    };
  }));
  const cfg = configProyecto(p.nombre);
  const suyasLecciones = lecciones.listar(p.nombre);
  return {
    ...p,
    ramaActual,
    cambios: estado.cambios.slice(0, 20),
    totalCambios: estado.cambios.length,
    ramas: locales.filter((r) => !r.startsWith('ia/')),
    ramasIa,
    ocupado: pipeline.ocupado(p.nombre),
    tareaActiva: pipeline.tareaActiva(p.nombre),
    tareasActivas: pipeline.tareasActivas(p.nombre),
    puestos: pipeline.puestos(p.nombre),
    tareaCarpeta: pipeline.tareaCarpeta(p.nombre),
    carpetaOcupada: pipeline.carpetaOcupada(p.nombre),
    fusionando: pipeline.fusionEnCurso(p.nombre),
    ramaAntesDeProbar: tareas.ramaAntesDeProbar(p.nombre),
    php: elegirPhp(p.dir, cfg.php),
    config: cfg,
    url: preparar.url(p.nombre) || pipeline.urlLocal(p.nombre),
    preparacion: preparar.estado(p.nombre),
    lecciones: {
      activas: suyasLecciones.filter((l) => l.estado === 'activa').length,
      propuestas: suyasLecciones.filter(lecciones.porRevisar).length,
    },
  };
});

ruta('GET', '/api/proyectos/:nombre/mapa', async ({ params }) => {
  const m = mapa.generar(proyectos.obtener(params.nombre));
  return {
    pantallas: m.pantallas.length,
    rutas: m.totalRutas,
    texto: fs.readFileSync(path.join(m.dir, 'mapa.md'), 'utf8'),
  };
});

// ---------- Lecciones del proyecto ----------

ruta('GET', '/api/proyectos/:nombre/lecciones', async ({ params }) => lecciones.listar(proyectos.obtener(params.nombre).nombre));

ruta('POST', '/api/proyectos/:nombre/lecciones', async ({ params, cuerpo }) =>
  lecciones.agregar(proyectos.obtener(params.nombre).nombre, cuerpo.regla, cuerpo.motivo));

ruta('POST', '/api/proyectos/:nombre/lecciones/:id', async ({ params, cuerpo }) =>
  lecciones.actualizar(proyectos.obtener(params.nombre).nombre, params.id, { estado: cuerpo.estado, regla: cuerpo.regla }));

ruta('POST', '/api/proyectos/:nombre/lecciones/:id/eliminar', async ({ params }) => {
  lecciones.eliminar(proyectos.obtener(params.nombre).nombre, params.id);
  return { ok: true };
});

ruta('GET', '/api/proyectos/:nombre/issues', async ({ params, query }) => {
  const p = proyectos.obtener(params.nombre);
  const pagina = Math.max(1, Number(query.get('pagina')) || 1);
  const resultado = await issues.listarIssues(p.remotoIssues, {
    buscar: query.get('buscar') || '',
    pagina,
    etiqueta: query.get('etiqueta') || '',
    orden: query.get('orden') || 'updated_at',
    direccion: query.get('direccion') || 'desc',
    asignado: query.get('asignado') || '',
    excluir: query.get('excluir') || '',
    autor: query.get('autor') || '',
  });
  const suyas = tareas.listar({ proyecto: p.nombre });
  return {
    ...resultado,
    issues: resultado.issues.map((i) => {
      const t = suyas.find((x) => x.issue.iid === i.iid);
      return { ...i, tarea: t ? { id: t.id, estado: t.estado, rama: t.ramaCreada ? t.rama : null } : null };
    }),
  };
});

ruta('GET', '/api/proyectos/:nombre/etiquetas', async ({ params }) => issues.listarEtiquetas(proyectos.obtener(params.nombre).remotoIssues));
ruta('GET', '/api/proyectos/:nombre/autores', async ({ params }) => issues.listarMiembros(proyectos.obtener(params.nombre).remotoIssues));

// Guía de diseño del proyecto: verla, editarla y generarla con un agente diseñador.
ruta('GET', '/api/proyectos/:nombre/diseno', async ({ params }) => diseno.leer(proyectos.obtener(params.nombre).nombre));
ruta('POST', '/api/proyectos/:nombre/diseno', async ({ params, cuerpo }) => {
  diseno.guardar(proyectos.obtener(params.nombre).nombre, { texto: cuerpo.texto });
  return { ok: true };
});
ruta('POST', '/api/proyectos/:nombre/diseno/generar', async ({ params }) => pipeline.generarGuiaDiseno(proyectos.obtener(params.nombre).nombre) || { ok: true });

// Manual del sistema que usan los agentes (sale de un repo de documentación de las Opciones del proyecto): módulos y páginas.
ruta('GET', '/api/proyectos/:nombre/documentacion', async ({ params }) => {
  const idx = documentacion.indice(proyectos.obtener(params.nombre).nombre);
  if (!idx) return null;
  return {
    nombre: idx.nombre,
    dir: idx.dir,
    total: idx.total,
    generales: idx.generales.map((p) => p.titulo),
    modulos: idx.modulos.map((m) => ({ etiqueta: m.etiqueta, carpeta: m.carpeta, paginas: m.paginas.length })),
  };
});

ruta('GET', '/api/proyectos/:nombre/diff', async ({ params, query }) => {
  const p = proyectos.obtener(params.nombre);
  const rama = query.get('rama');
  validarRamaIa(rama);
  const t = tareaDeRama(p.nombre, rama);
  let base = query.get('base') || (t && t.ramaBase);
  // Un nombre de rama, nunca una opción de git (algo que empiece por "-").
  if (base && !/^[\w.\-/]+$/.test(base) || String(base || '').startsWith('-')) throw new ErrorHttp(400, 'Rama base no válida.');
  if (!base) {
    const locales = await git.ramasLocales(p.dir);
    base = ['main', 'master', 'develop'].find((r) => locales.includes(r)) || locales.find((r) => !r.startsWith('ia/'));
  }
  const [commits, cambios] = await Promise.all([git.commits(p.dir, base, rama), git.diff(p.dir, base, rama)]);
  const recortado = cambios.diff.length > LIMITE_DIFF;
  return { rama, base, commits, stat: cambios.stat, diff: recortado ? cambios.diff.slice(0, LIMITE_DIFF) : cambios.diff, recortado };
});

ruta('POST', '/api/proyectos/:nombre/probar', async ({ params, cuerpo }) => {
  const p = proyectos.obtener(params.nombre);
  validarRamaIa(cuerpo.rama);
  exigirCarpetaLibre(p);
  if (pipeline.ramasEnUso(p.nombre).includes(cuerpo.rama)) throw new ErrorHttp(409, 'La IA está trabajando en esa rama. Espera a que termine.');
  await pipeline.descartarCompilados(p.nombre); // si compilaste para probar otra rama: cada rama trae lo suyo
  await exigirLimpio(p, 'cambiar de rama');
  const actual = await git.ramaActual(p.dir);
  const t = tareaDeRama(p.nombre, cuerpo.rama);
  // Los otros repos que cambió la tarea (el API de los PDF, la documentación…) también abren su rama.
  const otros = t ? await pipeline.probarOtros(t) : [];
  if (!actual.startsWith('ia/') && actual !== 'HEAD') tareas.recordarRamaAntesDeProbar(p.nombre, actual);
  await git.cambiar(p.dir, cuerpo.rama);
  // Deja la rama lista sola (dependencias, .env, base de datos, pantallas y una dirección que abra).
  const preparacion = preparar.iniciar(p, { rama: cuerpo.rama, tareaId: t ? t.id : null });
  return { rama: cuerpo.rama, otros, antesDeProbar: t ? t.antesDeProbar : [], url: preparar.url(p.nombre) || pipeline.urlLocal(p.nombre), preparacion };
});

ruta('POST', '/api/proyectos/:nombre/volver', async ({ params }) => {
  const p = proyectos.obtener(params.nombre);
  exigirCarpetaLibre(p);
  const destino = tareas.ramaAntesDeProbar(p.nombre);
  if (!destino) throw new ErrorHttp(400, 'No sé a qué rama volver. Cámbiala desde tu editor.');
  await pipeline.descartarCompilados(p.nombre);
  await exigirLimpio(p, 'cambiar de rama');
  const t = tareaDeRama(p.nombre, await git.ramaActual(p.dir));
  await git.cambiar(p.dir, destino);
  tareas.recordarRamaAntesDeProbar(p.nombre, null);
  const otros = t ? await pipeline.volverOtros(t) : [];
  const preparacion = preparar.iniciar(p, { rama: destino });
  return { rama: destino, otros, preparacion };
});

// Preparar de nuevo la rama abierta (o solo cargar los datos de prueba) y pedirle a la IA que arregle lo que falló.
ruta('GET', '/api/proyectos/:nombre/preparacion', async ({ params }) => preparar.estado(proyectos.obtener(params.nombre).nombre));
ruta('POST', '/api/proyectos/:nombre/preparacion', async ({ params, cuerpo }) => {
  const p = proyectos.obtener(params.nombre);
  exigirCarpetaLibre(p);
  const rama = await git.ramaActual(p.dir);
  const t = rama.startsWith('ia/') ? tareaDeRama(p.nombre, rama) : null;
  return preparar.iniciar(p, { rama, tareaId: t ? t.id : null, soloDatos: Boolean(cuerpo.soloDatos) });
});
ruta('POST', '/api/proyectos/:nombre/preparacion/arreglar', async ({ params }) => preparar.pedirArreglo(proyectos.obtener(params.nombre).nombre));

ruta('POST', '/api/proyectos/:nombre/eliminar-rama', async ({ params, cuerpo }) => {
  const p = proyectos.obtener(params.nombre);
  validarRamaIa(cuerpo.rama);
  if (pipeline.ocupado(p.nombre)) throw new ErrorHttp(409, 'La IA está trabajando en este proyecto. Espera a que termine.');
  if ((await git.ramaActual(p.dir)) === cuerpo.rama) throw new ErrorHttp(400, 'Esa rama está en uso. Vuelve a tu rama antes de borrarla.');
  await git.eliminarRama(p.dir, cuerpo.rama);
  const t = tareaDeRama(p.nombre, cuerpo.rama);
  if (t) {
    t.ramaCreada = false;
    tareas.guardar(t);
  }
  return { ok: true };
});

ruta('GET', '/api/tareas', async ({ query }) => {
  const lista = tareas.listar({ proyecto: query.get('proyecto') || undefined });
  // Las fusionadas pasan a "subida" cuando git ya ve el commit en el remoto (después de tu git push).
  await Promise.all(lista.filter((t) => t.estado === 'fusionada').map((t) => pipeline.revisarSubida(t)));
  return lista.map(tareas.resumen);
});

ruta('POST', '/api/tareas', async ({ cuerpo }) => {
  const iids = Array.isArray(cuerpo.iids) ? cuerpo.iids.map(Number).filter(Boolean) : [];
  const hayManual = cuerpo.manual && String(cuerpo.manual.titulo || '').trim();
  if (!iids.length && !hayManual) throw new ErrorHttp(400, 'Elige al menos un issue o escribe una tarea manual.');
  return pipeline.encolar({ proyecto: cuerpo.proyecto, ramaBase: cuerpo.ramaBase, iids, manual: cuerpo.manual, notas: cuerpo.notas });
});

ruta('GET', '/api/tareas/:id', async ({ params }) => {
  const t = tareas.obtener(params.id);
  if (!t) throw new ErrorHttp(404, 'La tarea no existe.');
  await pipeline.revisarSubida(t);
  const suyas = lecciones.listar(t.proyecto).filter((l) => t.leccionesPropuestas.includes(l.id));
  return { ...t, asuntoCommit: pipeline.asuntoIssue(t), lecciones: suyas, log: tareas.leerLog(t.id) };
});

ruta('POST', '/api/tareas/:id/aprobar', async ({ params }) => pipeline.aprobar(params.id) || { ok: true });
ruta('POST', '/api/tareas/:id/replanificar', async ({ params, cuerpo }) => pipeline.replanificar(params.id, cuerpo.comentario) || { ok: true });
ruta('POST', '/api/tareas/:id/cancelar', async ({ params }) => pipeline.cancelar(params.id) || { ok: true });
ruta('POST', '/api/tareas/:id/pausar', async ({ params }) => pipeline.pausar(params.id));
ruta('POST', '/api/tareas/:id/priorizar', async ({ params }) => pipeline.priorizar(params.id));
// Marcar como terminada (sale de la lista) o devolverla a la lista.
ruta('POST', '/api/tareas/:id/archivar', async ({ params }) => pipeline.archivar(params.id));
ruta('POST', '/api/tareas/:id/desarchivar', async ({ params }) => pipeline.desarchivar(params.id));
// Ramas ia/ que ya están enteras en su rama base: se pueden borrar sin perder nada.
ruta('GET', '/api/proyectos/:nombre/ramas-fusionadas', async ({ params }) => (await pipeline.ramasYaFusionadas(params.nombre)).map(({ rama, base }) => ({ rama, base })));
ruta('POST', '/api/proyectos/:nombre/limpiar-ramas', async ({ params }) => pipeline.limpiarRamasFusionadas(params.nombre));
ruta('POST', '/api/tareas/:id/reintentar', async ({ params }) => pipeline.reintentar(params.id));
ruta('POST', '/api/tareas/:id/continuar', async ({ params }) => (await pipeline.continuar(params.id)) || { ok: true });
ruta('POST', '/api/tareas/:id/restaurar', async ({ params }) => (await pipeline.restaurarInterrumpida(params.id)) || { ok: true });
ruta('POST', '/api/tareas/:id/eliminar', async ({ params }) => pipeline.eliminar(params.id) || { ok: true });

// Revisión humana: comentarios sobre la rama que la IA atiende en la misma rama (todo local).
ruta('POST', '/api/tareas/:id/comentarios', async ({ params, cuerpo }) => pipeline.agregarComentario(params.id, cuerpo.texto));
ruta('POST', '/api/tareas/:id/comentarios/:cid/eliminar', async ({ params }) => pipeline.quitarComentario(params.id, params.cid) || { ok: true });
ruta('POST', '/api/tareas/:id/atender', async ({ params }) => pipeline.atenderComentarios(params.id) || { ok: true });
// "Pedir ajuste": texto y capturas en un solo paso; la IA empieza enseguida.
ruta('POST', '/api/tareas/:id/ajuste', async ({ params, cuerpo }) => pipeline.pedirAjuste(params.id, cuerpo.texto, cuerpo.imagenes));
// Preguntas sobre la rama: la IA responde leyendo el código, sin cambiar nada.
ruta('POST', '/api/tareas/:id/preguntar', async ({ params, cuerpo }) => pipeline.preguntar(params.id, cuerpo.texto, cuerpo.imagenes));
// Fusionar en tu rama (local) y deshacerlo mientras no lo hayas subido.
ruta('POST', '/api/tareas/:id/al-dia', async ({ params }) => pipeline.ponerAlDia(params.id));
ruta('POST', '/api/tareas/:id/fusionar', async ({ params }) => pipeline.fusionar(params.id));
// Partir de otra rama (antes de que la tarea cree la suya): se vuelve a analizar desde ahí.
ruta('POST', '/api/tareas/:id/rama-base', async ({ params, cuerpo }) => pipeline.cambiarRamaBase(params.id, cuerpo.rama));
ruta('POST', '/api/tareas/:id/deshacer-fusion', async ({ params }) => pipeline.deshacerFusion(params.id));
// Descarta lo que la tarea hizo en otros repos (borra su rama ahí; en tareas de antes, devuelve los archivos).
ruta('POST', '/api/tareas/:id/quitar-api', async ({ params }) => pipeline.quitarCambiosApi(params.id));

// ---------- Eventos en vivo (Server-Sent Events) ----------

let paginasConectadas = 0;

function eventos(req, res) {
  paginasConectadas++;
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  const enviar = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
  const latido = setInterval(() => res.write(': latido\n\n'), 25000);
  tareas.bus.on('evento', enviar);
  req.on('close', () => {
    paginasConectadas--;
    clearInterval(latido);
    tareas.bus.off('evento', enviar);
  });
}

// ---------- Servidor ----------

function responder(res, estado, datos) {
  res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(datos));
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    if (req.method === 'GET') return resolve({});
    let datos = '';
    req.setEncoding('utf8');
    req.on('data', (d) => {
      datos += d;
      if (datos.length > LIMITE_CUERPO) reject(new ErrorHttp(413, 'Lo enviado pesa demasiado (más de 200 MB).'));
    });
    req.on('end', () => {
      if (!datos) return resolve({});
      try { resolve(JSON.parse(datos)); } catch { reject(new ErrorHttp(400, 'JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

// La página solo carga sus propios archivos: aunque un texto de un issue lograra colar HTML, no podría ejecutar
// scripts ni mandar datos a otro sitio.
const POLITICA = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function servirArchivo(res, pathname) {
  let relativo;
  try {
    relativo = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    res.writeHead(400);
    return res.end('Dirección mal formada.');
  }
  const archivo = path.resolve(WEB, relativo);
  if (!archivo.startsWith(WEB + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(archivo, (err, contenido) => {
    if (err) {
      res.writeHead(404);
      return res.end('No encontrado');
    }
    res.writeHead(200, {
      'Content-Type': TIPOS[path.extname(archivo)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': POLITICA,
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(contenido);
  });
}

async function manejar(req, res) {
  // Evita que otra página web (o un DNS falso) use el panel desde el navegador.
  const host = String(req.headers.host || '').replace(/:\d+$/, '');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    res.writeHead(403);
    return res.end('Solo acceso local.');
  }
  const url = new URL(req.url, 'http://localhost');
  // El API de la empresa de prueba manda aquí sus documentos en vez de a la DIAN (lib/sandbox.js).
  if (url.pathname.startsWith('/dian-simulada/')) return dianSimulada.atender(req, res);
  if (!url.pathname.startsWith('/api/')) return servirArchivo(res, url.pathname);
  if (url.pathname === '/api/eventos') return eventos(req, res);
  // Imágenes de una tarea (las del issue y las de tus ajustes), para verlas en el panel.
  const imagen = req.method === 'GET' && url.pathname.match(/^\/api\/tareas\/([a-z0-9]+)\/adjuntos\/([\w.-]+)$/);
  if (imagen) {
    try {
      const { contenido, tipo } = adjuntos.leer(imagen[1], imagen[2]);
      res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': 'private, max-age=86400' });
      return res.end(contenido);
    } catch (e) {
      return responder(res, e.estado || 404, { error: e.message });
    }
  }
  // La cabecera propia obliga al navegador a pedir permiso CORS, que este servidor nunca concede: otra página
  // abierta en tu navegador no puede usar el API, ni siquiera para leer o lanzar un GET. (Los eventos y las
  // imágenes, que el navegador pide sin cabeceras propias, se atienden antes y no cambian nada.)
  if (req.headers['x-panel'] !== '1') return responder(res, 403, { error: 'Petición rechazada.' });

  for (const r of rutas) {
    if (r.metodo !== req.method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    try {
      const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
      const cuerpo = await leerCuerpo(req);
      const resultado = await r.manejador({ params, query: url.searchParams, cuerpo });
      return responder(res, 200, resultado === undefined ? { ok: true } : resultado);
    } catch (e) {
      if (!e.estado) console.error(e);
      return responder(res, e.estado || 500, { error: e.message });
    }
  }
  return responder(res, 404, { error: 'Ruta no encontrada.' });
}

// Un error que se escape de una petición responde 500 y queda en la consola; nunca cierra el panel (con la IA
// trabajando, cerrarlo dejaría las tareas a medias).
const atender = (req, res) => manejar(req, res).catch((e) => {
  console.error(`Error atendiendo ${req.method} ${req.url}:`, e);
  if (!res.headersSent) res.writeHead(500);
  res.end();
});
process.on('unhandledRejection', (e) => console.error('Error sin atender:', e));
const servidor = http.createServer(atender);
// También en ::1 (sigue siendo solo este equipo): en Windows "localhost" intenta IPv6 primero y,
// si nadie escucha ahí, cada conexión tarda unos 2 segundos en caer a 127.0.0.1.
http.createServer(atender).on('error', () => { /* sin IPv6: basta con 127.0.0.1 */ }).listen(config.puerto, '::1');

tareas.cargar();
servidor.listen(config.puerto, '127.0.0.1', async () => {
  const direccion = `http://localhost:${config.puerto}`;
  console.log(`Panel IA listo en ${direccion}`);
  console.log(`Proyectos: ${config.www}`);
  if (!issues.TIPOS.some((tipo) => issues.proveedor(tipo).tieneToken())) {
    console.log('Aviso: no hay token de GitLab ni de GitHub (botón Configuración); mientras tanto puedes crear peticiones propias.');
  }
  versionClaude = await claude.version();
  if (!versionClaude) console.log(`Aviso: no se encontró Claude Code ("${config.claudeBin}"). Instálalo o ajusta el comando en Configuración.`);
  // Si al reiniciar ya había una pestaña del panel abierta, se reconecta sola: no abrimos otra.
  if (config.abrirNavegador) {
    setTimeout(() => {
      if (!paginasConectadas) spawn('cmd', ['/c', 'start', '', direccion], { windowsHide: true, detached: true }).on('error', () => {});
    }, 4000);
  }
  pipeline.iniciar();
});
// Ctrl+C o cerrar la ventana: se detienen los agentes y cada proyecto vuelve a la rama del usuario.
let cerrando = false;
async function cerrar(senal) {
  if (cerrando) process.exit(1); // un segundo Ctrl+C fuerza la salida
  cerrando = true;
  preparar.detenerServidores();
  const n = pipeline.detenerTodo('Se detuvo porque se cerró el panel. Lo que alcanzó a hacer quedó guardado en su rama.');
  if (n) console.log(`Deteniendo ${n} tarea(s) y devolviendo los proyectos a su rama…`);
  // Al cerrar la ventana Windows da pocos segundos; con Ctrl+C hay más margen.
  const ok = await pipeline.esperarInactivo(senal === 'SIGHUP' ? 4000 : 20000);
  if (!ok) console.log('No dio tiempo de terminar; al volver a abrir el panel usa "Restaurar mi rama" en la tarea.');
  process.exit(0);
}
process.on('SIGINT', () => cerrar('SIGINT'));
process.on('SIGHUP', () => cerrar('SIGHUP'));

servidor.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`El puerto ${config.puerto} ya está en uso. ¿El panel ya está abierto? Si hace falta, cambia PUERTO en el archivo .env del panel.`);
  else console.error(e);
  process.exit(1);
});
