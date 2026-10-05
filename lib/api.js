// API que genera los PDF de un proyecto (pestaña Ajustes: "API que genera los PDF" y su copia local).
// La IA edita los dos encima de lo que ya tienes, sin ramas ni commits (esos los haces tú):
// - repo: el API que se sube. Haces el commit tú, con tu mensaje.
// - local: la copia con la que el proyecto prueba en tu PC (la URL del API en su .env). Solo para probar.
// El panel anota qué archivos tocó y guarda cómo estaban, para mostrártelos y poder deshacerlos.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { config } = require('./config');
const { ejecutar, recortar } = require('./util');
const git = require('./git');
const proyectos = require('./proyectos');

const ocupados = new Map(); // carpeta del API -> id de la tarea que lo está editando
const MAX_RESPALDO = 5 * 1024 * 1024;
const dirRespaldos = (id) => path.join(config.datos, 'tareas', `${id}-api`);

function resolver(cfg) {
  if (!cfg.api || !cfg.api.repo) return null;
  const todos = proyectos.listar();
  const buscar = (nombre) => {
    const p = nombre && todos.find((x) => x.nombre === nombre);
    return p ? { nombre: p.nombre, dir: p.dir } : null;
  };
  const repo = buscar(cfg.api.repo);
  const local = buscar(cfg.api.local);
  const faltantes = [cfg.api.repo, cfg.api.local].filter((n, i) => n && !(i ? local : repo));
  return { repo, local, faltantes, escritura: false };
}

const carpetas = (api) => (api ? [api.repo, api.local].filter(Boolean).map((x) => x.dir) : []);
const reposDe = (t) => (t.api ? [t.api.repo, t.api.local].filter(Boolean) : []);

// git de solo lectura en las carpetas del API, con la forma exacta que se le indica al agente.
const comandoGit = (dir) => `git -C "${dir}"`;
const permitidas = (api) => carpetas(api).flatMap((dir) => ['log', 'diff', 'show', 'status'].map((sub) => `Bash(${comandoGit(dir)} ${sub}:*)`));

// ¿El plan toca archivos del API? (con su carpeta delante, <carpeta-del-api>/..., o con la ruta completa)
function planTocaApi(plan, api) {
  if (!plan || !api) return false;
  const prefijos = [api.repo, api.local].filter(Boolean).flatMap((r) => [`${r.nombre}/`, `${r.dir.replace(/\\/g, '/').toLowerCase()}/`]);
  return plan.pasos.flatMap((p) => p.archivos || [])
    .map((a) => String(a).replace(/\\/g, '/').replace(/^\.\//, ''))
    .some((a) => prefijos.some((p) => a.startsWith(p) || a.toLowerCase().startsWith(p)));
}

// Deja el API listo para esta ejecución. Devuelve el motivo si la IA solo podrá leerlo.
function entrar(t, ctx, permitir) {
  const api = ctx.api;
  if (!api || !api.repo) return null;
  if (!permitir) return 'el plan no toca el API';
  const otra = ocupados.get(api.repo.dir);
  if (otra && otra !== t.id) return `${api.repo.nombre} lo está editando otra tarea`;
  if (!t.api) t.api = { repo: null, local: null };
  for (const rol of ['repo', 'local']) {
    if (api[rol] && !t.api[rol]) t.api[rol] = { nombre: api[rol].nombre, dir: api[rol].dir, archivos: [] };
  }
  ocupados.set(api.repo.dir, t.id);
  api.escritura = true;
  return null;
}

function salir(t, ctx) {
  if (!ctx.api || !ctx.api.escritura) return;
  ctx.api.escritura = false;
  if (ocupados.get(ctx.api.repo.dir) === t.id) ocupados.delete(ctx.api.repo.dir);
}

function leerArchivo(dir, ruta) {
  try {
    const b = fs.readFileSync(path.join(dir, ruta));
    return { hash: crypto.createHash('sha1').update(b).digest('hex'), contenido: b.length <= MAX_RESPALDO ? b : null };
  } catch {
    return null; // no existe
  }
}
const hashDe = (x) => (x ? x.hash : null);

// Archivos que ya estaban modificados o sin seguimiento, con su contenido.
async function foto(dir) {
  const { cambios, sinSeguimiento } = await git.estado(dir);
  const mapa = new Map();
  for (const ruta of [...cambios, ...sinSeguimiento]) mapa.set(ruta, leerArchivo(dir, ruta));
  return mapa;
}

// Foto de los repos del API antes de que un agente los edite.
async function fotos(ctx) {
  if (!ctx.api || !ctx.api.escritura) return null;
  const r = {};
  for (const x of [ctx.api.repo, ctx.api.local].filter(Boolean)) r[x.nombre] = await foto(x.dir);
  return r;
}

// Anota un archivo que la tarea cambió, con cómo estaba antes (solo la primera vez).
async function anotar(t, repo, ruta, antes) {
  let registro = repo.archivos.find((a) => a.ruta === ruta);
  if (!registro) {
    registro = { ruta, original: 'sin_respaldo', hash: null };
    if (antes === undefined) {
      const enHead = (await ejecutar('git', ['cat-file', '-e', `HEAD:${ruta}`], { cwd: repo.dir })).codigo === 0;
      registro.original = enHead ? 'head' : 'nuevo';
    } else if (antes === null) {
      registro.original = 'borrado';
    } else if (antes.contenido) {
      const destino = path.join(dirRespaldos(t.id), repo.nombre, ruta);
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.writeFileSync(destino, antes.contenido);
      registro.original = 'respaldo';
    }
    repo.archivos.push(registro);
  }
  registro.hash = hashDe(leerArchivo(repo.dir, ruta));
}

// Archivos de un repo que cambiaron respecto de la foto.
async function cambiados(t, repo, antes) {
  const despues = await foto(repo.dir);
  const tocados = [];
  for (const ruta of new Set([...antes.keys(), ...despues.keys()])) {
    const a = antes.has(ruta) ? antes.get(ruta) : undefined;
    const d = despues.has(ruta) ? despues.get(ruta) : leerArchivo(repo.dir, ruta);
    if (a !== undefined && hashDe(a) === hashDe(d)) continue;
    await anotar(t, repo, ruta, a);
    tocados.push(ruta);
  }
  return tocados;
}

// Texto de un archivo antes del agente: de la foto si ya estaba modificado; si no, el de HEAD.
async function textoAntes(dir, ruta, antes) {
  if (antes.has(ruta)) {
    const x = antes.get(ruta);
    return x && x.contenido ? x.contenido.toString('utf8') : null;
  }
  const r = await ejecutar('git', ['show', `HEAD:${ruta}`], { cwd: dir });
  return r.codigo === 0 ? r.stdout : null;
}
const normal = (s) => (s == null ? null : s.replace(/\r\n/g, '\n'));

// Después de un agente: anota lo que cambió y, si cambió el API pero no la copia local en un archivo que
// era igual en las dos, copia el archivo a la copia local. Si eran distintos, lo avisa.
async function registrar(t, ctx, previas) {
  const r = { repo: [], local: [], replicados: [], faltantes: [] };
  if (!previas || !t.api) return r;
  const { repo, local } = t.api;
  r.repo = await cambiados(t, repo, previas[repo.nombre]);
  if (!local) return r;
  r.local = await cambiados(t, local, previas[local.nombre]);
  for (const ruta of r.repo.filter((x) => !r.local.includes(x))) {
    const antesRepo = normal(await textoAntes(repo.dir, ruta, previas[repo.nombre]));
    const actualLocal = leerArchivo(local.dir, ruta);
    const igual = antesRepo === null ? !actualLocal : actualLocal && actualLocal.contenido && normal(actualLocal.contenido.toString('utf8')) === antesRepo;
    if (!igual) {
      r.faltantes.push(ruta);
      continue;
    }
    const nuevo = leerArchivo(repo.dir, ruta);
    const destino = path.join(local.dir, ruta);
    const previo = previas[local.nombre].has(ruta) ? previas[local.nombre].get(ruta) : undefined;
    if (nuevo && nuevo.contenido) {
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.writeFileSync(destino, nuevo.contenido);
    } else if (!nuevo && fs.existsSync(destino)) {
      fs.unlinkSync(destino);
    } else {
      r.faltantes.push(ruta);
      continue;
    }
    await anotar(t, local, ruta, previo);
    r.replicados.push(ruta);
  }
  return r;
}

const tieneCambios = (t) => reposDe(t).some((x) => x.archivos.length > 0);

// Lo que la tarea cambió en el API (diff de cada archivo contra cómo estaba), para el revisor y las preguntas.
async function textoCambios(t, max = 40000) {
  const partes = [];
  for (const repo of reposDe(t)) {
    if (!repo.archivos.length) continue;
    const esLocal = t.api.local === repo;
    partes.push(`### ${repo.nombre} (${esLocal ? 'copia local para probar' : 'el API que se sube'}; carpeta ${repo.dir})`);
    for (const a of repo.archivos) {
      let diff = '';
      if (a.original === 'head') {
        diff = (await ejecutar('git', ['diff', 'HEAD', '--', a.ruta], { cwd: repo.dir })).stdout;
      } else if (a.original === 'respaldo') {
        const respaldo = path.join(dirRespaldos(t.id), repo.nombre, a.ruta);
        diff = (await ejecutar('git', ['diff', '--no-index', '--', respaldo, path.join(repo.dir, a.ruta)], { cwd: repo.dir })).stdout;
      } else if (a.original === 'nuevo') {
        diff = `(archivo nuevo)\n${(leerArchivo(repo.dir, a.ruta) || { contenido: null }).contenido || ''}`;
      } else {
        diff = `(${a.original === 'borrado' ? 'estaba borrado' : 'sin respaldo'})`;
      }
      partes.push(`- ${a.ruta}`, '```diff', recortar(String(diff), Math.floor(max / Math.max(1, repo.archivos.length))), '```');
    }
  }
  return partes.length ? ['## Cambios de esta tarea en el API (sin commit)', ...partes].join('\n') : '';
}

// Devuelve los archivos a como estaban antes de la tarea. No toca los que cambiaste después.
async function quitar(t) {
  if (t.api && t.api.repo && ocupados.has(t.api.repo.dir)) throw new Error(`La IA está editando ${t.api.repo.nombre}. Espera a que termine.`);
  const revertidos = [];
  const omitidos = [];
  for (const repo of reposDe(t)) {
    const hechos = [];
    for (const a of repo.archivos) {
      const etiqueta = `${repo.nombre}/${a.ruta}`;
      const completa = path.join(repo.dir, a.ruta);
      if (hashDe(leerArchivo(repo.dir, a.ruta)) !== a.hash) {
        omitidos.push(`${etiqueta} (lo cambiaste después)`);
        continue;
      }
      try {
        if (a.original === 'head') await git.descartar(repo.dir, [a.ruta]);
        else if (a.original === 'nuevo' || a.original === 'borrado') { if (fs.existsSync(completa)) fs.unlinkSync(completa); }
        else if (a.original === 'respaldo') fs.writeFileSync(completa, fs.readFileSync(path.join(dirRespaldos(t.id), repo.nombre, a.ruta)));
        else {
          omitidos.push(`${etiqueta} (sin respaldo)`);
          continue;
        }
        hechos.push(a.ruta);
        revertidos.push(etiqueta);
      } catch (e) {
        omitidos.push(`${etiqueta} (${e.message})`);
      }
    }
    repo.archivos = repo.archivos.filter((a) => !hechos.includes(a.ruta));
  }
  if (!tieneCambios(t)) eliminarRespaldos(t.id);
  return { revertidos, omitidos };
}

function eliminarRespaldos(id) {
  fs.rmSync(dirRespaldos(id), { recursive: true, force: true });
}

module.exports = {
  resolver, carpetas, comandoGit, permitidas, planTocaApi, entrar, salir, fotos, registrar, tieneCambios,
  textoCambios, quitar, eliminarRespaldos,
};
