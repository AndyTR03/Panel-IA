// Análisis estático de lo que cambió la rama, sin tokens: plantillas Blade (compiladas con el compilador del propio
// proyecto) y PHPStan con un nivel bajo. Solo se reportan errores seguros y solo en las líneas que la rama agregó o
// modificó: el código viejo del proyecto no bloquea las tareas.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const git = require('./git');
const { ejecutar } = require('./util');

const { COMPILAR_BLADE, PHPSTAN, PHPSTAN_CONFIG } = require('./herramientas');

// Errores de PHPStan que no dependen de la magia de Laravel (Eloquent, fachadas): sin Larastan, los demás son ruido.
const IDENTIFICADORES_SEGUROS = new Set([
  'variable.undefined', 'class.notFound', 'function.notFound', 'arguments.count', 'array.duplicateKey',
  'constant.notFound', 'classConstant.notFound', 'interface.notFound', 'trait.notFound',
]);
// "might not be defined" depende del flujo y casi siempre ya estaba; las fachadas en tiempo real (Facades\...) las
// crea Laravel al vuelo.
const RUIDO = /might not be defined|unknown class Facades\\|Class Facades\\/i;

const esBlade = (ruta) => /\.blade\.php$/i.test(ruta);
const esPhp = (ruta) => /\.php$/i.test(ruta) && !esBlade(ruta);
const tieneVendor = (cwd) => fs.existsSync(path.join(cwd, 'vendor', 'autoload.php'));

async function compilarBlade(cwd, phpExe, archivos) {
  if (!archivos.length) return {};
  const r = await ejecutar(phpExe, [COMPILAR_BLADE, cwd, ...archivos], { cwd, timeoutMs: 120000 });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return Object.fromEntries(archivos.map((a) => [a, { ok: null, error: `No se pudo ejecutar el compilador de Blade: ${(r.stderr || r.stdout).trim().slice(0, 300)}` }]));
  }
}

// Plantillas Blade que la rama dejó con errores de sintaxis (y que en la rama base compilaban).
async function revisarBlade(cwd, phpExe, base, cambiados) {
  const rutas = cambiados.filter((f) => f.estado !== 'D' && esBlade(f.ruta)).map((f) => f.ruta);
  if (!rutas.length || !tieneVendor(cwd)) return [];
  const actual = await compilarBlade(cwd, phpExe, rutas);
  const fallidas = rutas.filter((r) => actual[r] && actual[r].ok === false);
  if (!fallidas.length) return [];
  // Las que ya fallaban en la rama base no son de esta tarea.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-blade-base-'));
  const previas = {};
  try {
    const copias = [];
    for (const ruta of fallidas) {
      const contenido = await git.contenidoEn(cwd, base, ruta);
      if (contenido === null) continue;
      const archivo = path.join(tmp, `${copias.length}.blade.php`);
      fs.writeFileSync(archivo, contenido);
      copias.push({ ruta, archivo });
    }
    const r = await compilarBlade(cwd, phpExe, copias.map((c) => c.archivo));
    for (const c of copias) previas[c.ruta] = r[c.archivo] && r[c.archivo].ok === false;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return fallidas.filter((r) => !previas[r]).map((r) => `Error de sintaxis en la plantilla Blade ${r} (la pantalla fallaría al abrirse):\n${actual[r].error}`);
}

// Errores seguros de PHPStan en las líneas que la rama agregó o modificó.
async function revisarPhpstan(cwd, phpExe, base, cambiados, env) {
  const rutas = cambiados.filter((f) => f.estado !== 'D' && esPhp(f.ruta) && !/^(vendor|storage|bootstrap\/cache|database\/migrations)\//.test(f.ruta)).map((f) => f.ruta);
  if (!rutas.length || !fs.existsSync(PHPSTAN) || !tieneVendor(cwd)) return [];
  // Una caché por carpeta: tu carpeta y su copia de trabajo se llaman igual (www/mi-proyecto y datos/copias/mi-proyecto).
  const huella = crypto.createHash('sha1').update(path.resolve(cwd).toLowerCase()).digest('hex').slice(0, 10);
  const tmpDir = path.join(os.tmpdir(), 'panel-phpstan', `${path.basename(cwd)}-${huella}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const r = await ejecutar(phpExe, ['-d', 'memory_limit=2G', PHPSTAN, 'analyse', '-c', PHPSTAN_CONFIG, '--no-progress', '--error-format=json', ...rutas], {
    cwd,
    env: { ...(env || process.env), PANEL_PHPSTAN_PROYECTO: cwd, PANEL_PHPSTAN_TMP: tmpDir },
    timeoutMs: 5 * 60000,
  });
  let datos;
  try {
    datos = JSON.parse(r.stdout);
  } catch {
    return []; // PHPStan no pudo correr (memoria, versión de PHP): no bloquea la tarea
  }
  const fallos = [];
  for (const [archivo, info] of Object.entries(datos.files || {})) {
    const ruta = path.relative(cwd, archivo).replace(/\\/g, '/');
    const cambiado = cambiados.find((f) => f.ruta === ruta);
    const lineas = cambiado && cambiado.estado === 'A' ? null : await git.lineasCambiadas(cwd, base, ruta);
    for (const m of info.messages || []) {
      if (!IDENTIFICADORES_SEGUROS.has(m.identifier) || RUIDO.test(m.message)) continue;
      if (lineas && !lineas.has(m.line)) continue;
      fallos.push(`PHPStan en ${ruta}:${m.line}: ${m.message}`);
    }
  }
  return fallos;
}

module.exports = { revisarBlade, revisarPhpstan, disponiblePhpstan: () => fs.existsSync(PHPSTAN) };
