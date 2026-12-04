// Otros repos que la IA puede editar además del proyecto (pestaña Opciones), solo cuando la tarea lo necesita:
// - "editable": otro proyecto que un pedido puede tocar (por ejemplo, la documentación del sistema).
// - "api": el API que genera los PDF del proyecto; "copia": su copia local para probar, que recibe el mismo cambio.
// - "modulo": el código de un módulo que se instala aparte.
// Igual que el proyecto, la IA los edita en una copia de trabajo (git worktree en datos/copias-otros/<repo>) y en
// una rama con el mismo nombre que la de la tarea. El panel hace los commits ahí sin el número del issue (el issue
// es del proyecto), "Probar en local" abre esa rama en la carpeta del repo y "Fusionar" la lleva a su rama base.
// Las tareas de versiones anteriores del panel dejaban los cambios sin commit en la carpeta del repo (registro sin
// "rama"): esos se siguen mostrando y se pueden quitar como antes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { config } = require('./config');
const { ejecutar, recortar } = require('./util');
const git = require('./git');
const proyectos = require('./proyectos');

const ocupados = new Map(); // carpeta -> id de la tarea que la está editando
const MAX_RESPALDO = 5 * 1024 * 1024;
const dirRespaldos = (id) => path.join(config.datos, 'tareas', `${id}-api`);
const dirTrabajo = (nombre) => path.join(config.datos, 'copias-otros', nombre);
const PAPELES = {
  api: 'el API que se sube',
  copia: 'copia local del API para probar',
  editable: 'otro repo del pedido',
  modulo: 'código de un módulo que se instala aparte',
};

// { repos: [{ nombre, dir, papel, trabajo }], faltantes, escritura } según la configuración del proyecto, o null.
// modulos: los repos con el código de los módulos que se instalan aparte ({ nombre, dir }, de modulos.detectar).
function resolver(cfg, modulos = []) {
  const pedidos = [];
  if (cfg.api && cfg.api.repo) {
    pedidos.push([cfg.api.repo, 'api']);
    if (cfg.api.local) pedidos.push([cfg.api.local, 'copia']);
  }
  for (const nombre of Array.isArray(cfg.editables) ? cfg.editables : []) pedidos.push([nombre, 'editable']);
  if (!pedidos.length && !modulos.length) return null;
  const todos = pedidos.length ? proyectos.listar() : [];
  const repos = [];
  const faltantes = [];
  for (const [nombre, papel] of pedidos) {
    const p = todos.find((x) => x.nombre === nombre);
    if (!p) faltantes.push(nombre);
    else if (!repos.some((r) => r.dir === p.dir)) repos.push({ nombre: p.nombre, dir: p.dir, papel, trabajo: dirTrabajo(p.nombre) });
  }
  for (const m of modulos) if (!repos.some((r) => r.dir === m.dir)) repos.push({ nombre: m.nombre, dir: m.dir, papel: 'modulo', trabajo: dirTrabajo(m.nombre) });
  return { repos, faltantes, escritura: false };
}

const esLegado = (registro) => !registro.rama;
const reposDe = (t) => (t.api && Array.isArray(t.api.repos) ? t.api.repos : []);
const conCambios = (t) => reposDe(t).filter((r) => r.archivos.length);
const nuevos = (t) => reposDe(t).filter((r) => !esLegado(r));

// Mientras la IA los edita, el código de la tarea está en las copias de trabajo; si no, en la carpeta de cada repo.
const carpetas = (extra) => (extra ? extra.repos.flatMap((r) => (extra.escritura ? [r.dir, r.trabajo] : [r.dir])) : []);
const carpetasEscritura = (extra) => (extra && extra.escritura ? extra.repos.map((r) => r.trabajo) : []);
const dirDe = (extra, r) => (extra && extra.escritura ? r.trabajo : r.dir);

// git de solo lectura en esas carpetas (y en sus copias de trabajo), con la forma exacta que se le indica al agente.
const comandoGit = (dir) => `git -C "${dir}"`;
const permitidas = (extra) => (extra ? extra.repos.flatMap((r) => [r.dir, r.trabajo]) : [])
  .flatMap((dir) => ['log', 'diff', 'show', 'status'].map((sub) => `Bash(${comandoGit(dir)} ${sub}:*)`));

// ¿El plan toca archivos de esos repos? (con su carpeta delante, <carpeta>/..., o con la ruta completa)
function planToca(plan, extra) {
  if (!plan || !extra || !extra.repos.length) return false;
  const prefijos = extra.repos.flatMap((r) => [`${r.nombre.toLowerCase()}/`, `${r.dir.replace(/\\/g, '/').toLowerCase()}/`]);
  return plan.pasos.flatMap((p) => p.archivos || [])
    .map((a) => String(a).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase())
    .some((a) => prefijos.some((p) => a.startsWith(p)));
}

// Rama desde la que se trabaja en el repo: en la que está su carpeta (o la principal si está en una rama ia/ o sin rama).
async function ramaBaseDe(dir) {
  const actual = await git.ramaActual(dir);
  if (actual !== 'HEAD' && !actual.startsWith('ia/')) return actual;
  const locales = await git.ramasLocales(dir);
  const base = ['main', 'master', 'develop'].find((x) => locales.includes(x));
  if (!base) throw new Error(`no sé desde qué rama trabajar en ${dir}: ponlo en su rama principal`);
  return base;
}

async function asegurarTrabajo(registro) {
  if (fs.existsSync(path.join(registro.trabajo, '.git'))) return;
  fs.mkdirSync(path.dirname(registro.trabajo), { recursive: true });
  await git.crearCopia(registro.dir, registro.trabajo, registro.base);
}

// Ejecuta fn con la copia de trabajo del repo en la rama de la tarea y la deja otra vez sin rama, para que la
// carpeta del repo pueda abrirla con "Probar en local".
async function enRamaDeTrabajo(registro, fn) {
  await asegurarTrabajo(registro);
  if ((await git.ramaActual(registro.trabajo)) === registro.rama) return fn();
  if ((await git.ramaActual(registro.dir)) === registro.rama) {
    throw new Error(`tu carpeta de ${registro.nombre} tiene abierta ${registro.rama}: vuelve a tu rama ahí`);
  }
  await git.cambiar(registro.trabajo, registro.rama);
  try {
    return await fn();
  } finally {
    await git.soltar(registro.trabajo).catch(() => {});
  }
}

// Lo que cambiaste a mano en la carpeta del repo mientras tenía abierta la rama de la tarea, en archivos que la
// tarea cambia, se commitea en esa rama con `mensaje`. Tus otros cambios sin commitear no se tocan. Devuelve las rutas.
async function commitearLoTuyo(repo, mensaje) {
  if ((await git.ramaActual(repo.dir)) !== repo.rama) return [];
  const { cambios } = await git.estado(repo.dir);
  if (!cambios.length) return [];
  const deLaTarea = new Set((await git.archivosCambiados(repo.dir, repo.base, repo.rama)).map((f) => f.ruta));
  const rutas = cambios.filter((f) => deLaTarea.has(f));
  await git.confirmarRutas(repo.dir, mensaje, rutas);
  return rutas;
}

// La copia de trabajo del repo queda en la rama de la tarea (se crea desde la rama base la primera vez).
async function prepararCopia(t, r, registro, mensajeAMano) {
  if (esLegado(registro)) {
    registro.base = await ramaBaseDe(r.dir);
    registro.rama = t.rama;
  }
  registro.trabajo = r.trabajo;
  await asegurarTrabajo(registro);
  const { cambios, sinSeguimiento } = await git.estado(registro.trabajo);
  if (cambios.length || sinSeguimiento.length) {
    throw new Error(`la copia de trabajo de ${r.nombre} (${registro.trabajo}) tiene cambios sin commitear`);
  }
  // Una rama solo puede estar abierta en una carpeta: si la estabas probando, lo que cambiaste ahí entra en la rama
  // y tu carpeta queda en el mismo commit sin rama (no cambia ningún archivo) mientras la IA la ajusta, y vuelve a
  // ella al terminar.
  let aMano = [];
  if ((await git.ramaActual(r.dir)) === registro.rama) {
    aMano = await commitearLoTuyo(registro, mensajeAMano);
    if (aMano.length) await anotarCommiteados(registro);
    registro.suelto = await git.sha(r.dir, 'HEAD');
    await git.soltar(r.dir);
  }
  if ((await git.ramaActual(registro.trabajo)) === registro.rama) return aMano;
  if (await git.existeRama(r.dir, registro.rama)) await git.cambiar(registro.trabajo, registro.rama);
  else await git.crearRama(registro.trabajo, registro.rama, registro.base);
  return aMano;
}

// Deja esos repos listos para esta ejecución. Devuelve el motivo si la IA solo podrá leerlos.
// Lo que commiteó de tus cambios a mano queda en ctx.api.aMano: [{ nombre, rutas }].
async function entrar(t, ctx, permitir, mensajeAMano) {
  const extra = ctx.api;
  if (!extra || !extra.repos.length) return null;
  if (!permitir) return 'el plan no los necesita';
  const ocupado = extra.repos.find((r) => ocupados.has(r.dir) && ocupados.get(r.dir) !== t.id);
  if (ocupado) return `${ocupado.nombre} lo está editando otra tarea`;
  if (!t.api) t.api = { repos: [] };
  const tomados = [];
  extra.aMano = [];
  try {
    for (const r of extra.repos) {
      let registro = reposDe(t).find((x) => x.dir === r.dir);
      if (!registro) {
        registro = { nombre: r.nombre, dir: r.dir, papel: r.papel, archivos: [] };
        t.api.repos.push(registro);
      }
      if (esLegado(registro) && registro.archivos.length) {
        throw new Error(`${r.nombre} tiene cambios sin commit de esta tarea hechos con una versión anterior del panel: commitéalos tú o quítalos ("Quitar estos cambios") para que la IA lo edite en su rama`);
      }
      ocupados.set(r.dir, t.id);
      tomados.push(r.dir);
      const aMano = await prepararCopia(t, r, registro, mensajeAMano);
      if (aMano.length) extra.aMano.push({ nombre: r.nombre, rutas: aMano });
    }
  } catch (e) {
    for (const dir of tomados) ocupados.delete(dir);
    return e.message;
  }
  extra.escritura = true;
  return null;
}

// Al terminar la ejecución: lo que quedó sin commitear (un agente cortado) se commitea con `mensaje`, las copias de
// trabajo sueltan la rama y tu carpeta vuelve a la rama si la estabas probando. Devuelve avisos para la tarea.
// También sirve después de un corte del panel (sin ctx.api.escritura): la copia que quedó en la rama se recupera igual.
async function salir(t, ctx, mensaje) {
  if (ctx.api) ctx.api.escritura = false;
  const avisos = [];
  for (const registro of nuevos(t)) {
    if (ocupados.has(registro.dir) && ocupados.get(registro.dir) !== t.id) continue;
    try {
      if (registro.trabajo && fs.existsSync(path.join(registro.trabajo, '.git')) && (await git.ramaActual(registro.trabajo)) === registro.rama) {
        if (mensaje && await git.confirmar(registro.trabajo, mensaje, [])) await anotarCommiteados(registro);
        await git.soltar(registro.trabajo);
      }
      if (registro.suelto) {
        const sha = registro.suelto;
        registro.suelto = null;
        if ((await git.ramaActual(registro.dir)) === 'HEAD' && (await git.sha(registro.dir, 'HEAD')) === sha) {
          try {
            await git.cambiar(registro.dir, registro.rama);
          } catch {
            avisos.push(`Tu carpeta de ${registro.nombre} quedó en un commit sin rama: tiene cambios que chocan con lo nuevo de ${registro.rama}. Guárdalos (commit o stash) y vuelve con: git -C "${registro.dir}" checkout ${registro.rama}`);
          }
        }
      }
    } catch (e) {
      avisos.push(`${registro.nombre}: ${e.message}`);
    }
    if (ocupados.get(registro.dir) === t.id) ocupados.delete(registro.dir);
  }
  return avisos;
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

// Foto de las copias de trabajo antes de que un agente las edite.
async function fotos(ctx) {
  if (!ctx.api || !ctx.api.escritura) return null;
  const r = {};
  for (const x of ctx.api.repos) r[x.trabajo] = await foto(x.trabajo);
  return r;
}

// Archivos de una carpeta que cambiaron respecto de la foto.
async function rutasCambiadas(dir, antes) {
  const despues = await foto(dir);
  const rutas = [];
  for (const ruta of new Set([...antes.keys(), ...despues.keys()])) {
    const a = antes.has(ruta) ? antes.get(ruta) : undefined;
    const d = despues.has(ruta) ? despues.get(ruta) : leerArchivo(dir, ruta);
    if (a !== undefined && hashDe(a) === hashDe(d)) continue;
    rutas.push(ruta);
  }
  return rutas;
}

// Lista de archivos que la tarea cambió en el repo (para mostrarlos): los de su rama respecto de la base.
async function anotarCommiteados(registro) {
  const cambiados = await git.archivosCambiados(registro.dir, registro.base, registro.rama).catch(() => []);
  registro.archivos = cambiados.map((f) => ({ ruta: f.ruta }));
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

// Lo que cambió en el API y no en su copia local, si el archivo era igual en los dos, se copia a la copia.
async function replicar(api, copia, rutas, previas, r) {
  for (const ruta of rutas) {
    const antesApi = normal(await textoAntes(api.trabajo, ruta, previas[api.trabajo]));
    const actualCopia = leerArchivo(copia.trabajo, ruta);
    const igual = antesApi === null ? !actualCopia : actualCopia && actualCopia.contenido && normal(actualCopia.contenido.toString('utf8')) === antesApi;
    if (!igual) {
      r.faltantes.push(ruta);
      continue;
    }
    const nuevo = leerArchivo(api.trabajo, ruta);
    const destino = path.join(copia.trabajo, ruta);
    if (nuevo && nuevo.contenido) {
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.writeFileSync(destino, nuevo.contenido);
    } else if (!nuevo && fs.existsSync(destino)) {
      fs.unlinkSync(destino);
    } else {
      r.faltantes.push(ruta);
      continue;
    }
    r.replicados.push(ruta);
  }
}

// Después de un agente: anota lo que cambió en cada repo, replica lo del API en su copia local y lo commitea en la
// rama de la tarea con `mensaje`. { tocados: [{ nombre, papel, rutas }], replicados, faltantes, copia, commits }
async function registrar(t, ctx, previas, mensaje) {
  const r = { tocados: [], replicados: [], faltantes: [], copia: null, commits: [] };
  if (!previas || !t.api) return r;
  const repos = nuevos(t).filter((x) => x.trabajo && previas[x.trabajo]);
  const rutasDe = {};
  for (const repo of repos) {
    rutasDe[repo.dir] = await rutasCambiadas(repo.trabajo, previas[repo.trabajo]);
    if (rutasDe[repo.dir].length) r.tocados.push({ nombre: repo.nombre, papel: repo.papel, rutas: rutasDe[repo.dir] });
  }
  const api = repos.find((x) => x.papel === 'api');
  const copia = repos.find((x) => x.papel === 'copia');
  if (api && copia) {
    r.copia = copia.nombre;
    await replicar(api, copia, rutasDe[api.dir].filter((x) => !rutasDe[copia.dir].includes(x)), previas, r);
  }
  for (const repo of repos) {
    if (!rutasDe[repo.dir].length && !(repo === copia && r.replicados.length)) continue;
    const sha = await git.confirmar(repo.trabajo, mensaje, []);
    if (sha) r.commits.push({ nombre: repo.nombre, sha });
    await anotarCommiteados(repo);
  }
  return r;
}

// Repo editable en esta ejecución al que pertenece una ruta que pidió un agente: con la carpeta del repo delante
// ("mi-api/ruta") o con la ruta completa de su carpeta o de su copia de trabajo. { repo, ruta } o null.
function repoDeRuta(t, ctx, pedida) {
  if (!ctx.api || !ctx.api.escritura) return null;
  const limpia = String(pedida).replace(/\\/g, '/').replace(/^\.\//, '');
  for (const repo of nuevos(t).filter((x) => x.trabajo && ctx.api.repos.some((r) => r.dir === x.dir))) {
    for (const prefijo of [repo.trabajo, repo.dir, repo.nombre]) {
      const p = `${prefijo.replace(/\\/g, '/').replace(/\/+$/, '')}/`;
      if (limpia.toLowerCase().startsWith(p.toLowerCase())) return { repo, ruta: limpia.slice(p.length) };
    }
  }
  return null;
}

// Los agentes no pueden borrar: quita de la copia de trabajo de esos repos los archivos que la IA agregó en la rama
// de la tarea (nunca uno que ya estaba en su rama base) y lo commitea ahí con `mensaje`. Lo que se quita del API se
// quita también de su copia local si la tarea lo agregó allí.
// { quitadas: [ruta], rechazadas: [{ ruta, motivo }], ajenas: [ruta que no es de esos repos], commits: [{ nombre, sha }] }
async function quitarNuevos(t, ctx, rutas, mensaje) {
  const r = { quitadas: [], rechazadas: [], ajenas: [], commits: [] };
  const agregados = new Map();
  const tocados = new Set();
  const quitar = async (repo, ruta) => {
    if ((await git.ramaActual(repo.trabajo)) !== repo.rama) return 'su copia de trabajo no está en la rama de la tarea';
    if (!agregados.has(repo)) {
      const enRama = (await git.archivosCambiados(repo.trabajo, repo.base, 'HEAD')).filter((f) => f.estado === 'A').map((f) => f.ruta);
      const { sinSeguimiento } = await git.estado(repo.trabajo);
      agregados.set(repo, new Set([...enRama, ...sinSeguimiento]));
    }
    if (!agregados.get(repo).has(ruta)) return 'solo se pueden quitar archivos que la IA agregó en esta rama';
    try {
      fs.unlinkSync(path.join(repo.trabajo, ruta));
    } catch (e) {
      return e.message;
    }
    tocados.add(repo);
    return null;
  };
  for (const pedida of rutas) {
    const x = repoDeRuta(t, ctx, pedida);
    if (!x) {
      r.ajenas.push(pedida);
      continue;
    }
    const ruta = path.relative(x.repo.trabajo, path.resolve(x.repo.trabajo, x.ruta)).replace(/\\/g, '/');
    const etiqueta = `${x.repo.nombre}/${ruta}`;
    const motivo = !ruta || ruta.startsWith('..') ? 'está fuera del repo' : await quitar(x.repo, ruta);
    if (motivo) {
      r.rechazadas.push({ ruta: etiqueta, motivo });
      continue;
    }
    r.quitadas.push(etiqueta);
    const copia = x.repo.papel === 'api' && nuevos(t).find((c) => c.papel === 'copia' && c.trabajo && ctx.api.repos.some((y) => y.dir === c.dir));
    if (copia && !(await quitar(copia, ruta))) r.quitadas.push(`${copia.nombre}/${ruta}`);
  }
  for (const repo of tocados) {
    const sha = await git.confirmar(repo.trabajo, mensaje, []);
    if (sha) r.commits.push({ nombre: repo.nombre, sha });
    await anotarCommiteados(repo);
  }
  return r;
}

const tieneCambios = (t) => conCambios(t).length > 0;

// Lo que la tarea cambió en esos repos, para el revisor y las preguntas: el diff de su rama o, en las tareas de
// antes, el de cada archivo contra cómo estaba.
async function textoCambios(t, max = 40000) {
  const partes = [];
  for (const repo of conCambios(t)) {
    if (!esLegado(repo)) {
      const cambios = await git.diff(repo.dir, repo.base, repo.rama);
      partes.push(`### ${repo.nombre} (${PAPELES[repo.papel] || ''}; rama ${repo.rama} desde ${repo.base}; carpeta ${repo.dir})`,
        '```diff', recortar(String(cambios.diff), max), '```');
      continue;
    }
    partes.push(`### ${repo.nombre} (${PAPELES[repo.papel] || ''}; sin commit en la carpeta ${repo.dir})`);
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
  return partes.length ? ['## Cambios de esta tarea en otros repos', ...partes].join('\n') : '';
}

// Junta los commits de trabajo de cada repo en uno solo con `asunto` (sin número de issue).
async function unificar(t, asunto) {
  const hechos = [];
  for (const repo of nuevos(t).filter((x) => x.archivos.length)) {
    if (!(await git.existeRama(repo.dir, repo.rama))) continue;
    const actuales = await git.commits(repo.dir, repo.base, repo.rama);
    if (!actuales.length || (actuales.length === 1 && actuales[0].mensaje === asunto)) continue;
    await enRamaDeTrabajo(repo, () => git.unificar(repo.trabajo, repo.base, asunto, ''));
    hechos.push({ nombre: repo.nombre, sha: (await git.sha(repo.dir, repo.rama)).slice(0, 9), unidos: actuales.length });
  }
  return hechos;
}

// "Probar en local": cada repo que la tarea cambió abre su rama en su carpeta (tus cambios sin commitear se
// conservan si no chocan). Si uno no puede, los que ya se abrieron vuelven a donde estaban.
async function probar(t) {
  const abiertos = [];
  try {
    for (const repo of nuevos(t).filter((x) => x.archivos.length)) {
      if (!(await git.existeRama(repo.dir, repo.rama))) continue;
      if (ocupados.has(repo.dir)) throw new Error(`La IA está editando ${repo.nombre}. Espera a que termine.`);
      const actual = await git.ramaActual(repo.dir);
      if (actual === repo.rama) continue;
      if (fs.existsSync(path.join(repo.trabajo, '.git')) && (await git.ramaActual(repo.trabajo)) === repo.rama) await git.soltar(repo.trabajo);
      try {
        await git.cambiar(repo.dir, repo.rama);
      } catch (e) {
        throw new Error(`No se pudo abrir ${repo.rama} en ${repo.nombre}: ${e.message}. Commitea o guarda (stash) tus cambios ahí y vuelve a probar.`);
      }
      repo.antesDeProbar = actual !== 'HEAD' && !actual.startsWith('ia/') ? actual : repo.base;
      abiertos.push(repo);
    }
  } catch (e) {
    for (const repo of abiertos) {
      await git.cambiar(repo.dir, repo.antesDeProbar).catch(() => {});
      repo.antesDeProbar = null;
    }
    throw e;
  }
  return abiertos.map((x) => x.nombre);
}

// Vuelve cada repo a la rama en la que estaba antes de "Probar en local".
async function volver(t) {
  const vueltos = [];
  for (const repo of nuevos(t)) {
    if (!repo.antesDeProbar) continue;
    if ((await git.ramaActual(repo.dir)) === repo.rama) {
      await git.cambiar(repo.dir, repo.antesDeProbar);
      vueltos.push(`${repo.nombre} → ${repo.antesDeProbar}`);
    }
    repo.antesDeProbar = null;
  }
  return vueltos;
}

// Antes de tocar el proyecto: la rama de cada repo queda en un solo commit `asunto` encima de su rama base. Si
// estabas probando la rama en la carpeta del repo, lo que cambiaste ahí en archivos de la tarea se commitea en la
// rama con `mensajeAMano` y la carpeta pasa a su rama base, donde la fusión la deja con el cambio incluido. Si algo
// impide fusionar uno (choca con cambios tuyos o con lo nuevo de su base), lanza el error y tus carpetas vuelven a
// la rama en la que estaban. Cada listo trae { repo, anterior, commit, devuelta, aMano }.
async function prepararFusion(t, asunto, mensajeAMano) {
  const listos = [];
  const devueltos = [];
  try {
    for (const repo of nuevos(t)) {
      if (!(await git.existeRama(repo.dir, repo.rama)) || !(await git.contarCommits(repo.dir, repo.base, repo.rama))) continue;
      if (ocupados.has(repo.dir)) throw new Error(`la IA está editando ${repo.nombre}`);
      if (!(await git.existeRama(repo.dir, repo.base))) throw new Error(`la rama ${repo.base} de ${repo.nombre} ya no existe`);
      const actual = await git.ramaActual(repo.dir);
      const aMano = actual === repo.rama ? await commitearLoTuyo(repo, mensajeAMano) : [];
      if (actual === repo.base) {
        const { cambios, sinSeguimiento } = await git.estado(repo.dir);
        const sucios = new Set([...cambios, ...sinSeguimiento]);
        const choques = (await git.archivosCambiados(repo.dir, repo.base, repo.rama)).map((f) => f.ruta).filter((f) => sucios.has(f));
        if (choques.length) {
          throw new Error(`${repo.nombre} tiene cambios sin commitear en ${choques.join(', ')}, que esta tarea también cambia. Commitéalos o guárdalos (stash) y vuelve a fusionar`);
        }
      }
      if (actual === repo.rama) {
        try {
          await git.cambiar(repo.dir, repo.base);
        } catch (e) {
          throw new Error(`no se pudo pasar tu carpeta de ${repo.nombre} de ${repo.rama} a ${repo.base} (${e.message}). Commitea o guarda (stash) tus cambios ahí y vuelve a fusionar`);
        }
        devueltos.push(repo);
      }
      const anterior = await git.sha(repo.dir, repo.base);
      await enRamaDeTrabajo(repo, async () => {
        const actuales = await git.commits(repo.trabajo, repo.base, repo.rama);
        if (actuales.length > 1 || actuales[0].mensaje !== asunto || await git.tieneDescripcion(repo.trabajo, repo.rama)) {
          await git.unificar(repo.trabajo, repo.base, asunto, '');
        }
        if ((await git.baseComun(repo.trabajo, repo.base, 'HEAD')) !== anterior) {
          const r = await git.rebasar(repo.trabajo, repo.base);
          if (!r.ok) {
            throw new Error(`${repo.base} de ${repo.nombre} tiene cambios nuevos que chocan con esta tarea en ${r.conflictos.join(', ')}. Resuélvelo a mano (git -C "${repo.trabajo}" rebase ${repo.base} con la rama ${repo.rama}) y vuelve a fusionar`);
          }
        }
      });
      listos.push({ repo, anterior, commit: await git.sha(repo.dir, repo.rama), devuelta: actual === repo.rama, aMano });
    }
  } catch (e) {
    await volverARama(devueltos);
    throw e;
  }
  return listos;
}

// Las carpetas que se pasaron a su rama base para fusionar vuelven a la rama de la tarea (si la fusión no siguió).
async function volverARama(repos) {
  for (const repo of repos) {
    if ((await git.ramaActual(repo.dir).catch(() => null)) === repo.base) await git.cambiar(repo.dir, repo.rama).catch(() => {});
  }
}

const cancelarFusion = (listos) => volverARama(listos.filter((x) => x.devuelta).map((x) => x.repo));

// Lleva cada rama preparada a su rama base (fast-forward) y la borra. { hechos, fallos }
async function completarFusion(t, listos, asunto) {
  const hechos = [];
  const fallos = [];
  for (const { repo, anterior, commit } of listos) {
    try {
      const actual = await git.ramaActual(repo.dir);
      if (actual === repo.base) {
        await git.avanzarRapido(repo.dir, repo.rama);
      } else {
        await git.moverRama(repo.dir, repo.base, commit, anterior);
        if (actual === repo.rama) await git.cambiar(repo.dir, repo.base);
      }
      await git.eliminarRama(repo.dir, repo.rama).catch(() => {});
      repo.antesDeProbar = null;
      hechos.push({ nombre: repo.nombre, dir: repo.dir, base: repo.base, rama: repo.rama, commit, corto: commit.slice(0, 9), anterior, asunto, subida: false });
    } catch (e) {
      fallos.push(`${repo.nombre}: ${e.message}`);
    }
  }
  return { hechos, fallos };
}

// "Deshacer fusión" en esos repos: comprueba que se puede (sin tocar nada) y lo hace. Como en el proyecto, la carpeta
// del repo queda en la rama de la tarea (mismo contenido) y su rama base vuelve a como estaba.
async function comprobarDeshacer(fusionados) {
  for (const f of fusionados) {
    if ((await git.sha(f.dir, f.base)) !== f.commit) throw new Error(`${f.base} de ${f.nombre} ya tiene otros commits después de la fusión; deshazla a mano si hace falta`);
    if (await git.estaEnRemoto(f.dir, f.commit)) throw new Error(`el commit de ${f.nombre} ya se subió: deshacerlo desde aquí dejaría su rama distinta del remoto`);
  }
}

async function deshacerFusion(t, fusionados) {
  for (const f of fusionados) {
    const registro = nuevos(t).find((x) => x.dir === f.dir);
    let rama = f.rama;
    if ((await git.sha(f.dir, rama)) !== f.commit) {
      for (let n = 2; await git.existeRama(f.dir, rama); n++) rama = `${f.rama}-${n}`;
      await git.ramaEn(f.dir, rama, f.commit);
    }
    if ((await git.ramaActual(f.dir)) === f.base) {
      await git.cambiar(f.dir, rama);
      if (registro) registro.antesDeProbar = f.base;
    }
    await git.moverRama(f.dir, f.base, f.anterior, f.commit);
    if (registro) registro.rama = rama;
  }
}

// "Quitar estos cambios": borra la rama de la tarea en cada repo (tu rama base no se tocó) y, en las tareas de
// antes, devuelve los archivos a como estaban. No toca lo que cambiaste después.
async function quitar(t) {
  const ocupado = reposDe(t).find((r) => ocupados.has(r.dir));
  if (ocupado) throw new Error(`La IA está editando ${ocupado.nombre}. Espera a que termine.`);
  const revertidos = [];
  const omitidos = [];
  for (const repo of reposDe(t)) {
    if (!esLegado(repo)) {
      if (!repo.archivos.length) continue;
      if ((await git.ramaActual(repo.dir)) === repo.rama) {
        omitidos.push(`${repo.nombre} (tienes abierta ${repo.rama} en su carpeta: vuelve a tu rama ahí)`);
        continue;
      }
      if (fs.existsSync(path.join(repo.trabajo, '.git')) && (await git.ramaActual(repo.trabajo)) === repo.rama) await git.soltar(repo.trabajo);
      if (await git.existeRama(repo.dir, repo.rama)) await git.eliminarRama(repo.dir, repo.rama);
      revertidos.push(`${repo.nombre} (rama ${repo.rama})`);
      repo.archivos = [];
      continue;
    }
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
  if (!reposDe(t).some((r) => esLegado(r) && r.archivos.length)) eliminarRespaldos(t.id);
  return { revertidos, omitidos };
}

// Borra la rama de la tarea en cada repo si ya está entera en su base (o si `todas`, aunque no lo esté), salvo
// la que tengas abierta en su carpeta. Devuelve los nombres de los repos donde la borró.
async function borrarRamas(t, todas = false) {
  const borradas = [];
  for (const repo of nuevos(t)) {
    if (ocupados.has(repo.dir) || !(await git.existeRama(repo.dir, repo.rama))) continue;
    if ((await git.ramaActual(repo.dir)) === repo.rama) continue;
    if (!todas && !(await git.esAncestro(repo.dir, repo.rama, repo.base))) continue;
    if (fs.existsSync(path.join(repo.trabajo, '.git')) && (await git.ramaActual(repo.trabajo)) === repo.rama) await git.soltar(repo.trabajo);
    await git.eliminarRama(repo.dir, repo.rama);
    borradas.push(repo.nombre);
  }
  return borradas;
}

// Repos que tienen abierta en su carpeta la rama de la tarea (por ejemplo, porque la estás probando).
async function ramasAbiertas(t) {
  const abiertas = [];
  for (const repo of nuevos(t)) {
    if ((await git.ramaActual(repo.dir).catch(() => null)) === repo.rama) abiertas.push(repo.nombre);
  }
  return abiertas;
}

function eliminarRespaldos(id) {
  fs.rmSync(dirRespaldos(id), { recursive: true, force: true });
}

// Al repetir una tarea, sus cambios sin commit de versiones anteriores del panel (y cómo estaban antes) pasan a la nueva.
function moverRespaldos(deId, aId) {
  if (fs.existsSync(dirRespaldos(deId))) fs.renameSync(dirRespaldos(deId), dirRespaldos(aId));
}

module.exports = {
  PAPELES, resolver, carpetas, carpetasEscritura, dirDe, conCambios, comandoGit, permitidas, planToca, entrar, salir,
  fotos, registrar, quitarNuevos, tieneCambios, textoCambios, unificar, probar, volver, prepararFusion, cancelarFusion, completarFusion,
  comprobarDeshacer, deshacerFusion, quitar, borrarRamas, ramasAbiertas, eliminarRespaldos, moverRespaldos,
};
