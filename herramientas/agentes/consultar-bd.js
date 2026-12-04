// Consulta de SOLO LECTURA a MySQL para los agentes del panel (por ejemplo, para revisar un registro que
// generaste al probar una rama). Usa los datos de conexión del propio proyecto (su .env: DB_HOST, DB_PORT,
// DB_USERNAME, DB_PASSWORD, DB_DATABASE) y no deja modificar ni borrar nada:
//   1. solo acepta una sentencia de lectura (SELECT, SHOW, DESCRIBE, EXPLAIN);
//   2. abre la sesión en modo solo lectura de MySQL (SET SESSION TRANSACTION READ ONLY): el servidor
//      rechaza cualquier escritura aunque la sentencia pasara el primer filtro.
// Si en el .env del panel hay MYSQL_LECTURA_USUARIO y MYSQL_LECTURA_CLAVE (un usuario con solo SELECT),
// se usa ese usuario en lugar del del proyecto.
//
// Uso:  node consultar-bd.js                       -> lista las bases de datos
//       node consultar-bd.js "SELECT ..."           -> en la base del proyecto (DB_DATABASE de su .env)
//       node consultar-bd.js <base> "SELECT ..."    -> en otra base (por ejemplo, la de una empresa)
//
// Compatible con Node 14 (el que suele tener activo Laragon).
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..', '..');
const { leerEnv } = require(path.join(RAIZ, 'lib', 'env'));
const { binMysql } = require(path.join(RAIZ, 'lib', 'laragon'));
const MAX_FILAS = 200;
const MAX_SALIDA = 60000;

function salir(mensaje, codigo) {
  process.stdout.write(`${mensaje}\n`);
  process.exit(codigo);
}

// El mysql.exe de la versión que tiene activa Laragon (laragon.ini, sección [mysql]). El panel pasa su carpeta.
const mysqlDeLaragon = () => binMysql(process.env.PANEL_LARAGON_DIR || 'C:/laragon', 'mysql');

// Solo una sentencia de lectura: SELECT, SHOW, DESCRIBE/DESC, EXPLAIN o WITH ... SELECT.
function validar(sql) {
  const limpio = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)(--|#)[^\n]*/g, ' ')
    .trim()
    .replace(/;\s*$/, '');
  if (!limpio) return { error: 'La consulta está vacía.' };
  const TEXTOS = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`/g;
  const sinTextos = limpio.replace(TEXTOS, "''");
  if (sinTextos.includes(';')) return { error: 'Solo se permite una sentencia por consulta.' };
  // El cliente mysql tiene sus propios comandos: con barra invertida (\g termina la sentencia, \! corre un
  // programa, \T escribe un archivo) o al comienzo de una línea (source, system, delimiter). Fuera de los
  // textos entre comillas no se acepta ninguna barra invertida y los saltos de línea pasan a ser espacios.
  if (sinTextos.includes('\\')) return { error: 'La consulta no puede tener barras invertidas (\\) fuera de los textos entre comillas.' };
  const enUnaLinea = limpio.replace(new RegExp(`(${TEXTOS.source})|[\\r\\n]+`, 'g'), (m, texto) => texto || ' ');
  const primera = (sinTextos.match(/^\s*\(?\s*([a-z]+)/i) || [])[1] || '';
  if (!/^(select|show|describe|desc|explain|with)$/i.test(primera)) {
    return { error: 'Solo se permiten consultas de lectura (SELECT, SHOW, DESCRIBE, EXPLAIN). Nunca se modifican ni se borran datos.' };
  }
  if (/\b(into\s+(out|dump)file|load_file|sleep|benchmark|get_lock|for\s+update|lock\s+in\s+share\s+mode|insert|update|delete|replace|drop|alter|create|truncate|grant|revoke|rename|call|handler|load\s+data)\b/i.test(sinTextos)) {
    return { error: 'La consulta tiene una instrucción que no es de lectura. Nunca se modifican ni se borran datos.' };
  }
  return { sql: enUnaLinea };
}

function main() {
  const panel = leerEnv(path.join(RAIZ, '.env'));
  if (/^(no|false|0)$/i.test(panel.BD_LECTURA || '')) salir('Las consultas a la base de datos están apagadas (BD_LECTURA=no en el .env del panel).', 2);

  // El proyecto: el que indica el panel o la carpeta desde donde se ejecuta.
  const dirProyecto = process.env.PANEL_PROYECTO_DIR || process.cwd();
  const proyecto = leerEnv(path.join(dirProyecto, '.env'));
  if (/pgsql|postgres/i.test(proyecto.DB_CONNECTION || '')) salir('Este proyecto usa PostgreSQL: por ahora solo se pueden consultar bases MySQL.', 2);
  const propio = Boolean(panel.MYSQL_LECTURA_USUARIO && panel.MYSQL_LECTURA_CLAVE);
  const usuario = propio ? panel.MYSQL_LECTURA_USUARIO : proyecto.DB_USERNAME;
  const clave = propio ? panel.MYSQL_LECTURA_CLAVE : (proyecto.DB_PASSWORD || '');
  if (!usuario) salir(`No encontré los datos de conexión: falta DB_USERNAME en ${path.join(dirProyecto, '.env')}.`, 2);
  const hostProyecto = !proyecto.DB_HOST || proyecto.DB_HOST === 'localhost' ? '127.0.0.1' : proyecto.DB_HOST;

  const args = process.argv.slice(2);
  let base = null;
  let sql = 'SHOW DATABASES';
  if (args.length === 1) {
    sql = args[0];
    base = proyecto.DB_DATABASE || null;
  } else if (args.length >= 2) {
    base = args[0];
    sql = args.slice(1).join(' ');
  }
  if (base && !/^[A-Za-z0-9_$-]+$/.test(base)) salir(`Nombre de base inválido: ${base}`, 2);
  const v = validar(sql);
  if (v.error) salir(v.error, 2);

  const argumentos = [
    '-u', usuario,
    '-h', panel.MYSQL_HOST || hostProyecto,
    '-P', panel.MYSQL_PUERTO || proyecto.DB_PORT || '3306',
    '--batch', '--default-character-set=utf8mb4',
    '-e', `SET SESSION TRANSACTION READ ONLY; SET SESSION sql_select_limit=${MAX_FILAS}; SET SESSION max_execution_time=20000; ${v.sql}`,
  ];
  if (base) argumentos.push(base);
  const entorno = Object.assign({}, process.env);
  if (clave) entorno.MYSQL_PWD = clave; else delete entorno.MYSQL_PWD;
  const r = spawnSync(panel.MYSQL_BIN || mysqlDeLaragon(), argumentos, {
    encoding: 'utf8', env: entorno, timeout: 30000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) salir(`No se pudo ejecutar mysql: ${r.error.message}`, 1);
  const error = String(r.stderr || '').split(/\r?\n/).filter((l) => l && !/Using a password/i.test(l)).join('\n');
  if (r.status !== 0) salir(error || `mysql terminó con código ${r.status}`, 1);
  let salida = String(r.stdout || '');
  const filas = salida.split('\n').filter(Boolean).length - 1;
  if (salida.length > MAX_SALIDA) salida = `${salida.slice(0, MAX_SALIDA)}\n[…recortado: la salida es muy larga; pide menos columnas o filas]`;
  if (filas >= MAX_FILAS) salida += `\n[Se muestran como máximo ${MAX_FILAS} filas: acota con WHERE o LIMIT.]`;
  salir(`${base ? `(base: ${base})\n` : ''}${salida.trim() || '(sin filas)'}`, 0);
}

if (require.main === module) main();
else module.exports = { validar };
