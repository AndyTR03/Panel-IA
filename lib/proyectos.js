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
  const { excluir } = proyectosConfig();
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
      return {
        nombre: d.name,
        dir,
        git: Boolean(git),
        rama: git ? leerRama(git) : null,
        remoto: analizarRemoto(urlRemoto),
        tipos: detectarTipos(dir),
      };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
}

function obtener(nombre) {
  const proyecto = listar().find((p) => p.nombre === nombre);
  if (!proyecto) throw new ErrorHttp(404, `No existe el proyecto "${nombre}" en ${config.www} (o está excluido).`);
  if (!proyecto.git) throw new ErrorHttp(400, `El proyecto "${nombre}" no tiene git. Inicializa el repositorio antes de usarlo aquí.`);
  return proyecto;
}

module.exports = { listar, obtener, analizarRemoto };
