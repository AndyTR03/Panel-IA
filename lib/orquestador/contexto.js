// El contexto de una tarea (ctx): carpeta donde trabaja, ajustes del proyecto, PHP y Node que usa, usuario de
// prueba y entorno de los agentes.
const fs = require('fs');
const path = require('path');
const { config, configProyecto } = require('../config');
const { entornoConRuta } = require('../util');
const proyectos = require('../proyectos');
const mapa = require('../mapa');
const navegador = require('../navegador');
const documentacion = require('../documentacion');
const memoria = require('../memoria');
const reposExtra = require('../repos-extra');
const modulos = require('../modulos');
const { NAVEGAR } = require('../herramientas');
const { elegirPhp, dirNodeLaragon } = require('../php');
const { dirCopia } = require('./puestos');

function prepararContexto(t) {
  const proyecto = proyectos.obtener(t.proyecto);
  const cfg = configProyecto(t.proyecto);
  const dirPuesto = dirCopia(proyecto.nombre, t.puesto || 1);
  const copia = !t.enCarpeta && cfg.copia && fs.existsSync(path.join(dirPuesto, '.git')) ? dirPuesto : null;
  const cwd = copia || proyecto.dir;
  const php = elegirPhp(proyecto.dir, cfg.php);
  const valido = php && !php.error ? php : null;
  const todos = proyectos.listar();
  const pedidos = Array.isArray(cfg.relacionados) ? cfg.relacionados : [];
  const relacionados = pedidos
    .map((nombre) => todos.find((p) => p.nombre === nombre && p.nombre !== proyecto.nombre))
    .filter(Boolean)
    .map((p) => ({ nombre: p.nombre, dir: p.dir }));
  const faltantes = pedidos.filter((n) => !relacionados.some((r) => r.nombre === n));
  // Una tarea traída de otro proyecto puede leer ese proyecto (y su git) para ver lo que se hizo allá.
  const origen = t.migrada && fs.existsSync(t.migrada.dir) && !relacionados.some((r) => mismaCarpeta(r.dir, t.migrada.dir))
    ? { nombre: t.migrada.desde, dir: t.migrada.dir } : null;
  if (origen) relacionados.push(origen);
  // También el git de los otros repos que cambió allá (el API, un módulo), para ver sus ramas.
  const dirsOrigen = t.migrada ? [t.migrada.dir, ...t.antecedentes.flatMap((a) => (a.otros || []).map((o) => o.dir))] : [];
  const gitOrigen = [...new Set(dirsOrigen)].filter((d) => fs.existsSync(d))
    .flatMap((d) => ['log', 'diff', 'show'].map((sub) => `Bash(${reposExtra.comandoGit(d)} ${sub}:*)`));
  // En tu carpeta: la copia no tiene los módulos instalados aparte (git los ignora).
  let modulosProyecto = null;
  try {
    modulosProyecto = modulos.detectar(proyecto.dir);
  } catch (e) {
    console.error(`No se pudieron leer los módulos de ${proyecto.nombre}: ${e.message}`);
  }
  const api = reposExtra.resolver(cfg, modulosProyecto ? modulosProyecto.externos.filter((x) => x.fuente).map((x) => x.fuente) : []);
  if (api) faltantes.push(...api.faltantes);
  const editables = new Set(api ? api.repos.map((x) => x.dir) : []);
  let mapaProyecto = null;
  try {
    mapaProyecto = mapa.generar({ ...proyecto, dir: cwd });
  } catch (e) {
    console.error(`No se pudo generar el mapa de ${proyecto.nombre}: ${e.message}`);
  }
  let docs = null;
  try {
    docs = documentacion.indice(proyecto.nombre);
  } catch (e) {
    console.error(`No se pudo leer la documentación de ${proyecto.nombre}: ${e.message}`);
  }
  return {
    proyecto,
    cfg,
    cwd,
    copia: Boolean(copia),
    mapa: mapaProyecto,
    modulos: modulosProyecto,
    framework: modulos.framework(cwd),
    docs,
    // La memoria está en la carpeta real del proyecto aunque se trabaje en la copia.
    memoria: memoria.indice(proyecto.dir),
    php: valido,
    avisos: [
      php && php.error ? php.error : null,
      faltantes.length ? `No encontré estos repos relacionados en ${config.www}: ${faltantes.join(', ')}.` : null,
    ].filter(Boolean),
    relacionados: relacionados.filter((x) => !editables.has(x.dir)),
    api: api && api.repos.length ? api : null,
    // El agente, las pruebas, las verificaciones y la compilación ven primero el PHP que corresponde al
    // proyecto y el Node que tiene activo Laragon.
    // PANEL_PROYECTO_DIR: la herramienta de consultas a la base usa los datos de conexión de este proyecto.
    // PANEL_PROYECTO: la herramienta del navegador (herramientas/agentes/navegar.js) toma de ahí el usuario de prueba y la
    // empresa de prueba con guardado.
    env: { ...entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), valido ? valido.dir : null), PANEL_PROYECTO_DIR: proyecto.dir, PANEL_LARAGON_DIR: config.laragon, PANEL_PROYECTO: proyecto.nombre },
    permitidasExtra: [...(cfg.pruebas ? [`Bash(${cfg.pruebas}:*)`] : []), ...reposExtra.permitidas(api), ...gitOrigen,
      ...(configQa({ cfg }) ? [`Bash(${NAVEGAR}:*)`] : [])],
  };
}

// Si el agente edita el API de la empresa de prueba, la herramienta del navegador lo sirve desde su copia de trabajo
// para probar con lo que el agente cambió allí.
function entornoAgente(ctx, editaApi) {
  const repoQa = ctx.cfg.qa && ctx.cfg.qa.guardado && ctx.cfg.qa.guardado.api ? ctx.cfg.qa.guardado.api.repo : null;
  const r = editaApi && repoQa ? ctx.api.repos.find((x) => x.nombre === repoQa) : null;
  // Los agentes no hacen commits: su git status o git diff no toma el bloqueo del índice, así no choca con un commit
  // del panel que corre a la vez (la revisión independiente corre mientras se prueba la rama).
  const env = { ...(ctx.env || process.env), GIT_OPTIONAL_LOCKS: '0' };
  return r ? { ...env, PANEL_API_DIR: reposExtra.dirDe(ctx.api, r) } : env;
}

const mismaCarpeta = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Usuario de prueba para el navegador (config/proyectos.json → "qa": { host, usuario, clave }). Sin él (o con
// NAVEGADOR=no, o sin playwright-core) no se abre el navegador.
function configQa(ctx) {
  const qa = ctx.cfg.qa;
  if (!config.navegador || !navegador.disponible() || !qa || !qa.host || !qa.usuario || !qa.clave) return null;
  return qa;
}

// Contexto mínimo (carpeta, PHP y Node del proyecto) para poner al día o fusionar sin una etapa de la IA.
function contextoLigero(t) {
  const proyecto = proyectos.obtener(t.proyecto);
  const cfg = configProyecto(t.proyecto);
  const php = elegirPhp(proyecto.dir, cfg.php);
  const phpDir = php && !php.error ? php.dir : null;
  return { proyecto, cfg, cwd: proyecto.dir, env: entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), phpDir) };
}

module.exports = { prepararContexto, entornoAgente, configQa, mismaCarpeta, contextoLigero };
