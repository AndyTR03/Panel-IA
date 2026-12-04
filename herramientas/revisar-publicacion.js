#!/usr/bin/env node
// Antes de subir el panel a un repositorio público: muestra qué archivos se subirían (según .gitignore) y
// busca en ellos tokens, claves y archivos personales. Termina con error si encuentra algo.
//
//   node herramientas/revisar-publicacion.js                 revisa todo
//   node herramientas/revisar-publicacion.js empresa juan    además busca esas palabras (nombres, dominios...)
//
// No necesita que la carpeta sea un repositorio: usa un repositorio temporal fuera de ella.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..');
const palabras = process.argv.slice(2).map((p) => p.toLowerCase()).filter(Boolean);

// Archivos que nunca deben subirse aunque alguien cambie el .gitignore.
const PROHIBIDOS = [
  { re: /^\.env$|^\.env\.(?!example$)/, motivo: 'tiene tus tokens y datos de conexión' },
  { re: /^config\/proyectos\.json$/, motivo: 'tiene la configuración de tus proyectos' },
  { re: /^datos\//, motivo: 'tiene tus tareas, capturas y lecciones' },
  { re: /\.log$/, motivo: 'registro local' },
  { re: /(^|\/)settings\.local\.json$/, motivo: 'configuración local de Claude Code' },
];

// Formas conocidas de tokens y claves.
const SECRETOS = [
  { re: /glpat-[0-9A-Za-z_-]{20,}/, nombre: 'un token de GitLab' },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, nombre: 'una clave de Anthropic' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/, nombre: 'un token de GitHub' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, nombre: 'una clave de AWS' },
  { re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/, nombre: 'un token de Slack' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, nombre: 'una clave privada' },
  { re: /^\s*(GITLAB_TOKEN|GITHUB_TOKEN|ANTHROPIC_API_KEY|MYSQL_LECTURA_CLAVE|DB_PASSWORD)\s*=\s*\S+/m, nombre: 'una variable secreta con valor' },
  { re: /https?:\/\/[^\s/:@]+:[^\s/@]+@/, nombre: 'un usuario y clave dentro de una URL' },
];

function archivosAPublicar() {
  let temporal = null;
  let args = ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];
  if (!fs.existsSync(path.join(RAIZ, '.git'))) {
    temporal = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-ia-revisar-'));
    const init = spawnSync('git', ['init', '-q', temporal]);
    if (init.status !== 0) throw new Error('No se pudo usar git. ¿Está instalado?');
    args = [`--git-dir=${path.join(temporal, '.git')}`, `--work-tree=${RAIZ}`, ...args];
  }
  try {
    const r = spawnSync('git', args, { cwd: RAIZ, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(r.stderr || 'git ls-files falló');
    return r.stdout.split('\0').filter(Boolean).sort();
  } finally {
    if (temporal) fs.rmSync(temporal, { recursive: true, force: true });
  }
}

function esTexto(buffer) {
  return !buffer.subarray(0, 8000).includes(0);
}

const archivos = archivosAPublicar();
const problemas = [];
for (const ruta of archivos) {
  const prohibido = PROHIBIDOS.find((p) => p.re.test(ruta));
  if (prohibido) problemas.push(`${ruta}: no debe subirse (${prohibido.motivo}).`);
  let contenido;
  try {
    const b = fs.readFileSync(path.join(RAIZ, ruta));
    if (!esTexto(b)) continue;
    contenido = b.toString('utf8');
  } catch (e) {
    continue;
  }
  const lineas = contenido.split(/\r?\n/);
  lineas.forEach((linea, i) => {
    for (const s of SECRETOS) if (s.re.test(linea)) problemas.push(`${ruta}:${i + 1}: parece ${s.nombre}.`);
    for (const p of palabras) if (linea.toLowerCase().includes(p)) problemas.push(`${ruta}:${i + 1}: contiene "${p}".`);
  });
}

console.log(`Se subirían ${archivos.length} archivo(s):`);
for (const ruta of archivos) console.log(`  ${ruta}`);
console.log('');
if (problemas.length) {
  console.log(`Revisa esto antes de publicar (${problemas.length}):`);
  for (const p of problemas) console.log(`  - ${p}`);
  process.exit(1);
}
console.log(`Sin tokens, claves ni archivos personales${palabras.length ? `, y sin las palabras: ${palabras.join(', ')}` : ''}.`);
