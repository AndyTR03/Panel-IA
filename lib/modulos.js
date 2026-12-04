// Módulos de un proyecto Laravel (modules/<Nombre>/module.json). Separa los que están en el repo de los que se
// instalan aparte (git los ignora) y busca en Laragon el repo con el código de estos últimos, por el "name" de su
// module.json. Así la IA sabe dónde va un cambio de módulo sin configurarlo a mano.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { config } = require('./config');

const leerJson = (ruta) => { try { return JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch { return null; } };
const esRepo = (dir) => fs.existsSync(path.join(dir, '.git'));
const carpetas = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
  } catch {
    return [];
  }
};

// Repos de www (hasta dos niveles, p. ej. Apps-Pro3/CRM) con module.json. Las subcarpetas de un proyecto no se
// revisan: son suyas. Solo repos git, para que la IA pueda editarlos y el panel deshacer lo que cambió.
function fuentes() {
  const r = [];
  const revisar = (dir, nombre) => {
    const m = leerJson(path.join(dir, 'module.json'));
    if (m && m.name && esRepo(dir)) r.push({ clave: String(m.name).toLowerCase(), nombre, dir, version: m.version || null });
  };
  for (const a of carpetas(config.www)) {
    const dirA = path.join(config.www, a);
    revisar(dirA, a);
    if (esRepo(dirA)) continue;
    for (const b of carpetas(dirA)) revisar(path.join(dirA, b), `${a}/${b}`);
  }
  return r;
}

// { internos: ['Account', ...], externos: [{ nombre, instalado, fuente: { nombre, dir, version } | null }] } o null.
function detectar(dirProyecto) {
  const base = path.join(dirProyecto, 'modules');
  if (!fs.existsSync(base)) return null;
  const r = spawnSync('git', ['ls-files', '--', 'modules/*/module.json'], { cwd: dirProyecto, encoding: 'utf8', timeout: 15000 });
  const versionados = new Set((r.stdout || '').split('\n').map((x) => x.trim().split('/')[1]).filter(Boolean).map((x) => x.toLowerCase()));
  const internos = [];
  const externos = new Map();
  for (const carpeta of carpetas(base)) {
    const m = leerJson(path.join(base, carpeta, 'module.json'));
    if (!m) continue;
    const nombre = m.name || carpeta;
    if (versionados.has(carpeta.toLowerCase())) internos.push(nombre);
    else externos.set(carpeta.toLowerCase(), { nombre, instalado: true });
  }
  // Los que el .gitignore aparta aunque no estén instalados en esta carpeta (p. ej. /modules/Hotel/).
  let ignorados = '';
  try { ignorados = fs.readFileSync(path.join(dirProyecto, '.gitignore'), 'utf8'); } catch { /* sin .gitignore */ }
  for (const linea of ignorados.split(/\r?\n/)) {
    const m = linea.trim().match(/^\/?modules\/([^/*!#\s]+)\/?$/i);
    if (m && !externos.has(m[1].toLowerCase())) externos.set(m[1].toLowerCase(), { nombre: m[1], instalado: false });
  }
  const disponibles = externos.size ? fuentes() : [];
  return {
    internos: internos.sort((a, b) => a.localeCompare(b)),
    externos: [...externos.entries()].map(([clave, x]) => {
      const f = disponibles.find((d) => d.clave === clave || d.clave === x.nombre.toLowerCase());
      return { ...x, fuente: f ? { nombre: f.nombre, dir: f.dir, version: f.version } : null };
    }),
  };
}

function texto(m) {
  if (!m || (!m.internos.length && !m.externos.length)) return '';
  const l = ['## Módulos del sistema'];
  if (m.internos.length) l.push(`- En este repo (modules/<Nombre>): ${m.internos.join(', ')}.`);
  if (m.externos.length) {
    l.push('- Se instalan aparte: git los ignora en este repo, así que su código no está en esta carpeta.');
    for (const x of m.externos) {
      const donde = x.fuente
        ? `su código está en ${x.fuente.nombre} (${x.fuente.dir})${x.fuente.version ? `, versión ${x.fuente.version}` : ''}`
        : 'no se encontró su código en Laragon';
      l.push(`  - ${x.nombre}: ${donde}${x.instalado ? '; instalado en la carpeta del proyecto' : ''}.`);
    }
    l.push('Si el pedido es de uno de estos módulos, el cambio va en el repo de su código (está entre los repos que puedes editar), no en el core de este proyecto. Si es de un módulo cuyo código no se encontró, el análisis es bloqueante: dilo en el motivo.');
  }
  return l.join('\n');
}

const json = (texto) => { try { return JSON.parse(texto); } catch { return null; } };
const leerTexto = (ruta) => { try { return fs.readFileSync(ruta, 'utf8'); } catch { return null; } };

// Versión del framework: la exacta del composer.lock ("Laravel 10.50.3") o, si no está, la que pide
// composer.json ("Laravel 5.7.*"; hay proyectos que no versionan el composer.lock).
function frameworkDe(textoLock, textoComposer) {
  const lock = json(textoLock);
  const p = lock && Array.isArray(lock.packages) ? lock.packages.find((x) => x.name === 'laravel/framework') : null;
  if (p) return `Laravel ${String(p.version).replace(/^v/, '')}`;
  const composer = json(textoComposer);
  const pedido = composer && composer.require && composer.require['laravel/framework'];
  return pedido ? `Laravel ${pedido}` : null;
}

// La de la carpeta (la de la rama en la que se trabaja).
function framework(dir) {
  return frameworkDe(leerTexto(path.join(dir, 'composer.lock')), leerTexto(path.join(dir, 'composer.json')));
}

// ¿Cambió la versión mayor? Hasta Laravel 5 la mayor eran los dos primeros números (5.7, 5.8).
function otraVersion(a, b) {
  const mayor = (v) => {
    const n = String(v || '').match(/(\d+)(?:\.(\d+))?/);
    if (!n) return null;
    return Number(n[1]) <= 5 ? `${n[1]}.${n[2] || 0}` : n[1];
  };
  return Boolean(mayor(a) && mayor(b) && mayor(a) !== mayor(b));
}

module.exports = { detectar, texto, framework, frameworkDe, otraVersion };
