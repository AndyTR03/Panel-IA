#!/usr/bin/env node
// Herramienta de los agentes para USAR la aplicación como lo haría una persona: entra con el usuario de prueba del
// proyecto, abre pantallas, hace clic, llena formularios y toma capturas que el agente después mira con Read.
//
// Sin --guardar solo lee: después del login bloquea todo lo que no sea GET (nada se guarda).
// Con --guardar usa la empresa de prueba con guardado (lib/sandbox.js): copias de las bases y un API de prueba que
// manda los documentos a la DIAN simulada del panel. Ahí sí se puede guardar una factura, una nota o un pago para
// revisar después los totales y los asientos. Nada toca las bases reales ni sale del equipo.
//
// Se ejecuta desde la carpeta del proyecto (la de la tarea). Uso: node navegar.js --ayuda
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..', '..');
const { configProyecto } = require(path.join(RAIZ, 'lib', 'config'));
const { elegirPhp } = require(path.join(RAIZ, 'lib', 'php'));
const { entornoConRuta } = require(path.join(RAIZ, 'lib', 'util'));
const navegador = require(path.join(RAIZ, 'lib', 'navegador'));
const sandbox = require(path.join(RAIZ, 'lib', 'sandbox'));
const dian = require(path.join(RAIZ, 'lib', 'dian-simulada'));
const front = require(path.join(RAIZ, 'lib', 'front'));

const CARPETA = '.panel-capturas';
const ESPERA_PASO = 15000;

const AYUDA = `Usa la aplicación en un navegador sin ventana, con el usuario de prueba del proyecto.

  node navegar.js [--guardar] <paso> <paso> ...

Pasos (cada uno entre comillas):
  "ir:/ruta"                 abre una pantalla (ruta de la aplicación, sin dominio)
  "clic:Texto"               clic en el botón, enlace, pestaña u opción con ese texto
  "clic:#id" "clic:.clase"   clic en un selector CSS (los que empiezan con #, . o [, o con css=)
  "escribir:Campo=valor"     llena el campo por su etiqueta, placeholder, name o selector
  "elegir:Campo=Opción"      elige una opción de un select (también los de Element, con búsqueda)
  "tecla:Enter"              presiona una tecla (Enter, Escape, Tab…)
  "esperar:2000"             espera milisegundos; "esperar:Texto" espera a que aparezca ese texto
  "leer" / "leer:selector"   muestra el texto visible de la pantalla o de esa parte (totales, mensajes)
  "captura:nombre"           captura de escritorio (1366 px); "movil:nombre" en celular (390 px)

Ejemplo:
  node navegar.js "ir:/items" "clic:Nuevo" "captura:formulario"

Con --guardar se puede guardar (empresa de prueba: copias de las bases, DIAN simulada, correo al log). La primera vez
del día prepara las copias (un minuto).
Si cambiaste archivos del front (Vue, JS, CSS), antes los compila para que la pantalla muestre lo nuevo (unos minutos
la primera vez; después reutiliza lo compilado mientras no cambies esos archivos). Dale al comando un tiempo de espera
de 10 minutos.

Al final lista los errores (JavaScript, respuestas 4xx/5xx, errores de PHP y del log de Laravel), lo que se guardó
(con la respuesta del servidor), lo que llegó a la DIAN simulada y las capturas: míralas con Read.`;

const salir = (texto, codigo = 0) => {
  process.stdout.write(`${texto}\n`);
  process.exit(codigo);
};

const esSelector = (t) => /^(#|\.|\[|css=|xpath=|\/\/)/.test(t);
const comillas = (t) => String(t).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const visible = (loc) => loc.filter({ visible: true });

// "Campo=valor": el primer = fuera de corchetes (los selectores como [name=x] llevan los suyos).
// Sin los códigos de color de terminal que trae la traza de Playwright.
const limpiar = (t) => String(t).replace(/\x1b\[[0-9;]*m/g, '');

function dividir(texto) {
  let nivel = 0;
  for (let i = 0; i < texto.length; i++) {
    if (texto[i] === '[') nivel++;
    else if (texto[i] === ']') nivel--;
    else if (texto[i] === '=' && nivel === 0) return [texto.slice(0, i).trim(), texto.slice(i + 1)];
  }
  return [texto.trim(), ''];
}

const EN_MENU = 'nav, aside, [role="navigation"], .sidebar, .sidebar-left, .sidebar-right';
// El primero visible que no esté en el menú lateral; si solo está ahí, ese.
async function primero(candidatos) {
  let delMenu = null;
  for (const c of candidatos) {
    const v = visible(c);
    const total = Math.min(await v.count().catch(() => 0), 25);
    for (let i = 0; i < total; i++) {
      const e = v.nth(i);
      if (!(await e.evaluate((x, sel) => Boolean(x.closest(sel)), EN_MENU).catch(() => true))) return e;
      delMenu = delMenu || e;
    }
  }
  return delMenu;
}

// Con un modal abierto lo de debajo no se puede tocar: se busca dentro del modal de encima (el de mayor z-index). Lo
// marca con un atributo y devuelve ese ámbito; sin modal, la página.
const MODALES = '.el-dialog__wrapper, .el-overlay-dialog, .el-message-box__wrapper, .el-overlay-message-box, .el-drawer__wrapper, .modal.show, [role=dialog], [aria-modal=true]';
async function ambito(pagina) {
  const hay = await pagina.evaluate((sel) => {
    document.querySelectorAll('[data-panel-ambito]').forEach((e) => e.removeAttribute('data-panel-ambito'));
    const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden';
    const z = (e) => {
      let m = 0;
      for (let x = e; x && x !== document.body; x = x.parentElement) m = Math.max(m, Number(getComputedStyle(x).zIndex) || 0);
      return m;
    };
    let mejor = null;
    let zMejor = -1;
    for (const e of document.querySelectorAll(sel)) {
      if (!vis(e)) continue;
      const ze = z(e);
      if (ze >= zMejor) { mejor = e; zMejor = ze; }
    }
    if (mejor) mejor.setAttribute('data-panel-ambito', '1');
    return Boolean(mejor);
  }, MODALES).catch(() => false);
  return hay ? pagina.locator('[data-panel-ambito]').first() : pagina;
}

// Primero dentro del modal abierto (si lo hay) y después en toda la página.
async function enAmbito(pagina, armar) {
  const raiz = await ambito(pagina);
  return (await primero(armar(raiz))) || (raiz === pagina ? null : primero(armar(pagina)));
}

// Primero lo que se llama exactamente así ("Nuevo" no debe caer en "Contabilidad Nuevo" del menú) y después lo que lo
// contiene.
function objetivo(pagina, texto) {
  if (esSelector(texto)) return enAmbito(pagina, (r) => [r.locator(texto)]);
  const roles = ['button', 'link', 'tab', 'menuitem', 'option', 'checkbox', 'radio'];
  return enAmbito(pagina, (r) => [
    ...roles.map((rol) => r.getByRole(rol, { name: texto, exact: true })),
    r.getByText(texto, { exact: true }),
    // Con ícono (Font Awesome) el nombre del botón lleva el glifo delante: ya no es exacto.
    ...roles.map((rol) => r.getByRole(rol, { name: texto })),
    r.getByText(texto),
  ]);
}

// Un campo por su etiqueta, su placeholder (también el de los select de Element), su name o un selector. Puede devolver
// el contenedor .el-select: escribir y elegir lo resuelven.
function campo(pagina, nombre) {
  if (esSelector(nombre)) return enAmbito(pagina, (r) => [r.locator(nombre)]);
  const n = comillas(nombre);
  const entradas = 'input:not([type=hidden]), textarea, select, .el-select';
  return enAmbito(pagina, (r) => [
    r.getByLabel(nombre),
    r.getByPlaceholder(nombre),
    r.locator(`.el-select:has(.el-select__placeholder:has-text("${n}"))`),
    r.locator(`.el-form-item:has(.el-form-item__label:has-text("${n}"))`).locator(entradas),
    r.locator(`.form-group:has(label:has-text("${n}"))`).locator(entradas),
    r.locator(`div:has(> label:has-text("${n}"))`).locator(entradas),
    r.locator(`[name="${n}"]`),
  ]);
}

const esEntrada = (loc) => loc.evaluate((e) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.tagName)).catch(() => false);
// El .el-select que contiene al campo (o el campo mismo si no es un select de Element).
async function contenedorSelect(c) {
  const sel = c.locator('xpath=ancestor-or-self::*[contains(concat(" ", normalize-space(@class), " "), " el-select ")][1]');
  return (await sel.count().catch(() => 0)) ? sel.first() : c;
}

async function esperarCalma(pagina) {
  await pagina.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await pagina.waitForTimeout(400);
}

// Lo que hay en pantalla, para que el agente sepa cómo seguir cuando un paso no encuentra lo que busca.
async function resumenPantalla(pagina) {
  const enModal = (await ambito(pagina)) !== pagina;
  return pagina.evaluate((enModal) => {
    const raiz = (enModal && document.querySelector('[data-panel-ambito]')) || document;
    const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
    const textos = (sel) => [...raiz.querySelectorAll(sel)].filter(vis).map((e) => (e.innerText || e.value || '').trim().replace(/\s+/g, ' ')).filter(Boolean);
    const campos = [...raiz.querySelectorAll('input:not([type=hidden]), textarea, select')].filter(vis).map((e) => {
      const item = e.closest('.el-form-item, .form-group') || (e.closest('.el-select, .el-input, .el-date-editor, .el-input-number') || e).parentElement;
      const etiqueta = item && item.querySelector('label, .el-form-item__label');
      const marcador = e.closest('.el-select') && e.closest('.el-select').querySelector('.el-select__placeholder, .el-select__selected-item');
      const nombre = (etiqueta && etiqueta.innerText.trim()) || e.getAttribute('aria-label') || e.placeholder || (marcador && marcador.innerText.trim()) || e.name || e.type;
      return nombre.replace(/[:*\s]*$/, '').trim();
    }).filter(Boolean);
    const unicos = (l) => [...new Set(l)].slice(0, 40).join(' | ');
    return `${enModal ? '(modal abierto) ' : ''}botones: ${unicos(textos('button, a.btn, .el-button, [role=button], [role=tab]'))}\n   campos: ${unicos(campos)}`;
  }, enModal).catch(() => '(no se pudo leer la pantalla)');
}

// ---------- Front: lo que el agente cambió en Vue/JS/CSS se compila antes de abrir el navegador ----------
const { ERROR_ENTORNO_COMPILAR, erroresDeCompilacion: errores } = front;
const erroresDeCompilacion = (salida) => errores(salida, 3000);

const gitTexto = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  return r.status === 0 ? String(r.stdout || '') : '';
};

// Archivos con cambios sin commitear, también los nuevos (en un renombre, solo el nombre nuevo).
function sinCommitear(cwd) {
  const partes = gitTexto(cwd, ['status', '--porcelain', '-uall', '-z']).split('\0');
  const rutas = [];
  for (let i = 0; i < partes.length; i++) {
    const p = partes[i];
    if (p.length < 4) continue;
    if (!p.slice(3).startsWith(`${CARPETA}/`)) rutas.push(p.slice(3));
    if (/[RC]/.test(p.slice(0, 2))) i++;
  }
  return rutas;
}

// Devuelve los compilados que se cambiaron a como estaban en el último commit: el panel compila y los incluye en
// el commit por su cuenta; así el agente no deja compilados intermedios en sus cambios.
function restaurarSalidas(cwd, archivos) {
  if (!archivos.length) return;
  const versionados = new Set(gitTexto(cwd, ['ls-files', '-z', '--', ...archivos]).split('\0').filter(Boolean));
  const conHistoria = archivos.filter((a) => versionados.has(a));
  if (conHistoria.length) spawnSync('git', ['checkout', 'HEAD', '--', ...conHistoria], { cwd, windowsHide: true });
  for (const a of archivos) if (!versionados.has(a)) fs.rmSync(path.join(cwd, a), { force: true });
}

// Si hay fuentes del front sin commitear, compila (o reutiliza lo compilado de esos mismos cambios) para que la
// pantalla muestre lo nuevo. Al terminar hay que llamar a restaurar().
function prepararFront(cwd, cfg, env, carpeta) {
  const nada = { restaurar: () => {} };
  if (!cfg.compilar) return nada;
  const esSalida = (r) => front.esSalida(cfg, r);
  const cambios = sinCommitear(cwd);
  const fuentes = cambios.filter((r) => front.esFuente(cfg, r)).sort();
  if (!fuentes.length) return nada;
  const previas = new Set(cambios.filter(esSalida)); // ya estaban cambiadas: no son de esta herramienta
  const dirFront = path.join(carpeta, 'front');
  const cache = path.join(dirFront, front.firmaFuentes(cwd, fuentes).slice(0, 16));
  const manifiesto = path.join(cache, 'archivos.json');
  let archivos = [];
  if (fs.existsSync(manifiesto)) {
    archivos = JSON.parse(fs.readFileSync(manifiesto, 'utf8'));
    for (const a of archivos) {
      fs.mkdirSync(path.dirname(path.join(cwd, a)), { recursive: true });
      fs.copyFileSync(path.join(cache, 'f', a), path.join(cwd, a));
    }
    process.stdout.write(`Front: uso lo ya compilado de estos mismos cambios (${fuentes.length} archivo(s) del front).\n`);
  } else {
    process.stdout.write(`Compilando el front porque cambiaste ${fuentes.length} archivo(s) del front ("${cfg.compilar}")…\n`);
    const inicio = Date.now();
    const r = spawnSync(cfg.compilar, { cwd, env, shell: true, encoding: 'utf8', windowsHide: true, timeout: 20 * 60000, maxBuffer: 64 * 1024 * 1024 });
    const salida = `${r.stdout || ''}\n${r.stderr || ''}`;
    archivos = sinCommitear(cwd).filter((a) => esSalida(a) && !previas.has(a));
    if (r.status !== 0) {
      restaurarSalidas(cwd, archivos);
      if (ERROR_ENTORNO_COMPILAR.test(salida) || r.error) {
        process.stdout.write('Aviso: no se pudo compilar el front en este entorno (faltan dependencias); la pantalla muestra el front del último commit.\n');
        return nada;
      }
      throw new Error(`La compilación del front falló ("${cfg.compilar}"); corrige esto antes de probar:\n${erroresDeCompilacion(salida)}`);
    }
    fs.rmSync(cache, { recursive: true, force: true });
    for (const a of archivos) {
      fs.mkdirSync(path.dirname(path.join(cache, 'f', a)), { recursive: true });
      fs.copyFileSync(path.join(cwd, a), path.join(cache, 'f', a));
    }
    fs.writeFileSync(manifiesto, JSON.stringify(archivos));
    process.stdout.write(`Front compilado en ${Math.round((Date.now() - inicio) / 1000)} s.\n`);
    // Solo las 3 compilaciones más recientes.
    const viejas = fs.readdirSync(dirFront).map((d) => path.join(dirFront, d))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(3);
    for (const d of viejas) fs.rmSync(d, { recursive: true, force: true });
  }
  return { restaurar: () => restaurarSalidas(cwd, archivos) };
}

// La copia de trabajo del API de la tarea (lo que el agente cambió allí) no tiene vendor ni .env: se enlazan los de
// la carpeta real (git los ignora). Sus archivos van al storage de la empresa de prueba, no a esta carpeta.
function prepararCopiaApi(dirCopia, dirReal) {
  if (!fs.existsSync(path.join(dirCopia, 'vendor')) && fs.existsSync(path.join(dirReal, 'vendor'))) {
    fs.symlinkSync(path.join(dirReal, 'vendor'), path.join(dirCopia, 'vendor'), 'junction');
  }
  if (!fs.existsSync(path.join(dirCopia, '.env')) && fs.existsSync(path.join(dirReal, '.env'))) {
    fs.copyFileSync(path.join(dirReal, '.env'), path.join(dirCopia, '.env'));
  }
  return dirCopia;
}

function asegurarCarpeta(cwd) {
  const dir = path.join(cwd, CARPETA);
  fs.mkdirSync(dir, { recursive: true });
  // Que git nunca la vea: el panel hace commit de todo lo que cambia en la carpeta del proyecto.
  const r = spawnSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd, encoding: 'utf8', windowsHide: true });
  const exclude = String(r.stdout || '').trim();
  if (exclude) {
    const ruta = path.isAbsolute(exclude) ? exclude : path.join(cwd, exclude);
    let actual = '';
    try { actual = fs.readFileSync(ruta, 'utf8'); } catch { /* no existe */ }
    if (!actual.split(/\r?\n/).includes(`/${CARPETA}/`)) {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fs.appendFileSync(ruta, `${actual && !actual.endsWith('\n') ? '\n' : ''}/${CARPETA}/\n`);
    }
  }
  // Las de días anteriores ya no sirven.
  for (const f of fs.readdirSync(dir)) {
    const completo = path.join(dir, f);
    try { if (Date.now() - fs.statSync(completo).mtimeMs > 2 * 86400000) fs.rmSync(completo, { force: true }); } catch { /* en uso */ }
  }
  return dir;
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--ayuda') || args.includes('-h')) salir(AYUDA);
  const guardar = args.includes('--guardar');
  const pasos = args.filter((a) => !a.startsWith('--'));
  const cwd = process.cwd();
  const nombre = process.env.PANEL_PROYECTO;
  if (!nombre) salir('Esta herramienta la usa el panel: falta PANEL_PROYECTO (el proyecto de la tarea).', 2);
  const cfg = configProyecto(nombre);
  const qa = cfg.qa;
  if (!qa || !qa.host || !qa.usuario || !qa.clave) salir(`${nombre} no tiene usuario de prueba ("qa" en config/proyectos.json del panel).`, 2);
  if (!navegador.disponible()) salir('Falta playwright-core en el panel (npm install en la carpeta del panel).', 2);
  if (!fs.existsSync(path.join(cwd, 'vendor', 'autoload.php'))) salir(`Ejecútala desde la carpeta del proyecto (no encontré vendor/ en ${cwd}).`, 2);
  const php = elegirPhp(process.env.PANEL_PROYECTO_DIR || cwd, cfg.php);
  if (!php || php.error) salir(`No encontré el PHP del proyecto: ${php ? php.error : ''}`, 2);
  const carpeta = asegurarCarpeta(cwd);

  const servidores = [];
  const lineas = [];
  let navegadorAbierto;
  let front = { restaurar: () => {} };
  let notaApi = '';
  try {
    let envApp = entornoConRuta(process.env, php.dir);
    front = prepararFront(cwd, cfg, envApp, carpeta);
    const dirsLog = [cwd];
    if (guardar) {
      const sb = await sandbox.preparar(nombre, { aviso: (m) => process.stdout.write(`${m}\n`) });
      if (sb.api) {
        // Si la tarea cambió el API, se prueba con ese código (su copia de trabajo); si no, con la carpeta del API.
        const copiaApi = process.env.PANEL_API_DIR;
        const dirApi = copiaApi && fs.existsSync(path.join(copiaApi, 'composer.json')) ? prepararCopiaApi(copiaApi, sb.api.dir) : sb.api.dir;
        // El puerto va en la configuración del API: si otra tarea lo toma antes de que PHP lo abra, se elige otro.
        let urlApi = null;
        for (let intento = 1; !urlApi; intento++) {
          const puertoApi = await navegador.puertoLibre();
          const envApi = { ...entornoConRuta(process.env, sb.api.php.dir), ...sb.api.entorno, APP_PORT: String(puertoApi), APP_URL: `http://127.0.0.1:${puertoApi}` };
          if (intento === 1) sandbox.comprobar(dirApi, sb.api.php.exe, envApi, sb.api.comprobar);
          try {
            servidores.push(await navegador.servir(dirApi, sb.api.php.exe, envApi, puertoApi));
            urlApi = `http://127.0.0.1:${puertoApi}${sb.api.ruta}`;
          } catch (e) {
            if (intento >= 3) throw e;
          }
        }
        if (dirApi !== sb.api.dir) notaApi = `API de prueba con el código de esta tarea (${dirApi}).`;
        dirsLog.push(path.join(sb.api.storage, 'logs'));
        envApp = { ...envApp, ...sb.app.entorno, [sb.api.variable]: urlApi };
        sandbox.comprobar(cwd, php.exe, envApp, sb.app.comprobar, { api: urlApi });
      } else {
        envApp = { ...envApp, ...sb.app.entorno };
        sandbox.comprobar(cwd, php.exe, envApp, sb.app.comprobar);
      }
    }
    const app = await navegador.servir(cwd, php.exe, envApp);
    servidores.push(app);
    const base = `http://${qa.host}:${app.puerto}`;
    lineas.push(`${guardar ? 'Empresa de prueba CON guardado (copias panelqa_*, DIAN simulada, correo al log)' : 'Solo lectura (no se guarda nada)'} · ${qa.host} · usuario ${qa.usuario}`);
    if (notaApi) lineas.push(notaApi);

    const logsAntes = dirsLog.map((d) => navegador.fotoLogs(d));
    const dianDesde = dian.tamanoRegistro();
    navegadorAbierto = await navegador.lanzar(qa.host);
    const contexto = await navegadorAbierto.newContext({ viewport: navegador.ESCRITORIO, ignoreHTTPSErrors: true });
    const permitir = { valor: true };
    const bloqueadas = [];
    const guardados = [];
    await contexto.route('**/*', (r) => {
      const metodo = r.request().method();
      if (guardar || permitir.valor || ['GET', 'HEAD', 'OPTIONS'].includes(metodo)) return r.continue();
      bloqueadas.push(`${metodo} ${r.request().url().replace(/^https?:\/\/[^/]+/, '')}`);
      return r.abort('blockedbyclient');
    });
    const login = await navegador.iniciarSesion(contexto, base, qa, permitir);
    if (!login.ok) throw new Error(login.error);
    const pagina = await contexto.newPage();
    pagina.on('dialog', (d) => d.accept().catch(() => {}));
    const errores = [];
    const agregar = (tipo, texto) => {
      const t = String(texto).replace(/\s+/g, ' ').trim().slice(0, 400);
      if (!errores.some((e) => e.tipo === tipo && e.texto === t)) errores.push({ tipo, texto: t });
    };
    pagina.on('pageerror', (e) => agregar('js', e.message));
    pagina.on('console', (m) => {
      if (m.type() === 'error' && !/ERR_BLOCKED_BY_CLIENT|Failed to load resource/i.test(m.text())) agregar('consola', m.text());
      else if (m.type() === 'warning' && /\[Vue warn\]/.test(m.text())) agregar('vue', m.text());
    });
    pagina.on('response', async (r) => {
      const req = r.request();
      const ruta = r.url().replace(/^https?:\/\/[^/]+/, '');
      const estado = r.status();
      if (guardar && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
        let cuerpo = '';
        try { cuerpo = String(await r.text()).replace(/\s+/g, ' ').slice(0, 600); } catch { /* sin cuerpo */ }
        guardados.push(`${req.method()} ${ruta} → ${estado} ${cuerpo}`);
      }
      if (estado < 400 || estado === 401 || estado === 419 || /favicon\.ico/i.test(ruta)) return;
      if (estado === 404 && /\/storage\//.test(ruta)) return;
      agregar('http', `${estado} ${req.method()} ${ruta}`);
    });

    const capturas = [];
    const capturar = async (nombreCaptura, movil = false) => {
      const archivo = `${Date.now().toString(36)}-${String(nombreCaptura || 'captura').replace(/[^\w-]+/g, '-').slice(0, 40)}${movil ? '-movil' : ''}.jpg`;
      if (movil) await pagina.setViewportSize(navegador.MOVIL);
      if (movil) await pagina.waitForTimeout(500);
      await pagina.screenshot({ path: path.join(carpeta, archivo), type: 'jpeg', quality: 70 });
      if (movil) await pagina.setViewportSize(navegador.ESCRITORIO);
      capturas.push(`${CARPETA}/${archivo}`);
    };

    for (const [i, paso] of pasos.entries()) {
      const dos = paso.indexOf(':');
      const accion = (dos < 0 ? paso : paso.slice(0, dos)).trim().toLowerCase();
      const valor = dos < 0 ? '' : paso.slice(dos + 1);
      const inicio = Date.now();
      try {
        let detalle = '';
        if (accion === 'ir') {
          const resp = await pagina.goto(`${base}${valor.startsWith('/') ? valor : `/${valor}`}`, { waitUntil: 'networkidle', timeout: 30000 })
            .catch((e) => { if (/Timeout/i.test(e.message)) return null; throw e; });
          await pagina.waitForTimeout(600);
          detalle = resp ? `respuesta ${resp.status()}` : 'cargó (sin quedar quieta)';
          if (resp && resp.status() >= 500) {
            const texto = String(await pagina.evaluate(() => document.body.innerText).catch(() => ''));
            agregar('php', texto.replace(/Copy as Markdown/g, '').slice(0, 500));
          }
        } else if (accion === 'clic') {
          const o = await objetivo(pagina, valor);
          if (!o) throw new Error(`No encontré "${valor}" en la pantalla.`);
          // Si otro elemento lo tapa (una tabla que se alarga mientras carga, un pie de modal fuera de vista), se centra
          // y se reintenta; si sigue tapado se le hace clic directo y se avisa: puede ser un defecto real de la pantalla.
          const tapado = await o.click({ timeout: 6000 }).then(() => null, (e) => {
            if (!/intercepts pointer events|outside of the viewport|not stable/i.test(e.message)) throw e;
            return e;
          });
          if (tapado) {
            await o.evaluate((x) => x.scrollIntoView({ block: 'center' }));
            await pagina.waitForTimeout(500);
            const sigue = await o.click({ timeout: 4000 }).then(() => null, (e) => e);
            if (sigue) {
              if (!/intercepts pointer events|outside of the viewport|not stable/i.test(sigue.message)) throw sigue;
              await o.evaluate((x) => x.click());
              const quien = (String(sigue.message).match(/- (<[^\n]*?) (?:from [^\n]*? subtree )?intercepts pointer events/) || [])[1];
              detalle = `(clic directo: ${quien ? `${limpiar(quien).slice(0, 120)} lo tapaba` : 'no se podía tocar con el ratón'}; revisa en la captura si un usuario podría hacerlo)`;
            }
          }
          await esperarCalma(pagina);
        } else if (accion === 'escribir') {
          const [nombreCampo, texto] = dividir(valor);
          const c = await campo(pagina, nombreCampo);
          if (!c) throw new Error(`No encontré el campo "${nombreCampo}".`);
          await ((await esEntrada(c)) ? c : c.locator('input, textarea').first()).fill(texto, { timeout: ESPERA_PASO });
          await pagina.waitForTimeout(300);
        } else if (accion === 'elegir') {
          const [nombreCampo, opcion] = dividir(valor);
          const c = await campo(pagina, nombreCampo);
          if (!c) throw new Error(`No encontré el campo "${nombreCampo}".`);
          if (await c.evaluate((e) => e.tagName === 'SELECT')) {
            await c.selectOption({ label: opcion }).catch(() => c.selectOption(opcion));
          } else {
            const caja = await contenedorSelect(c);
            await caja.click({ timeout: ESPERA_PASO });
            // Los select con búsqueda (clientes, productos) filtran mientras se escribe.
            const entrada = (await esEntrada(caja)) ? caja : caja.locator('input').first();
            if (await entrada.isEditable().catch(() => false)) await entrada.pressSequentially(opcion, { delay: 25 });
            await pagina.waitForTimeout(700);
            const opciones = pagina.locator('.el-select-dropdown__item, .el-select-dropdown__option-item, .el-autocomplete-suggestion li, [role=option], .el-cascader-node, .dropdown-item');
            const o = visible(opciones.filter({ hasText: opcion })).first();
            await o.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
            if (!(await o.count())) throw new Error(`El campo "${nombreCampo}" no mostró la opción "${opcion}".`);
            await o.click({ timeout: ESPERA_PASO });
          }
          await esperarCalma(pagina);
        } else if (accion === 'tecla') {
          await pagina.keyboard.press(valor || 'Enter');
          await esperarCalma(pagina);
        } else if (accion === 'esperar') {
          if (/^\d+$/.test(valor)) await pagina.waitForTimeout(Math.min(Number(valor), 30000));
          else await pagina.getByText(valor).first().waitFor({ state: 'visible', timeout: 20000 });
        } else if (accion === 'leer') {
          const zona = valor ? visible(pagina.locator(valor)).first() : await ambito(pagina).then((r) => (r === pagina ? pagina.locator('body') : r));
          const texto = String(await zona.innerText({ timeout: ESPERA_PASO })).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
          detalle = `\n${texto.slice(0, 3000)}${texto.length > 3000 ? '\n[…recortado: lee una parte con "leer:selector"]' : ''}`;
        } else if (accion === 'captura' || accion === 'movil') {
          await capturar(valor, accion === 'movil');
        } else {
          throw new Error(`Paso desconocido "${accion}". Usa --ayuda.`);
        }
        lineas.push(`${i + 1}. ${paso} ✔ ${detalle}`.trimEnd());
      } catch (e) {
        // De la traza de Playwright, el último motivo concreto (deshabilitado, tapado por otro elemento, fuera de vista).
        const motivo = String(e.message).split('\n').filter((l) => /intercepts pointer events|not enabled|not visible|not stable|outside of the viewport|disabled/i.test(l)).pop();
        lineas.push(`${i + 1}. ${paso} ✘ ${limpiar(String(e.message).split('\n')[0])}${motivo ? ` → ${limpiar(motivo).replace(/^\s*-\s*/, '').slice(0, 300)}` : ''} (${Math.round((Date.now() - inicio) / 100) / 10} s)`);
        lineas.push(`   En pantalla (${pagina.url().replace(base, '')}) → ${await resumenPantalla(pagina)}`);
        await capturar(`fallo-paso-${i + 1}`).catch(() => {});
        break;
      }
    }
    if (!capturas.length) await capturar('final').catch(() => {});
    await pagina.waitForTimeout(500);

    dirsLog.forEach((d, n) => {
      for (const texto of navegador.erroresNuevosDelLog(d, logsAntes[n])) agregar('log', `${n ? '[API] ' : ''}${texto}`);
    });
    lineas.push(`URL final: ${pagina.url().replace(base, '')}`);
    if (guardados.length) lineas.push(`Se guardó:\n${guardados.map((g) => `  ${g}`).join('\n')}`);
    if (bloqueadas.length) lineas.push(`No se guardó (solo lectura; usa --guardar para la empresa de prueba): ${[...new Set(bloqueadas)].join(', ')}`);
    const enviados = dian.leerRegistroDesde(dianDesde).lineas;
    if (enviados.length) lineas.push(`DIAN simulada (no se envió nada a la DIAN):\n${enviados.map((l) => `  ${l.replace(/^\S+\s/, '')}`).join('\n')}`);
    lineas.push(errores.length ? `Errores:\n${errores.map((e) => `  [${e.tipo}] ${e.texto}`).join('\n')}` : 'Errores: ninguno.');
    lineas.push(`Capturas (míralas con Read): ${capturas.join(', ')}`);
  } finally {
    if (navegadorAbierto) await navegadorAbierto.close().catch(() => {});
    for (const s of servidores) s.cerrar();
    try { front.restaurar(); } catch (e) { lineas.push(`Aviso: no se pudieron restaurar los compilados: ${e.message}`); }
  }
  salir(lineas.join('\n'));
}

if (require.main === module) main().catch((e) => salir(`No se pudo usar la aplicación: ${String(e.message).slice(0, 3500)}`, 1));
else module.exports = { prepararFront, prepararCopiaApi, sinCommitear, dividir };
