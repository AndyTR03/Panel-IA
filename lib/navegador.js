// QA en el navegador, sin tokens: sirve la carpeta de la tarea con el servidor de PHP en un puerto libre, entra con
// el usuario de prueba del proyecto y abre las pantallas que tocó la rama con Edge o Chrome sin ventana. Junta los
// errores que verías al probar (consola, respuestas 4xx/5xx, errores de PHP en la página y en el log de Laravel) y
// toma capturas de escritorio y de celular.
// No escribe datos: después del login bloquea toda petición que no sea GET.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { matarArbol, recortar } = require('./util');
const { SERVIDOR_LARAVEL } = require('./herramientas');

let playwright = null;
try {
  playwright = require('playwright-core');
} catch {
  playwright = null;
}

const ESCRITORIO = { width: 1366, height: 768 };
const MOVIL = { width: 390, height: 844 };
const ERROR_PHP_EN_PAGINA = /(?:Fatal error|Parse error|Uncaught \w+|Warning|Notice|Deprecated)\s*:\s[\s\S]{0,300}? on line \d+|Whoops, looks like something went wrong|Internal Server Error/i;
const LINEA_LOG = /^\[\d{4}-\d\d-\d\d[^\]]*\]\s+\w+\.(ERROR|CRITICAL|ALERT|EMERGENCY):\s*(.*)$/;

const disponible = () => Boolean(playwright);
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

function puertoLibre() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function responde(puerto) {
  return new Promise((resolve) => {
    const c = net.connect(puerto, '127.0.0.1');
    c.once('connect', () => { c.destroy(); resolve(true); });
    c.once('error', () => resolve(false));
  });
}

// Servidor de PHP en la carpeta public del proyecto, con el router de Laravel (como `php artisan serve`).
async function servir(dir, phpExe, env, puertoFijo = null) {
  if (!fs.existsSync(path.join(dir, 'vendor', 'laravel', 'framework', 'src', 'Illuminate', 'Foundation', 'resources', 'server.php'))) {
    throw new Error('No se encontró vendor/laravel en la carpeta del proyecto.');
  }
  // El del panel: pasa LARAVEL_STORAGE_PATH a Laravel y sigue con el router de Laravel.
  const router = SERVIDOR_LARAVEL;
  // Entre elegir el puerto libre y que PHP lo abra, otra tarea en paralelo puede tomarlo: PHP termina enseguida y
  // lo que responde ahí es el servidor de la otra. Si el nuestro terminó, se reintenta con otro puerto.
  let ultimo = '';
  for (let intento = 0; intento < 3; intento++) {
    const puerto = puertoFijo || await puertoLibre();
    const hijo = spawn(phpExe || 'php', ['-S', `127.0.0.1:${puerto}`, router], { cwd: path.join(dir, 'public'), env, windowsHide: true });
    let termino = false;
    hijo.once('exit', () => { termino = true; });
    hijo.once('error', (e) => { termino = true; ultimo = e.message; });
    hijo.stdout.on('data', () => {});
    hijo.stderr.on('data', (d) => { ultimo = String(d).trim().slice(-300); });
    for (let i = 0; i < 60 && !termino && !(await responde(puerto)); i++) await pausa(100);
    await pausa(150); // si el puerto era de otro, PHP termina en este momento
    if (!termino) return { puerto, cerrar: () => matarArbol(hijo.pid) };
    if (puertoFijo) break;
  }
  throw new Error(`No se pudo iniciar el servidor de PHP${ultimo ? `: ${ultimo}` : ''}.`);
}

async function lanzar(host) {
  const args = [`--host-resolver-rules=MAP ${host} 127.0.0.1`];
  let ultimo;
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await playwright.chromium.launch({ channel, headless: true, args });
    } catch (e) {
      ultimo = e;
    }
  }
  throw new Error(`No se pudo abrir Edge ni Chrome sin ventana: ${String(ultimo && ultimo.message).split('\n')[0]}`);
}

// Tamaño de cada log de Laravel (también en subcarpetas, como storage/logs/sistema), para leer después solo lo nuevo.
// dir: la carpeta del proyecto, o directamente una carpeta "logs" (la del storage copiado del API de prueba).
function archivosLog(dir) {
  const carpeta = path.basename(dir) === 'logs' ? dir : path.join(dir, 'storage', 'logs');
  const archivos = [];
  const recorrerCarpeta = (d, nivel) => {
    let entradas = [];
    try { entradas = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entradas) {
      const completo = path.join(d, e.name);
      if (e.isDirectory() && nivel < 2) recorrerCarpeta(completo, nivel + 1);
      else if (e.isFile() && e.name.endsWith('.log')) archivos.push(completo);
    }
  };
  recorrerCarpeta(carpeta, 0);
  return archivos;
}

function fotoLogs(dir) {
  const foto = {};
  for (const f of archivosLog(dir)) {
    try { foto[f] = fs.statSync(f).size; } catch { /* se borró */ }
  }
  return foto;
}

function erroresNuevosDelLog(dir, antes) {
  const errores = [];
  for (const [f, tam] of Object.entries(fotoLogs(dir))) {
    const desde = antes[f] || 0;
    if (tam <= desde) continue;
    const fd = fs.openSync(f, 'r');
    try {
      const largo = Math.min(tam - desde, 200000);
      const buf = Buffer.alloc(largo);
      fs.readSync(fd, buf, 0, largo, desde);
      for (const linea of buf.toString('utf8').split(/\r?\n/)) {
        const m = linea.match(LINEA_LOG);
        if (m) errores.push(recortar(m[2].replace(/\s*\{"(?:userId|url|exception)"[\s\S]*$/, ''), 400));
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  return [...new Set(errores)];
}

// Un error con números, ids, puertos y hashes quitados, para comparar la rama con la rama base.
const firma = (e) => `${e.tipo}|${String(e.texto).replace(/https?:\/\/[^/\s]+/g, '').replace(/\?[^\s"')]*/g, '').replace(/[0-9a-f]{8,}/gi, '#').replace(/\d+/g, '#').slice(0, 200)}`;

async function iniciarSesion(contexto, base, qa, permitirEscritura) {
  const pagina = await contexto.newPage();
  try {
    await pagina.goto(`${base}${qa.login || '/login'}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await pagina.fill(qa.campoUsuario || 'input[name=email]', qa.usuario);
    await pagina.fill(qa.campoClave || 'input[name=password]', qa.clave);
    await Promise.all([
      pagina.waitForNavigation({ timeout: 60000 }).catch(() => null),
      pagina.click(qa.boton || 'button[type=submit]'),
    ]);
    const enLogin = new URL(pagina.url()).pathname.replace(/\/+$/, '') === (qa.login || '/login');
    if (enLogin) return { ok: false, error: `No se pudo entrar con ${qa.usuario} en ${base}: revisa el usuario y la clave de prueba en config/proyectos.json ("qa").` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `No se pudo entrar con ${qa.usuario}: ${String(e.message).split('\n')[0]}` };
  } finally {
    permitirEscritura.valor = false;
    await pagina.close().catch(() => {});
  }
}

async function visitar(pagina, url, { dir, captura, capturaMovil, bloqueadas }) {
  const errores = [];
  const agregar = (tipo, texto) => errores.push({ tipo, texto: recortar(String(texto).replace(/\s+/g, ' ').trim(), 500) });
  const alError = (e) => agregar('js', e.message);
  const alConsola = (m) => {
    const texto = m.text();
    if (m.type() === 'error') {
      // Lo bloqueado a propósito (escrituras) y los recursos que fallan ya se cuentan por su respuesta.
      if (/ERR_BLOCKED_BY_CLIENT|Failed to load resource/i.test(texto)) return;
      agregar('consola', texto);
    } else if (m.type() === 'warning' && /\[Vue warn\]/.test(texto)) {
      agregar('vue', texto);
    }
  };
  const alResponder = (r) => {
    const estado = r.status();
    if (estado < 400 || estado === 401 || estado === 419) return;
    if (/favicon\.ico/i.test(r.url())) return;
    // Archivos subidos (logos, adjuntos): dependen de los datos y del enlace public/storage, no del código.
    if (estado === 404 && /\/storage\//.test(new URL(r.url()).pathname)) return;
    if (estado >= 500 && r.request().isNavigationRequest()) return; // la pantalla misma: va con el mensaje de la página
    agregar('http', `${estado} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`);
  };
  pagina.on('pageerror', alError);
  pagina.on('console', alConsola);
  pagina.on('response', alResponder);
  const logAntes = fotoLogs(dir);
  const inicio = Date.now();
  let estado = null;
  try {
    const resp = await pagina.goto(url, { waitUntil: 'networkidle', timeout: 30000 }).catch(async (e) => {
      // Pantallas que consultan cada pocos segundos nunca quedan "quietas": basta con que cargue.
      if (/Timeout/i.test(e.message)) return null;
      throw e;
    });
    estado = resp ? resp.status() : null;
    await pagina.waitForTimeout(1000);
    if (/\/login\/?$/.test(new URL(pagina.url()).pathname)) agregar('sesion', 'La pantalla mandó al login (sin permiso o la sesión se perdió).');
    const texto = String(await pagina.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => ''));
    if (estado >= 500) {
      // La página de error de Laravel trae la excepción, el archivo y el mensaje: es lo que sirve para corregir.
      agregar('php', texto.replace(/Copy as Markdown/g, '').slice(0, 500));
    } else {
      const php = texto.match(ERROR_PHP_EN_PAGINA);
      if (php) agregar('php', php[0]);
    }
    await pagina.screenshot({ path: captura, type: 'jpeg', quality: 70 });
    if (capturaMovil) {
      await pagina.setViewportSize(MOVIL);
      await pagina.waitForTimeout(600);
      await pagina.screenshot({ path: capturaMovil, type: 'jpeg', quality: 70 });
      await pagina.setViewportSize(ESCRITORIO);
    }
  } catch (e) {
    agregar('carga', String(e.message).split('\n')[0]);
  } finally {
    pagina.off('pageerror', alError);
    pagina.off('console', alConsola);
    pagina.off('response', alResponder);
  }
  for (const texto of erroresNuevosDelLog(dir, logAntes)) agregar('log', texto);
  return { url: pagina.url(), estado, segundos: Math.round((Date.now() - inicio) / 100) / 10, errores, bloqueadas: bloqueadas.splice(0) };
}

/**
 * Abre las pantallas y junta lo que falla.
 * @param {object} op
 * @param {string} op.dir  Carpeta del proyecto a servir (la de la tarea)
 * @param {string} op.phpExe
 * @param {object} op.env
 * @param {{host: string, usuario: string, clave: string, login?: string}} op.qa
 * @param {{ruta: string, motivo?: string}[]} op.pantallas
 * @param {string} op.carpeta  Dónde guardar las capturas
 * @param {string} op.prefijo  Prefijo de los nombres de archivo de las capturas
 * @param {boolean} [op.movil]
 */
async function recorrer({ dir, phpExe, env, qa, pantallas, carpeta, prefijo, movil = true }) {
  if (!playwright) return { ok: false, error: 'Falta playwright-core: ejecuta npm install en la carpeta del panel.' };
  const inicio = Date.now();
  fs.mkdirSync(carpeta, { recursive: true });
  const servidor = await servir(dir, phpExe, env);
  const base = `http://${qa.host}:${servidor.puerto}`;
  let navegador;
  try {
    navegador = await lanzar(qa.host);
    const contexto = await navegador.newContext({ viewport: ESCRITORIO, ignoreHTTPSErrors: true });
    const permitirEscritura = { valor: true };
    const bloqueadas = [];
    await contexto.route('**/*', (r) => {
      const metodo = r.request().method();
      if (['GET', 'HEAD', 'OPTIONS'].includes(metodo) || permitirEscritura.valor) return r.continue();
      bloqueadas.push(`${metodo} ${r.request().url().replace(/^https?:\/\/[^/]+/, '')}`);
      return r.abort('blockedbyclient');
    });
    const login = await iniciarSesion(contexto, base, qa, permitirEscritura);
    if (!login.ok) return { ok: false, error: login.error, segundos: Math.round((Date.now() - inicio) / 1000) };
    const pagina = await contexto.newPage();
    const resultados = [];
    for (const [i, p] of pantallas.entries()) {
      const nombre = `${prefijo}-${i + 1}`;
      const r = await visitar(pagina, `${base}${p.ruta}`, {
        dir,
        captura: path.join(carpeta, `${nombre}.jpg`),
        capturaMovil: movil ? path.join(carpeta, `${nombre}-movil.jpg`) : null,
        bloqueadas,
      });
      resultados.push({
        ...p,
        ...r,
        url: r.url.replace(base, ''),
        captura: fs.existsSync(path.join(carpeta, `${nombre}.jpg`)) ? `${nombre}.jpg` : null,
        capturaMovil: movil && fs.existsSync(path.join(carpeta, `${nombre}-movil.jpg`)) ? `${nombre}-movil.jpg` : null,
      });
    }
    return { ok: true, pantallas: resultados, segundos: Math.round((Date.now() - inicio) / 1000) };
  } catch (e) {
    return { ok: false, error: String(e.message).split('\n')[0], segundos: Math.round((Date.now() - inicio) / 1000) };
  } finally {
    if (navegador) await navegador.close().catch(() => {});
    servidor.cerrar();
  }
}

module.exports = { disponible, recorrer, firma, servir, lanzar, iniciarSesion, puertoLibre, fotoLogs, erroresNuevosDelLog, ESCRITORIO, MOVIL };
