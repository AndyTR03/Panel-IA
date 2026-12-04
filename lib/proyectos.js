// Descubre los proyectos de la carpeta www de Laragon leyendo .git directamente (rápido, sin ejecutar git).
const fs = require('fs');
const path = require('path');
const { config, proyectosConfig } = require('./config');
const { ErrorHttp } = require('./util');

function dirGit(dirProyecto) {
  const ruta = path.join(dirProyecto, '.git');
  try {
    const info = fs.statSync(ruta);
    if (info.isDirectory()) return ruta;
    // .git puede ser un archivo "gitdir: ..." (worktrees y submódulos)
    const m = fs.readFileSync(ruta, 'utf8').match(/^gitdir:\s*(.+)$/m);
    return m ? path.resolve(dirProyecto, m[1].trim()) : null;
  } catch {
    return null;
  }
}

function leerRemoto(git) {
  let texto;
  try { texto = fs.readFileSync(path.join(git, 'config'), 'utf8'); } catch { return null; }
  const seccion = texto.split(/^\[/m).find((s) => /^remote\s+"origin"\]/.test(s));
  const m = seccion && seccion.match(/^\s*url\s*=\s*(.+)$/m);
  return m ? m[1].trim() : null;
}

function leerRama(git) {
  try {
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    return m ? m[1] : 'HEAD';
  } catch {
    return null;
  }
}

// https://usuario@host/grupo/repo.git (con o sin clave) · git@host:grupo/repo.git · ssh://git@host:22/grupo/repo.git
function analizarRemoto(url) {
  if (!url) return null;
  let host;
  let ruta;
  let m = url.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i);
  if (m) [, host, ruta] = m;
  else if ((m = url.match(/^(?:[^@]+@)?([^:]+):(.+?)(?:\.git)?\/?$/))) [, host, ruta] = m;
  else return { url, host: null, ruta: null, tipo: null, web: null };
  const tipo = /(^|\.)github\.com$/i.test(host) ? 'github' : 'gitlab';
  return { host, ruta, tipo, web: `https://${host}/${ruta}` };
}

// Ruta del proyecto donde se crean los issues, si no es el del remoto origin: "issues" en config/proyectos.json,
// como ruta ("grupo/subgrupo/repo" en GitLab, "dueño/repo" en GitHub) o como URL. null si están en el mismo repo.
function rutaIssuesAparte(cfg) {
  const valor = String((cfg && cfg.issues) || '').trim();
  if (!valor) return null;
  const ruta = /:\/\/|@/.test(valor) ? (analizarRemoto(valor) || {}).ruta : valor.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  return ruta || null;
}

// Remoto que se usa para leer los issues (y sus etiquetas, autores e imágenes): el mismo servidor que origin.
function remotoDeIssues(remoto, cfg) {
  const ruta = rutaIssuesAparte(cfg);
  if (!ruta || !remoto || !['gitlab', 'github'].includes(remoto.tipo) || !remoto.host) return remoto;
  return { ...remoto, ruta, web: `https://${remoto.host}/${ruta}` };
}

function detectarTipos(dir) {
  const existe = (archivo) => fs.existsSync(path.join(dir, archivo));
  const tipos = [];
  if (existe('artisan')) tipos.push('laravel');
  else if (existe('composer.json')) tipos.push('php');
  if (existe('wp-config.php') || existe('wp-content')) tipos.push('wordpress');
  if (existe('package.json')) tipos.push('node');
  try {
    const hayModulosOdoo = fs.readdirSync(dir, { withFileTypes: true })
      .some((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, '__manifest__.py')));
    if (hayModulosOdoo || existe('odoo-bin')) tipos.push('odoo');
  } catch { /* sin acceso */ }
  if (existe('phpunit.xml') || existe('phpunit.xml.dist')) tipos.push('phpunit');
  return tipos;
}

function listar() {
  const { excluir, proyectos: cfgs } = proyectosConfig();
  const excluidos = new Set(excluir.map((n) => n.toLowerCase()));
  let entradas = [];
  try { entradas = fs.readdirSync(config.www, { withFileTypes: true }); } catch { return []; }
  return entradas
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .filter((d) => !excluidos.has(d.name.toLowerCase()))
    .filter((d) => path.resolve(config.www, d.name).toLowerCase() !== config.raiz.toLowerCase())
    .map((d) => {
      const dir = path.join(config.www, d.name);
      const git = dirGit(dir);
      const urlRemoto = git ? leerRemoto(git) : null;
      const remoto = analizarRemoto(urlRemoto);
      return {
        nombre: d.name,
        dir,
        git: Boolean(git),
        rama: git ? leerRama(git) : null,
        remoto,
        remotoIssues: remotoDeIssues(remoto, cfgs[d.name]),
        tipos: detectarTipos(dir),
      };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
}

function obtener(nombre) {
  const proyecto = listar().find((p) => p.nombre === nombre);
  if (!proyecto) throw new ErrorHttp(404, `No existe el proyecto "${nombre}" en ${config.www} (o está excluido).`);
  if (!proyecto.git) throw new ErrorHttp(400, `El proyecto "${nombre}" todavía no está preparado: púlsalo en la lista y elige "Preparar".`);
  return proyecto;
}

// Un proyecto que llegó como .zip (sin git) queda listo para el panel: se crea su historial con todo lo que tiene
// como "versión inicial". Así la IA puede trabajar en una rama aparte y siempre se puede volver atrás.
async function prepararGit(nombre) {
  const { ejecutar } = require('./util');
  const proyecto = listar().find((p) => p.nombre === nombre);
  if (!proyecto) throw new ErrorHttp(404, `No existe el proyecto "${nombre}" en ${config.www}.`);
  if (proyecto.git) return { ok: true };
  const dir = proyecto.dir;
  // Lo que se instala o es privado no entra al historial (si el proyecto no trae su propia lista).
  const ignorar = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignorar)) fs.writeFileSync(ignorar, '/vendor/\n/node_modules/\n.env\n*.log\n');
  const git = async (args) => {
    const r = await ejecutar('git', args, { cwd: dir, timeoutMs: 300000 });
    if (r.codigo !== 0) throw new ErrorHttp(500, `No se pudo preparar "${nombre}": ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    return r.stdout.trim();
  };
  await git(['init', '-q']);
  await git(['add', '-A']);
  // Si git todavía no sabe quién eres, el primer commit va a nombre del panel (solo en este proyecto).
  const nombreGit = (await ejecutar('git', ['config', 'user.name'], { cwd: dir })).stdout.trim();
  const correoGit = (await ejecutar('git', ['config', 'user.email'], { cwd: dir })).stdout.trim();
  const identidad = nombreGit && correoGit ? [] : ['-c', 'user.name=Panel IA', '-c', 'user.email=panel-ia@localhost'];
  await git([...identidad, 'commit', '-q', '--allow-empty', '-m', 'Versión inicial']);
  return { ok: true };
}

module.exports = { listar, obtener, prepararGit, analizarRemoto, rutaIssuesAparte };
