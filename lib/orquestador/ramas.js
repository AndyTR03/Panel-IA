// Entrar y salir de la rama de la tarea en su carpeta, commits del panel y cambios del API en su propia rama.
const fs = require('fs');
const path = require('path');
const { configProyecto } = require('../config');
const proyectos = require('../proyectos');
const git = require('../git');
const tareas = require('../tareas');
const reposExtra = require('../repos-extra');
const front = require('../front');
const { ErrorTarea } = require('./errores');
const { mensajeOtros } = require('./formato-commit');
const { activos, MAX_PUESTOS, clavePuesto, fusionEnCurso, dirCopia } = require('./puestos');
const { ahora, urlLocal, avisar } = require('./comun');
const { mismaCarpeta } = require('./contexto');
const { esSalida } = require('./verificaciones');

// Ejecuta fn con el proyecto en `rama` y luego vuelve a donde estaba.
// En la copia de trabajo esa rama puede estar abierta en tu carpeta: se usa su commit, sin rama, y ahí se queda.
async function enRama(cwd, rama, fn, copia = false) {
  const actual = await git.ramaActual(cwd);
  if (actual === rama) return fn();
  const { cambios } = await git.estado(cwd);
  if (cambios.length) {
    throw new ErrorTarea(`Para analizar hay que pasar a la rama ${rama}, pero ${copia ? `la copia de trabajo (${cwd})` : 'el proyecto'} tiene ${cambios.length} archivo(s) con cambios sin commitear.`);
  }
  if (copia) {
    await git.soltar(cwd, rama);
    return fn();
  }
  const volverA = actual === 'HEAD' ? await git.shaActual(cwd) : actual;
  await git.cambiar(cwd, rama);
  try {
    return await fn();
  } finally {
    await git.cambiar(cwd, volverA).catch(() => {});
  }
}

// Pone el proyecto en la rama de la tarea (que ya existe) para seguir trabajando en ella.
// Archivos que genera la compilación del front (algunos proyectos los versionan).
const salidasCompilacion = (ctx) => front.salidas(ctx.cfg);

// Si lo único sin commitear son archivos compilados (por ejemplo, porque compilaste para probar), se
// descartan: el panel vuelve a compilar. Cualquier otro cambio tuyo sigue bloqueando, para no perderlo.
async function limpiarCompilados(t, ctx) {
  if (!ctx.cfg.compilar) return;
  const { cambios } = await git.estado(ctx.cwd);
  if (!cambios.length) return;
  const salidas = salidasCompilacion(ctx);
  if (!cambios.every((f) => salidas.some((s) => f === s || f.startsWith(s)))) return;
  await git.descartar(ctx.cwd, cambios);
  tareas.registrar(t.id, t.etapaActual || 'preparar', 'info',
    `Se descartaron archivos compilados sin commitear (${cambios.join(', ')}): el panel vuelve a compilar.`);
}

async function entrarEnRama(t, ctx) {
  await limpiarCompilados(t, ctx);
  const { cambios, sinSeguimiento } = await git.estado(ctx.cwd);
  if (cambios.length) {
    throw new ErrorTarea(`${ctx.copia ? `La copia de trabajo (${ctx.cwd})` : t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 5).join(', ')}${cambios.length > 5 ? '…' : ''}). Haz commit o stash y vuelve a intentar.`);
  }
  const actual = await git.ramaActual(ctx.cwd);
  // La copia de trabajo descansa sin rama (detached HEAD): así no le quita ninguna a tu carpeta.
  if (actual === 'HEAD' && !ctx.copia) throw new ErrorTarea('El proyecto está en un commit suelto (detached HEAD). Cambia a una rama y vuelve a intentar.');
  if (!(await git.existeRama(ctx.cwd, t.rama))) throw new ErrorTarea(`La rama ${t.rama} ya no existe.`);
  tareas.guardarPrevios(t.id, sinSeguimiento);
  t.ramaOriginal = ctx.copia ? null : actual;
  if (actual !== t.rama) {
    if (ctx.copia) await liberarRama(t, ctx);
    await git.cambiar(ctx.cwd, t.rama);
  }
  ctx.enRama = true; // desde aquí, lo que quede sin commitear en la rama es trabajo de la IA
  await entrarApi(t, ctx, t.etapaActual || 'preparar');
}

// Una rama solo puede estar abierta en una carpeta. Si la estabas probando en la tuya, tu carpeta pasa al mismo
// commit sin rama (no cambia ningún archivo) mientras la IA la ajusta en la copia; al terminar vuelve a ella.
async function liberarRama(t, ctx) {
  // Otra copia la dejó abierta si el panel se cerró a mitad de una tarea que ahora sigue en esta copia.
  for (let i = 1; i <= MAX_PUESTOS; i++) {
    const otra = dirCopia(t.proyecto, i);
    if (mismaCarpeta(otra, ctx.cwd) || activos.has(clavePuesto(t.proyecto, i)) || !fs.existsSync(path.join(otra, '.git'))) continue;
    if ((await git.ramaActual(otra).catch(() => null)) === t.rama) await git.soltar(otra);
  }
  const dir = ctx.proyecto.dir;
  if ((await git.ramaActual(dir)) !== t.rama) return;
  t.proyectoSuelto = { sha: await git.sha(dir, 'HEAD') };
  tareas.guardar(t);
  await git.soltar(dir);
  tareas.registrar(t.id, t.etapaActual || 'comentarios', 'info', `Tu carpeta estaba en ${t.rama}: queda en el mismo commit sin rama (no cambia ningún archivo) y vuelve a ${t.rama} cuando la IA termine.`);
}

// Devuelve tu carpeta a la rama de la tarea, ya con lo que hizo la IA. Si mientras tanto cambiaste de rama, no se toca.
async function devolverRama(t, ctx) {
  const suelto = t.proyectoSuelto;
  if (!suelto) return;
  t.proyectoSuelto = null;
  // Se está fusionando en tu carpeta: la fusión la deja en tu rama base, no hay que tocarla.
  if (fusionEnCurso(t.proyecto)) return;
  const dir = ctx.proyecto.dir;
  if ((await git.ramaActual(dir)) !== 'HEAD' || (await git.sha(dir, 'HEAD')) !== suelto.sha) return;
  await descartarCompilados(t.proyecto);
  try {
    await git.cambiar(dir, t.rama);
    tareas.registrar(t.id, 'finalizar', 'info', `Tu carpeta volvió a ${t.rama}, ya con lo nuevo: pruébala en ${urlLocal(t.proyecto)}.`);
  } catch (e) {
    avisar(t, `Tu carpeta quedó en un commit sin rama: tiene cambios que chocan con lo nuevo de ${t.rama}. Guárdalos (commit o stash) y vuelve con: git checkout ${t.rama}`);
  }
}

// Commit de lo que cambió desde el último commit, sin tocar los archivos que ya estaban sin seguimiento.
// Lo que cambie en el API no se commitea: eso lo haces tú.
function crearCommit(t, ctx) {
  const previos = tareas.leerPrevios(t.id);
  return async (mensaje, idEtapa) => {
    const sha = await git.confirmar(ctx.cwd, mensaje, previos);
    if (sha) {
      t.commits.push({ sha, mensaje, etapa: idEtapa, fecha: ahora() });
      tareas.registrar(t.id, idEtapa, 'commit', `${sha} ${mensaje}`);
    } else {
      tareas.registrar(t.id, idEtapa, reposExtra.tieneCambios(t) ? 'info' : 'aviso', 'No hubo cambios para commitear en el proyecto.');
    }
    tareas.guardar(t);
    return sha;
  };
}

// El API solo se puede editar si el plan lo toca, si la tarea ya lo cambió o en un ajuste que pides tú.
async function entrarApi(t, ctx, idEtapa) {
  if (!ctx.api) return;
  const permitir = t.fase === 'comentarios' || reposExtra.planToca(t.plan, ctx.api) || reposExtra.tieneCambios(t);
  const motivo = await reposExtra.entrar(t, ctx, permitir, mensajeOtros(t, 'cambios hechos a mano'));
  for (const x of ctx.api.aMano || []) {
    tareas.registrar(t.id, idEtapa, 'commit', `${x.nombre}: lo que cambiaste a mano en ${x.rutas.join(', ')} se commiteó en ${t.rama}.`);
  }
  if (motivo) {
    ctx.api.motivo = motivo;
    const nombres = ctx.api.repos.map((x) => x.nombre).join(', ');
    if (permitir) avisar(t, `${motivo}: en esta ejecución la IA solo puede leer ${nombres}.`);
    else tareas.registrar(t.id, idEtapa, 'info', `El plan no toca ${nombres}: en esta tarea la IA solo puede leer esas carpetas.`);
  } else {
    tareas.registrar(t.id, idEtapa, 'info', `La IA puede editar ${ctx.api.repos.map((x) => x.nombre).join(', ')} en sus copias de trabajo (rama ${t.rama}; el commit va sin el número del issue).`);
  }
  tareas.guardar(t);
}

// Si lo único sin commitear en el proyecto es lo compilado del front (por ejemplo, porque compilaste para
// probar), se descarta para poder cambiar de rama: cada rama del panel ya trae su compilación.
async function descartarCompilados(nombre) {
  const proyecto = proyectos.obtener(nombre);
  const ctx = { cfg: configProyecto(nombre), cwd: proyecto.dir };
  if (!ctx.cfg.compilar) return [];
  const { cambios } = await git.estado(ctx.cwd);
  if (!cambios.length || !cambios.every((f) => esSalida(ctx, f))) return [];
  await git.descartar(ctx.cwd, cambios);
  return cambios;
}

module.exports = { enRama, limpiarCompilados, entrarEnRama, devolverRama, crearCommit, entrarApi, descartarCompilados };
