// Empresa de prueba con guardado (config/proyectos.json → "qa": { "guardado": {...} }): copias de las bases del
// proyecto, y de las del API que emite los documentos, donde los agentes sí pueden guardar al probar en el navegador
// (crear una factura, una nota, un recibo de caja) y revisar después los totales y los asientos.
//
// Nada llega a las bases reales ni sale del equipo:
// - Las copias se llaman panelqa_* y las aplicaciones de prueba entran con un usuario de MySQL que solo puede tocar
//   esas bases: aunque algo apuntara a una base real, MySQL lo rechaza.
// - Antes de abrir, una sonda arranca cada aplicación con su entorno de prueba y confirma la base, el usuario y el
//   correo que de verdad va a usar (la configuración cacheada se ignora con APP_CONFIG_CACHE).
// - El API de prueba manda los documentos a la DIAN simulada del panel (lib/dian-simulada.js), el correo va al log y
//   las demás salidas a Internet se cortan con un proxy que no existe.
// Las copias se rehacen solas una vez al día (o si cambia la configuración): cada día se empieza con datos limpios.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { config, configProyecto } = require('./config');
const { elegirPhp } = require('./php');

const PREFIJO = 'panelqa_';
const DIR = path.join(config.datos, 'sandbox');
const VIGENCIA = 20 * 3600 * 1000;
const USUARIO_PANEL = 'panelqa';
const PROXY_MUERTO = 'http://127.0.0.1:9';
const { CONFIG_LARAVEL: SONDA } = require('./herramientas');
const { leerEnv } = require('./env');
const { binMysql: binMysqlDe } = require('./laragon');
// Ruta relativa a la carpeta del proyecto que nunca existe: Laravel lee la configuración de los archivos y del
// entorno aunque el proyecto tenga `php artisan config:cache`.
const SIN_CACHE = 'storage/framework/panelqa-sin-cache.php';

const urlDian = () => `http://127.0.0.1:${config.puerto}/dian-simulada/WcfDianCustomerServices.svc`;
const esCopia = (nombre) => typeof nombre === 'string' && nombre.startsWith(PREFIJO) && /^[A-Za-z0-9_]+$/.test(nombre);
const leerJson = (archivo) => { try { return JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { return null; } };

// mysql.exe y mysqldump.exe de la versión que tiene activa Laragon.
const binMysql = (nombre) => binMysqlDe(config.laragon, nombre);

// Usuario administrador: el del .env del proyecto (en Laragon, root).
function conexionAdmin(dirProyecto) {
  const env = leerEnv(path.join(dirProyecto, '.env'));
  if (!env.DB_USERNAME) throw new Error(`Falta DB_USERNAME en ${path.join(dirProyecto, '.env')}.`);
  return {
    usuario: env.DB_USERNAME,
    clave: env.DB_PASSWORD || '',
    host: !env.DB_HOST || env.DB_HOST === 'localhost' ? '127.0.0.1' : env.DB_HOST,
    puerto: env.DB_PORT || '3306',
  };
}

const argsConexion = (con) => ['-u', con.usuario, '-h', con.host, '-P', String(con.puerto), '--default-character-set=utf8mb4'];
const entornoMysql = (con) => {
  const e = { ...process.env };
  if (con.clave) e.MYSQL_PWD = con.clave; else delete e.MYSQL_PWD;
  return e;
};

function sql(con, sentencias, base) {
  const r = spawnSync(binMysql('mysql'), [...argsConexion(con), '--batch', '--skip-column-names', '-e', sentencias, ...(base ? [base] : [])], {
    encoding: 'utf8', env: entornoMysql(con), timeout: 120000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  const error = String(r.stderr || '').split(/\r?\n/).filter((l) => l && !/Using a password/i.test(l)).join('\n');
  if (r.error || r.status !== 0) throw new Error(`MySQL: ${(r.error && r.error.message) || error || `código ${r.status}`}`);
  return String(r.stdout || '').trim();
}

// Copia una base completa en otra llamada panelqa_* (si ya existía, se rehace).
function clonar(con, origen, destino) {
  if (!esCopia(destino)) throw new Error(`La copia "${destino}" debe llamarse ${PREFIJO}...: el panel nunca borra ni reescribe otra base.`);
  if (!/^[A-Za-z0-9_$-]+$/.test(origen)) throw new Error(`Nombre de base inválido: ${origen}`);
  const juego = sql(con, `SELECT CONCAT(DEFAULT_CHARACTER_SET_NAME, ' ', DEFAULT_COLLATION_NAME) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${origen}'`);
  if (!juego) throw new Error(`No existe la base ${origen}.`);
  const [charset, collation] = juego.split(' ');
  sql(con, `DROP DATABASE IF EXISTS \`${destino}\`; CREATE DATABASE \`${destino}\` CHARACTER SET ${charset} COLLATE ${collation};`);
  return new Promise((resolve, reject) => {
    const env = entornoMysql(con);
    const volcado = spawn(binMysql('mysqldump'), [...argsConexion(con), '--single-transaction', '--quick', '--routines', '--triggers', '--skip-lock-tables', origen], { env, windowsHide: true });
    const carga = spawn(binMysql('mysql'), [...argsConexion(con), destino], { env, windowsHide: true });
    let errores = '';
    const juntar = (d) => { errores += String(d).split(/\r?\n/).filter((l) => l && !/Using a password/i.test(l)).join('\n'); };
    volcado.stderr.on('data', juntar);
    carga.stderr.on('data', juntar);
    volcado.stdout.pipe(carga.stdin);
    let fin = 0;
    const codigos = {};
    const cerrar = (quien) => (codigo) => {
      codigos[quien] = codigo;
      if (++fin < 2) return;
      if (codigos.volcado === 0 && codigos.carga === 0) resolve();
      else reject(new Error(`No se pudo copiar ${origen} en ${destino}: ${errores.slice(0, 500) || JSON.stringify(codigos)}`));
    };
    volcado.on('close', cerrar('volcado'));
    carga.on('close', cerrar('carga'));
    volcado.on('error', (e) => reject(e));
    carga.on('error', (e) => reject(e));
  });
}

// Usuario de MySQL de una copia con la misma clave que el original (multiempresa: cada empresa entra a su base con
// un usuario propio cuya clave calcula la aplicación). Solo tiene permisos sobre su copia.
function copiarUsuario(con, origen, destino, base) {
  if (!esCopia(destino) || !esCopia(base)) throw new Error(`El usuario "${destino}" y su base deben llamarse ${PREFIJO}...`);
  const hosts = sql(con, `SELECT host FROM mysql.user WHERE user = '${origen.replace(/'/g, '')}'`).split(/\r?\n/).filter(Boolean);
  if (!hosts.length) throw new Error(`No existe el usuario de MySQL ${origen}.`);
  for (const host of hosts) {
    const crear = sql(con, `SHOW CREATE USER '${origen}'@'${host}'`);
    const m = crear.match(/IDENTIFIED WITH '([\w]+)'(?: AS '([^']*)')?/);
    if (!m) throw new Error(`No pude leer la clave del usuario ${origen}@${host}.`);
    sql(con, `DROP USER IF EXISTS '${destino}'@'${host}'; CREATE USER '${destino}'@'${host}' IDENTIFIED WITH '${m[1]}'${m[2] ? ` AS '${m[2]}'` : ''}; GRANT ALL PRIVILEGES ON \`${base}\`.* TO '${destino}'@'${host}';`);
  }
}

// Usuario con el que entran las aplicaciones de prueba: solo puede tocar las bases panelqa_*.
function usuarioPanel(con) {
  const archivo = path.join(DIR, 'mysql.json');
  let datos = leerJson(archivo);
  if (!datos || !datos.clave) {
    datos = { usuario: USUARIO_PANEL, clave: crypto.randomBytes(18).toString('hex') };
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(archivo, JSON.stringify(datos, null, 2));
  }
  for (const host of ['localhost', '127.0.0.1']) {
    sql(con, `CREATE USER IF NOT EXISTS '${USUARIO_PANEL}'@'${host}' IDENTIFIED BY '${datos.clave}'; ALTER USER '${USUARIO_PANEL}'@'${host}' IDENTIFIED BY '${datos.clave}'; GRANT ALL PRIVILEGES ON \`panelqa\\_%\`.* TO '${USUARIO_PANEL}'@'${host}';`);
  }
  return datos;
}

const reemplazar = (texto) => String(texto).replace(/\{dian\}/g, urlDian());

function aplicarSql(con, lista) {
  for (const s of lista || []) sql(con, reemplazar(s));
}

// Cada consulta de "verificar" debe dar 0 (por ejemplo, ninguna empresa de la copia apunta a una base real).
function verificar(con, lista) {
  for (const s of lista || []) {
    const valor = sql(con, reemplazar(s));
    if (valor !== '0') throw new Error(`La copia no quedó aislada: "${s}" dio ${valor || '(nada)'} y debía dar 0.`);
  }
}

// Copia del storage del API (certificados, fuentes, plantillas) sin logs, sesiones ni cachés: lo que el API de prueba
// escriba queda ahí y no pisa archivos reales con el mismo consecutivo.
function copiarStorage(dirApi, destino) {
  const origen = path.join(dirApi, 'storage');
  if (!fs.existsSync(origen)) throw new Error(`No existe ${origen}.`);
  if (!path.resolve(destino).startsWith(path.resolve(DIR) + path.sep)) throw new Error(`Destino de storage inválido: ${destino}`);
  fs.rmSync(destino, { recursive: true, force: true });
  const vaciar = ['logs', path.join('framework', 'sessions'), path.join('framework', 'cache', 'data'), path.join('framework', 'views')];
  fs.cpSync(origen, destino, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(origen, src);
      return !vaciar.some((v) => rel.startsWith(v + path.sep));
    },
  });
  for (const v of vaciar) fs.mkdirSync(path.join(destino, v), { recursive: true });
}

async function conCandado(nombre, fn) {
  const candado = path.join(DIR, `${nombre}.lock`);
  fs.mkdirSync(DIR, { recursive: true });
  for (let i = 0; ; i++) {
    try {
      fs.writeFileSync(candado, String(process.pid), { flag: 'wx' });
      break;
    } catch {
      let edad = 0;
      try { edad = Date.now() - fs.statSync(candado).mtimeMs; } catch { continue; }
      if (edad > 15 * 60000) { fs.rmSync(candado, { force: true }); continue; }
      if (i > 900) throw new Error('Otra prueba está preparando la empresa de prueba desde hace mucho; intenta de nuevo.');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(candado, { force: true });
  }
}

function configGuardado(nombre) {
  const cfg = configProyecto(nombre);
  return cfg.qa && cfg.qa.guardado ? cfg.qa.guardado : null;
}

// Rehace las copias si hace falta y devuelve cómo arrancar la aplicación y el API de prueba.
async function preparar(nombre, { forzar = false, aviso = () => {} } = {}) {
  const g = configGuardado(nombre);
  if (!g) throw new Error(`${nombre} no tiene empresa de prueba con guardado ("qa.guardado" en config/proyectos.json).`);
  const dirProyecto = path.join(config.www, nombre);
  const dirApi = g.api ? path.join(config.www, g.api.repo) : null;
  const firma = crypto.createHash('sha1').update(JSON.stringify(g) + urlDian()).digest('hex');
  const archivoEstado = path.join(DIR, `${nombre}.json`);
  const vigente = () => {
    const e = leerJson(archivoEstado);
    return e && e.firma === firma && Date.now() - e.fecha < VIGENCIA;
  };
  const con = conexionAdmin(dirProyecto);
  const credenciales = usuarioPanel(con);
  const storageApi = path.join(DIR, `${nombre}-api-storage`);
  if (forzar || !vigente() || (g.api && !fs.existsSync(path.join(storageApi, 'app')))) {
    await conCandado(nombre, async () => {
      if (!forzar && vigente() && (!g.api || fs.existsSync(path.join(storageApi, 'app')))) return;
      const inicio = Date.now();
      aviso('Preparando la empresa de prueba (copia de las bases; tarda un minuto, una vez al día)…');
      fs.rmSync(archivoEstado, { force: true });
      for (const [origen, destino] of Object.entries(g.bases || {})) await clonar(con, origen, destino);
      for (const [origen, destino] of Object.entries(g.usuarios || {})) copiarUsuario(con, origen, destino, destino);
      aplicarSql(con, g.sql);
      verificar(con, g.verificar);
      if (g.api) {
        const conApi = conexionAdmin(dirApi);
        for (const [origen, destino] of Object.entries(g.api.bases || {})) await clonar(conApi, origen, destino);
        aplicarSql(conApi, g.api.sql);
        verificar(conApi, g.api.verificar);
        copiarStorage(dirApi, storageApi);
      }
      fs.writeFileSync(archivoEstado, JSON.stringify({ firma, fecha: Date.now(), segundos: Math.round((Date.now() - inicio) / 1000) }, null, 2));
      aviso(`Empresa de prueba lista en ${Math.round((Date.now() - inicio) / 1000)} s.`);
    });
  }
  const comun = {
    DB_USERNAME: credenciales.usuario,
    DB_PASSWORD: credenciales.clave,
    APP_CONFIG_CACHE: SIN_CACHE,
    MAIL_MAILER: 'log',
    MAIL_DRIVER: 'log',
    HTTP_PROXY: PROXY_MUERTO,
    HTTPS_PROXY: PROXY_MUERTO,
    NO_PROXY: '127.0.0.1,localhost',
  };
  return {
    app: { entorno: { ...(g.entorno || {}), ...comun }, comprobar: g.comprobar || {} },
    api: g.api ? {
      dir: dirApi,
      // Sus XML, PDF, ZIP y logs van a una copia de su storage, nunca a la carpeta real.
      storage: storageApi,
      php: elegirPhp(dirApi, configProyecto(g.api.repo).php),
      entorno: { ...(g.api.entorno || {}), ...comun, LARAVEL_STORAGE_PATH: storageApi },
      comprobar: { ...(g.api.comprobar || {}), '@storage_path': storageApi },
      variable: g.api.variable,
      ruta: g.api.ruta || '/',
    } : null,
  };
}

// Arranca la aplicación con su entorno de prueba (sin atender peticiones) y confirma que usa lo que debe. Si no, no
// se abre nada: mejor no probar que escribir en una base real.
// extras: valores que solo se conocen al arrancar, como {api} (la dirección del API de prueba).
function comprobar(dir, phpExe, env, esperado, extras = {}) {
  const claves = Object.keys(esperado);
  if (!claves.length) throw new Error('Falta "comprobar" en la configuración de la empresa de prueba: sin eso no se puede confirmar que la aplicación usa las copias.');
  const r = spawnSync(phpExe || 'php', [SONDA, dir, ...claves], { cwd: dir, env, encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  let valores;
  try {
    valores = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop());
  } catch {
    throw new Error(`No se pudo comprobar la configuración de ${dir}: ${String(r.stderr || r.stdout || '').slice(0, 400)}`);
  }
  const ruta = (r) => path.resolve(r).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  for (const clave of claves) {
    let valor = valores[clave] == null ? '' : String(valores[clave]);
    let quiere = reemplazar(esperado[clave]).replace(/{api}/g, extras.api || '');
    if (clave.startsWith('@') && valor) { valor = ruta(valor); quiere = ruta(quiere); }
    if (valor !== quiere) throw new Error(`La aplicación de prueba en ${dir} usaría ${clave} = "${valor}" en vez de "${quiere}": no se abre la empresa de prueba.`);
  }
}

module.exports = { preparar, comprobar, configGuardado, urlDian, PREFIJO };
