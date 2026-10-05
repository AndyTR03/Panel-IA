// Elige, entre los PHP instalados en Laragon, el que pide el composer.json de cada proyecto.
const fs = require('fs');
const path = require('path');
const { config } = require('./config');

function comparar(a, b) {
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

function versionesInstaladas() {
  let carpetas = [];
  try { carpetas = fs.readdirSync(config.phpDir, { withFileTypes: true }); } catch { return []; }
  return carpetas
    .filter((d) => d.isDirectory())
    .map((d) => {
      const m = d.name.match(/^php-(\d+)\.(\d+)\.(\d+)/i);
      const dir = path.join(config.phpDir, d.name);
      if (!m || !fs.existsSync(path.join(dir, 'php.exe'))) return null;
      return {
        version: [Number(m[1]), Number(m[2]), Number(m[3])],
        texto: `${m[1]}.${m[2]}.${m[3]}`,
        dir,
        exe: path.join(dir, 'php.exe'),
        x64: /x64/i.test(d.name),
        tieneIni: fs.existsSync(path.join(dir, 'php.ini')),
      };
    })
    .filter(Boolean);
}

function parsearVersion(texto) {
  return texto.replace(/\.\*$/, '').split('.').map((n) => Number(n) || 0);
}

// Soporta lo habitual en composer: ^7.1.3, ~7.4, >=7.2 <8.0, 7.4.*, ^7.3|^8.0, *
function cumpleParte(v, parte) {
  parte = parte.trim().replace(/^v/, '');
  if (!parte || parte === '*') return true;
  const m = parte.match(/^(\^|~|>=|<=|>|<|=|!=)?\s*v?(\d+(?:\.(?:\d+|\*))*)$/);
  if (!m) return true;
  const op = m[1] || '';
  const conComodin = m[2].endsWith('*');
  const ref = parsearVersion(m[2]);
  const c = comparar(v, ref);
  switch (op) {
    case '^': return c >= 0 && v[0] === ref[0];
    case '~': return c >= 0 && (m[2].split('.').length >= 3 ? v[0] === ref[0] && v[1] === ref[1] : v[0] === ref[0]);
    case '>=': return c >= 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    case '<': return c < 0;
    case '!=': return c !== 0;
    default: {
      const partes = m[2].split('.');
      if (conComodin || partes.length < 3) return partes.every((n, i) => n === '*' || v[i] === Number(n));
      return c === 0;
    }
  }
}

function cumple(v, restriccion) {
  return restriccion.split(/\s*\|\|?\s*/).some((alternativa) =>
    alternativa.split(/[\s,]+/).filter(Boolean).every((parte) => cumpleParte(v, parte)));
}

function restriccionComposer(dirProyecto) {
  try {
    const composer = JSON.parse(fs.readFileSync(path.join(dirProyecto, 'composer.json'), 'utf8'));
    return (composer.require && composer.require.php) || '';
  } catch {
    return '';
  }
}

// La carpeta del PHP que Laragon tiene activo: primero según usr\laragon.ini ([php] Version=...),
// y si no se encuentra, el primer php.exe del PATH.
function dirPhpActivo() {
  try {
    const ini = fs.readFileSync(path.join(config.laragon, 'usr', 'laragon.ini'), 'utf8');
    let seccion = '';
    for (const linea of ini.split(/\r?\n/)) {
      const s = linea.match(/^\s*\[(.+)\]\s*$/);
      if (s) { seccion = s[1].toLowerCase(); continue; }
      const v = seccion === 'php' && linea.match(/^\s*Version\s*=\s*(.+?)\s*$/i);
      if (v && fs.existsSync(path.join(config.phpDir, v[1], 'php.exe'))) return path.resolve(config.phpDir, v[1]).toLowerCase();
    }
  } catch { /* sin laragon.ini: se usa el PATH */ }
  const ruta = process.env.PATH || process.env.Path || '';
  for (const dir of ruta.split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, 'php.exe'))) return path.resolve(dir).toLowerCase();
  }
  return null;
}

// preferida: versión fijada en config/proyectos.json (por ejemplo "8.1").
// Devuelve null si no hay nada que elegir; entonces se usa el php del PATH.
function elegirPhp(dirProyecto, preferida) {
  const instaladas = versionesInstaladas();
  const restriccion = restriccionComposer(dirProyecto);
  let candidatas;
  if (preferida) {
    candidatas = instaladas.filter((i) => i.texto === preferida || i.texto.startsWith(`${preferida}.`));
  } else if (restriccion) {
    candidatas = instaladas.filter((i) => cumple(i.version, restriccion));
  } else {
    // Sin versión declarada en composer.json: la misma que usa Laragon para servir el sitio.
    const activo = dirPhpActivo();
    const actual = instaladas.find((i) => path.resolve(i.dir).toLowerCase() === activo);
    return actual ? { restriccion: '', version: actual.texto, dir: actual.dir, exe: actual.exe } : null;
  }
  if (!candidatas.length) return { restriccion, error: `No hay un PHP instalado en Laragon que cumpla "${preferida || restriccion}"` };
  // Primero el PHP activo en Laragon si sirve; si no, el que tenga php.ini (extensiones
  // configuradas), luego x64, luego el más nuevo.
  const activo = dirPhpActivo();
  const esActivo = (i) => (path.resolve(i.dir).toLowerCase() === activo ? 1 : 0);
  candidatas.sort((a, b) => (esActivo(b) - esActivo(a)) || (b.tieneIni - a.tieneIni) || (b.x64 - a.x64) || comparar(b.version, a.version));
  const elegida = candidatas[0];
  return { restriccion, version: elegida.texto, dir: elegida.dir, exe: elegida.exe };
}

// Carpeta del Node que Laragon tiene activo ([nodejs] Version=... en usr\laragon.ini). Los proyectos
// con laravel-mix/webpack antiguos necesitan esa versión y no la del panel.
function dirNodeLaragon(preferida) {
  const base = path.join(config.laragon, 'bin', 'nodejs');
  const candidata = (nombre) => {
    const dir = path.join(base, nombre);
    return fs.existsSync(path.join(dir, 'node.exe')) ? dir : null;
  };
  if (preferida) return candidata(preferida);
  try {
    const ini = fs.readFileSync(path.join(config.laragon, 'usr', 'laragon.ini'), 'utf8');
    let seccion = '';
    for (const linea of ini.split(/\r?\n/)) {
      const s = linea.match(/^\s*\[(.+)\]\s*$/);
      if (s) { seccion = s[1].toLowerCase(); continue; }
      const v = seccion === 'nodejs' && linea.match(/^\s*Version\s*=\s*(.+?)\s*$/i);
      if (v) return candidata(v[1]);
    }
  } catch { /* sin laragon.ini */ }
  return null;
}

module.exports = { elegirPhp, versionesInstaladas, cumple, dirNodeLaragon };
