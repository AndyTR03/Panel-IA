// "Probar en local" sin comandos: después de cambiar de rama, el panel deja el proyecto listo para abrirlo
// (dependencias de PHP y del front, .env, base de datos, pantallas compiladas) y le da una dirección que funcione:
// la de Laragon (<proyecto>.test) o, si Laragon todavía no la creó, un servidor de PHP del panel en un puerto propio.
// Si un paso falla por el código de la rama, se le puede pedir a la IA que lo arregle con un clic; si falla por el
// equipo (MySQL apagado, sin internet), se explica qué hacer en Laragon.
'use strict';
const crypto = require('crypto');
const dns = require('dns').promises;
const fs = require('fs');
const http = require('http');
const path = require('path');
const { config, configProyecto } = require('./config');
const { leerEnv } = require('./env');
const { elegirPhp, dirNodeLaragon } = require('./php');
const { ejecutar, entornoConRuta, recortar, leerJson, escribirJson, ErrorHttp } = require('./util');
const tareas = require('./tareas');
const navegador = require('./navegador');
const { activos, claveCarpeta, clavesPuestos, usaCopia } = require('./orquestador/puestos');

const ARCHIVO = () => path.join(config.datos, 'preparado.json'); // huellas y puertos por proyecto
const ID_RESERVA = (proyecto) => `preparar:${proyecto}`;
const MINUTO = 60000;

// Errores del equipo, no del código: pedirle a la IA que los arregle no sirve.
const AYUDAS_ENTORNO = [
  [/SQLSTATE\[HY000\] \[2002\]|No connection could be made|Connection refused|actively refused/i,
    'MySQL está apagado. Abre Laragon, pulsa «Iniciar todo» y luego «Reintentar».'],
  [/SQLSTATE\[HY000\] \[1045\]|Access denied for user/i,
    'MySQL rechazó el usuario o la clave del archivo .env del proyecto (DB_USERNAME y DB_PASSWORD). Pon ahí los de tu MySQL de Laragon y pulsa «Reintentar».'],
  [/getaddrinfo|Could not resolve host|ENOTFOUND|EAI_AGAIN|network|ETIMEDOUT|curl error 6/i,
    'No hay conexión a internet para descargar las dependencias. Revisa la conexión y pulsa «Reintentar».'],
  [/no se reconoce como un comando|is not recognized as an internal|spawn \S+ ENOENT|ENOENT.*(php|node|npm)/i,
    'Falta un programa en el equipo (PHP, Composer o Node). Revisa que Laragon esté completo o pulsa «Reintentar».'],
  [/requires (?:a )?PHP|Your requirements could not be resolved.*php|php extension|ext-\w+ \* -> it is missing/i,
    'El PHP activo de Laragon no sirve para este proyecto (versión o extensión). En Laragon: Menú → PHP → elige la versión que pide el proyecto, o activa la extensión, y pulsa «Reintentar».'],
  [/Vite requires Node\.js|Unsupported engine|crypto\.hash is not a function/i,
    'La versión de Node no sirve para compilar las pantallas. En Laragon: Menú → Node.js → elige una versión 20 o más nueva y pulsa «Reintentar».'],
  [/EBUSY|EPERM: operation not permitted/i,
    'Un archivo del proyecto está abierto en otro programa (el editor, el antivirus o una terminal). Ciérralo y pulsa «Reintentar».'],
];

const estados = new Map(); // proyecto -> { rama, estado, pasos, url, notas, error, inicio, fin }
const servidores = new Map(); // proyecto -> { puerto, cerrar }
let cola = { programar: () => {}, pedirAjuste: () => { throw new Error('La cola de tareas no está conectada.'); } };
const conectar = (funciones) => { cola = { ...cola, ...funciones }; };

const existe = (dir, ...partes) => fs.existsSync(path.join(dir, ...partes));
const leer = (dir, archivo) => { try { return fs.readFileSync(path.join(dir, archivo), 'utf8'); } catch { return ''; } };
const sinColores = (texto) => String(texto || '').replace(/\u001b\[[0-9;]*m/g, '');

function huella(...partes) {
  const h = crypto.createHash('sha1');
  for (const p of partes) h.update(String(p == null ? '' : p)).update('\0');
  return h.digest('hex');
}

// Huella de una carpeta (contenido de sus archivos), para saber si hay que volver a compilar las pantallas.
function huellaCarpeta(dir, relativa, maximo = 4000) {
  const h = crypto.createHash('sha1');
  const pila = [relativa];
  let vistos = 0;
  while (pila.length && vistos < maximo) {
    const actual = pila.pop();
    let entradas = [];
    try { entradas = fs.readdirSync(path.join(dir, actual), { withFileTypes: true }); } catch { continue; }
    for (const e of entradas.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const ruta = `${actual}/${e.name}`;
      if (e.isDirectory()) pila.push(ruta);
      else if (e.isFile()) {
        vistos++;
        h.update(ruta);
        try { h.update(fs.readFileSync(path.join(dir, ruta))); } catch { h.update('(sin leer)'); }
      }
    }
  }
  return h.digest('hex');
}

const leerGuardado = () => leerJson(ARCHIVO(), {});
function guardar(proyecto, cambios) {
  const todo = leerGuardado();
  todo[proyecto] = { ...(todo[proyecto] || {}), ...cambios };
  escribirJson(ARCHIVO(), todo);
}

// Las líneas CLAVE=valor de .env.example que tu .env no tiene, para agregarlas al final (no cambia las que ya tienes).
function clavesFaltantes(textoEjemplo, valoresEnv) {
  return String(textoEjemplo || '').split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=.*$/))
    .filter((m) => m && !(m[1] in valoresEnv))
    .map((m) => m[0].trim());
}

function ayudaDeEntorno(salida) {
  const texto = sinColores(salida);
  const hallada = AYUDAS_ENTORNO.find(([re]) => re.test(texto));
  return hallada ? hallada[1] : null;
}

// Lo útil de una salida larga: desde el primer error, o el final.
function resumenError(salida, max = 3500) {
  const texto = sinColores(salida).replace(/\r/g, '');
  const i = texto.search(/SQLSTATE|Exception|Error:|ERROR|error during build|Problem \d|Fatal error|PHP Parse error/);
  return (i >= 0 ? texto.slice(Math.max(0, i - 200), i + max) : recortar(texto, max)).trim();
}

// Node para el front: el que pide el proyecto en Opciones; si no, para Vite el más nuevo entre el de Laragon y el
// del panel (Vite pide Node 20 o más), y para laravel-mix/webpack el de Laragon (los viejos fallan con Node nuevo).
function dirNode(dir, cfg) {
  const laragon = dirNodeLaragon(cfg.node);
  if (cfg.node) return laragon;
  if (!['vite.config.js', 'vite.config.mjs', 'vite.config.ts'].some((f) => existe(dir, f))) return laragon;
  const deLaragon = laragon ? version(path.basename(laragon)) : null;
  return deLaragon && compararVersion(deLaragon, version(process.versions.node)) > 0 ? laragon : path.dirname(process.execPath);
}

const version = (texto) => (String(texto || '').match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
function compararVersion(a, b) {
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

// ¿Laragon ya sirve este proyecto en <nombre>.test, desde la carpeta correcta?
async function urlDeLaragon(nombre, dir) {
  const host = `${nombre.toLowerCase()}.test`;
  try {
    const { address } = await dns.lookup(host);
    if (!/^(127\.|::1$)/.test(address)) return null;
  } catch {
    return null;
  }
  const raiz = existe(dir, 'public', 'index.php') ? path.join(dir, 'public') : dir;
  const carpetas = ['apache2', 'nginx'].map((s) => path.join(config.laragon, 'etc', s, 'sites-enabled'));
  const igual = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  for (const carpeta of carpetas) {
    let archivos = [];
    try { archivos = fs.readdirSync(carpeta); } catch { continue; }
    for (const f of archivos) {
      const texto = leer(carpeta, f);
      if (!new RegExp(`(ServerName|server_name|define SITE)\\s+"?${host.replace(/\./g, '\\.')}"?`, 'i').test(texto)) continue;
      const m = texto.match(/define ROOT\s+"([^"]+)"/i) || texto.match(/DocumentRoot\s+"([^"$]+)"/i) || texto.match(/root\s+"?([^";]+)"?;/i);
      if (m && igual(m[1], raiz)) return `http://${host}`;
    }
  }
  return null;
}

function pedirPagina(url, ms = 15000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: ms }, (res) => {
      let cuerpo = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (cuerpo.length < 200000) cuerpo += d; });
      res.on('end', () => resolve({ estado: res.statusCode, cuerpo }));
    });
    req.on('timeout', () => req.destroy(new Error('tiempo agotado')));
    req.on('error', (e) => resolve({ estado: 0, cuerpo: e.message }));
  });
}

function emitir(proyecto) {
  tareas.bus.emit('evento', { tipo: 'preparacion', proyecto, datos: estado(proyecto) });
}

function estado(proyecto) {
  const e = estados.get(proyecto);
  if (!e) return null;
  return { ...e, pasos: e.pasos.map((p) => ({ ...p })) };
}

const enCurso = (proyecto) => (estados.get(proyecto) || {}).estado === 'preparando';
const url = (proyecto) => {
  const e = estados.get(proyecto);
  return e && e.url ? e.url : null;
};

// Lo que hay que hacer en este proyecto, en orden. Cada paso se salta solo si ya está hecho.
function planDePasos(dir, { soloDatos = false } = {}) {
  const laravel = existe(dir, 'artisan');
  if (soloDatos) return laravel ? [{ id: 'datos', nombre: 'Cargar los datos de prueba (db:seed)' }] : [];
  const pasos = [];
  if (existe(dir, 'composer.json')) pasos.push({ id: 'composer', nombre: 'Dependencias de PHP (composer install)' });
  if (laravel) pasos.push({ id: 'env', nombre: 'Archivo .env y clave de la aplicación' });
  let paquete = null;
  try { paquete = JSON.parse(leer(dir, 'package.json')); } catch { paquete = null; }
  if (paquete) {
    pasos.push({ id: 'npm', nombre: 'Dependencias de las pantallas (npm install)' });
    const script = ['build', 'production', 'prod'].find((s) => paquete.scripts && paquete.scripts[s]);
    if (script) pasos.push({ id: 'front', nombre: `Compilar las pantallas (npm run ${script})`, script });
  }
  if (laravel) pasos.push({ id: 'bd', nombre: 'Base de datos (crearla, migraciones y datos de prueba)' });
  if (laravel && existe(dir, 'public', 'index.php')) pasos.push({ id: 'sitio', nombre: 'Dirección para abrirlo' });
  return pasos.map((p) => ({ ...p, estado: 'pendiente', detalle: '' }));
}

class FalloPaso extends Error {
  constructor(comando, salida) {
    super(resumenError(salida));
    this.comando = comando;
    this.salida = salida;
  }
}

async function correrPasos(p, e, ctx) {
  const { dir, env, php, senal } = ctx;
  const nodeEnv = entornoConRuta(env, dirNode(dir, ctx.cfg));
  const guardado = leerGuardado()[p.nombre] || {};
  const artisan = async (args, timeoutMs = 5 * MINUTO) => {
    const r = await ejecutar(php, ['artisan', ...args, '--no-interaction'], { cwd: dir, env, timeoutMs, senal });
    if (r.codigo !== 0) throw new FalloPaso(`php artisan ${args.join(' ')}`, `${r.stdout}\n${r.stderr}`);
    return sinColores(r.stdout);
  };
  const correr = async (cmd, args, opciones, comando) => {
    const r = await ejecutar(cmd, args, { cwd: dir, senal, ...opciones });
    if (r.codigo !== 0) throw new FalloPaso(comando, `${r.stdout}\n${r.stderr}`);
    return sinColores(`${r.stdout}\n${r.stderr}`);
  };
  const versionado = async (archivo) => (await ejecutar('git', ['ls-files', '--error-unmatch', archivo], { cwd: dir })).codigo === 0;
  const ignorado = async (archivo) => (await ejecutar('git', ['check-ignore', '-q', archivo], { cwd: dir })).codigo === 0;

  const hacer = {
    async composer() {
      const lock = existe(dir, 'composer.lock');
      const firma = huella(lock ? leer(dir, 'composer.lock') : leer(dir, 'composer.json'), leer(dir, 'composer.json'), php);
      if (existe(dir, 'vendor', 'autoload.php') && guardado.composer === firma) return 'Ya estaban instaladas.';
      const phar = path.join(config.laragon, 'bin', 'composer', 'composer.phar');
      const composer = (args) => (fs.existsSync(phar)
        ? correr(php, [phar, ...args], { env, timeoutMs: 20 * MINUTO }, `composer ${args[0]}`)
        : correr('composer', args, { env, shell: true, timeoutMs: 20 * MINUTO }, `composer ${args[0]}`));
      let salida = await composer(['install', '--no-interaction', '--no-progress']);
      // El composer.lock no está en el repositorio y quedó viejo frente al composer.json de esta rama.
      if (/lock file is not up to date/i.test(salida) && lock && !(await versionado('composer.lock'))) {
        salida = await composer(['update', '--no-interaction', '--no-progress']);
      }
      guardar(p.nombre, { composer: huella(leer(dir, 'composer.lock') || leer(dir, 'composer.json'), leer(dir, 'composer.json'), php) });
      return /Nothing to install/i.test(salida) ? 'Ya estaban instaladas.' : 'Instaladas.';
    },
    async env() {
      const hechos = [];
      const archivo = path.join(dir, '.env');
      if (!fs.existsSync(archivo) && existe(dir, '.env.example')) {
        fs.copyFileSync(path.join(dir, '.env.example'), archivo);
        hechos.push('se creó .env desde .env.example');
      } else if (fs.existsSync(archivo)) {
        const faltan = clavesFaltantes(leer(dir, '.env.example'), leerEnv(archivo));
        if (faltan.length) {
          const actual = fs.readFileSync(archivo, 'utf8');
          fs.appendFileSync(archivo, `${actual.endsWith('\n') ? '' : '\n'}\n# Agregadas por el Panel IA desde .env.example\n${faltan.join('\n')}\n`);
          hechos.push(`se agregaron ${faltan.length} variable(s) nuevas de .env.example (${faltan.map((l) => l.split('=')[0]).slice(0, 4).join(', ')}${faltan.length > 4 ? '…' : ''})`);
        }
      }
      if (!fs.existsSync(archivo)) return 'El proyecto no trae .env.example: se usa la configuración por defecto.';
      if (!leerEnv(archivo).APP_KEY) {
        await artisan(['key:generate', '--force']);
        hechos.push('se generó la clave de la aplicación');
      }
      // Sin la caché de configuración y de rutas de otra rama (no tocan la base de datos).
      for (const comando of ['config:clear', 'route:clear', 'view:clear']) await artisan([comando]).catch(() => {});
      return hechos.length ? `Listo: ${hechos.join('; ')}.` : 'Ya estaba listo.';
    },
    async npm() {
      const lock = leer(dir, 'package-lock.json');
      const firma = huella(lock || leer(dir, 'package.json'), leer(dir, 'package.json'));
      if (existe(dir, 'node_modules') && guardado.npm === firma) return 'Ya estaban instaladas.';
      // --no-save: con otra versión de npm, "npm install" reescribe el package-lock.json versionado; ese cambio
      // ensuciaría tu carpeta y "Volver" no podría cambiar de rama.
      await correr('npm', ['install', '--no-audit', '--no-fund', '--no-save'], { env: nodeEnv, shell: true, timeoutMs: 20 * MINUTO }, 'npm install');
      guardar(p.nombre, { npm: huella(leer(dir, 'package-lock.json') || leer(dir, 'package.json'), leer(dir, 'package.json')) });
      return 'Instaladas.';
    },
    async front(paso) {
      const vite = ['vite.config.js', 'vite.config.mjs', 'vite.config.ts'].some((f) => existe(dir, f));
      const manifiesto = vite ? 'public/build/manifest.json' : 'public/mix-manifest.json';
      // Si lo compilado está en el repositorio, cada rama ya trae el suyo: compilarlo dejaría cambios en tu carpeta.
      if (!(await ignorado(manifiesto))) return 'La rama ya trae las pantallas compiladas.';
      const firma = huella(huellaCarpeta(dir, 'resources'), leer(dir, 'vite.config.js'), leer(dir, 'vite.config.ts'), leer(dir, 'webpack.mix.js'),
        leer(dir, 'package.json'), leer(dir, 'tailwind.config.js'), leer(dir, 'postcss.config.js'));
      if (existe(dir, ...manifiesto.split('/')) && guardado.front === firma) return 'Ya estaban compiladas.';
      await correr('npm', ['run', paso.script], { env: nodeEnv, shell: true, timeoutMs: 20 * MINUTO }, `npm run ${paso.script}`);
      guardar(p.nombre, { front: firma });
      return 'Compiladas.';
    },
    async bd() {
      const salida = await artisan(['migrate', '--force'], 10 * MINUTO);
      const nuevas = (salida.match(/^\s*\d{4}_\d\d_\d\d_\d{6}_\S+\s.*DONE/gm) || []).length;
      const nueva = /Creating migration table|Preparing database|Migration table created/i.test(salida);
      if (nueva && existe(dir, 'database', 'seeders', 'DatabaseSeeder.php')) {
        await artisan(['db:seed', '--force'], 10 * MINUTO);
        return `Base de datos nueva: ${nuevas} migración(es) y datos de prueba cargados.`;
      }
      return nuevas ? `${nuevas} migración(es) nueva(s) aplicada(s).` : 'Al día.';
    },
    async datos() {
      await artisan(['db:seed', '--force'], 10 * MINUTO);
      return 'Datos de prueba cargados.';
    },
    async sitio() {
      let direccion = await urlDeLaragon(p.nombre, dir);
      if (!direccion) {
        const previo = servidores.get(p.nombre);
        if (previo && await pedirPagina(`http://127.0.0.1:${previo.puerto}/`, 5000).then((r) => r.estado > 0)) {
          direccion = `http://127.0.0.1:${previo.puerto}`;
        } else {
          if (previo) previo.cerrar();
          let servidor;
          try {
            servidor = await navegador.servir(dir, php, env, guardado.puerto || null);
          } catch {
            servidor = await navegador.servir(dir, php, env);
          }
          servidores.set(p.nombre, servidor);
          guardar(p.nombre, { puerto: servidor.puerto });
          direccion = `http://127.0.0.1:${servidor.puerto}`;
        }
        e.notas.push(`Laragon todavía no tiene la dirección ${p.nombre.toLowerCase()}.test, así que el panel abrió el proyecto en ${direccion} (queda encendido mientras el panel esté abierto). Para usar la de Laragon: en Laragon pulsa «Detener» y luego «Iniciar todo».`);
      }
      const logs = navegador.fotoLogs(dir);
      const r = await pedirPagina(`${direccion}/`);
      if (r.estado === 0) throw new FalloPaso(`abrir ${direccion}`, `No responde: ${r.cuerpo}`);
      if (r.estado >= 500) {
        const titulo = (r.cuerpo.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
        const errores = navegador.erroresNuevosDelLog(dir, logs);
        throw new FalloPaso(`abrir ${direccion}`, `La página de inicio responde con error ${r.estado}${titulo ? ` (${titulo.trim()})` : ''}.\n${errores.join('\n')}`);
      }
      e.url = direccion;
      return direccion;
    },
  };

  for (const paso of e.pasos) {
    if (senal.aborted) throw new FalloPaso(paso.nombre, 'Se detuvo porque el panel se está cerrando.');
    paso.estado = 'corriendo';
    emitir(p.nombre);
    try {
      paso.detalle = await hacer[paso.id](paso);
      paso.estado = 'ok';
    } catch (err) {
      paso.estado = 'error';
      paso.detalle = err instanceof FalloPaso ? err.comando : err.message;
      throw Object.assign(err, { paso });
    } finally {
      emitir(p.nombre);
    }
  }
}

// Aparta tu carpeta mientras se prepara: ninguna tarea de la IA ni otra rama la cambia a mitad de un composer install.
function reservar(p) {
  const claves = usaCopia(p.nombre) ? [claveCarpeta(p.nombre)] : [...clavesPuestos(p.nombre), claveCarpeta(p.nombre)];
  if (claves.some((k) => activos.has(k))) return null;
  const reserva = { id: ID_RESERVA(p.nombre), controlador: new AbortController(), motivo: null, reserva: true, preparar: true };
  for (const k of claves) activos.set(k, reserva);
  return () => {
    for (const k of claves) if (activos.get(k) === reserva) activos.delete(k);
    setImmediate(() => cola.programar());
  };
}

// Empieza a preparar (no espera a que termine: el avance llega por los eventos y GET .../preparacion).
function iniciar(p, { rama, tareaId = null, soloDatos = false } = {}) {
  if (enCurso(p.nombre)) throw new ErrorHttp(409, 'El panel ya está preparando este proyecto. Espera a que termine.');
  const cfg = configProyecto(p.nombre);
  const elegido = elegirPhp(p.dir, cfg.php);
  const php = elegido && !elegido.error ? elegido.exe : 'php';
  const pasos = planDePasos(p.dir, { soloDatos });
  const anterior = estados.get(p.nombre);
  const e = {
    proyecto: p.nombre, rama, tareaId, estado: 'preparando', pasos, notas: [], error: null,
    url: soloDatos && anterior ? anterior.url : null, inicio: new Date().toISOString(), fin: null,
  };
  estados.set(p.nombre, e);
  if (!pasos.length) {
    e.estado = 'listo';
    e.fin = e.inicio;
    emitir(p.nombre);
    return estado(p.nombre);
  }
  const liberar = reservar(p);
  if (!liberar) {
    estados.delete(p.nombre);
    throw new ErrorHttp(409, 'La IA está usando tu carpeta. Espera a que termine para probar.');
  }
  const senal = activos.get(claveCarpeta(p.nombre)).controlador.signal;
  const env = entornoConRuta(process.env, elegido && !elegido.error ? elegido.dir : null);
  emitir(p.nombre);
  correrPasos(p, e, { dir: p.dir, env, php, senal, cfg })
    .then(() => { e.estado = 'listo'; })
    .catch((err) => {
      e.estado = 'error';
      const salida = err.salida || err.message;
      const ayuda = ayudaDeEntorno(salida);
      e.error = {
        paso: err.paso ? err.paso.nombre : 'Preparar',
        comando: err.comando || null,
        salida: resumenError(salida),
        deEntorno: Boolean(ayuda),
        ayuda: ayuda || 'Parece un problema del código de la rama. Pulsa «Que la IA lo arregle» y el panel le pasa este error.',
      };
    })
    .finally(() => {
      e.fin = new Date().toISOString();
      liberar();
      emitir(p.nombre);
    });
  return estado(p.nombre);
}

// El pedido de ajuste con el error, para que la IA lo corrija en la rama.
function textoArreglo(e) {
  return [
    `Al pulsar «Probar en local», el panel no pudo dejar la rama lista: falló el paso «${e.error.paso}».`,
    e.error.comando ? `Comando: \`${e.error.comando}\`` : '',
    'Salida:',
    '```',
    e.error.salida,
    '```',
    'Corrígelo en la rama para que ese paso funcione en una instalación limpia (dependencias, migraciones, seeders y la página de inicio). No cambies el .env local: si hace falta una variable nueva, agrégala a .env.example.',
  ].filter(Boolean).join('\n');
}

function pedirArreglo(proyecto) {
  const e = estados.get(proyecto);
  if (!e || e.estado !== 'error') throw new ErrorHttp(400, 'No hay un error de preparación para arreglar.');
  if (e.error.deEntorno) throw new ErrorHttp(400, `Esto no es del código: ${e.error.ayuda}`);
  if (!e.tareaId) throw new ErrorHttp(400, 'Esta rama no es de una tarea del panel: pídele el arreglo a la IA desde su tarea.');
  const c = cola.pedirAjuste(e.tareaId, textoArreglo(e));
  e.error.arregloPedido = true;
  emitir(proyecto);
  return { ok: true, comentario: c && c.id, tareaId: e.tareaId };
}

// Al cerrar el panel (servidor.js): los servidores de PHP que abrió para probar no quedan encendidos.
function detenerServidores() {
  for (const s of servidores.values()) s.cerrar();
  servidores.clear();
}

module.exports = {
  iniciar, estado, enCurso, url, pedirArreglo, conectar, detenerServidores,
  // Para las pruebas.
  clavesFaltantes, ayudaDeEntorno, resumenError, planDePasos, textoArreglo, urlDeLaragon,
};
