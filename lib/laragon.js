// Lo que Laragon tiene activo según usr\laragon.ini (sección [php], [nodejs], [mysql]… con Version=...).
// No depende de la configuración del panel: también lo usan herramientas que corren con el Node del proyecto
// (debe seguir funcionando en Node 14).
'use strict';
const fs = require('fs');
const path = require('path');

// Versión activa de una sección ("php", "nodejs", "mysql"), o null si no hay laragon.ini o no la menciona.
function versionActiva(dirLaragon, seccion) {
  let ini;
  try {
    ini = fs.readFileSync(path.join(dirLaragon, 'usr', 'laragon.ini'), 'utf8');
  } catch (e) {
    return null;
  }
  let actual = '';
  for (const linea of ini.split(/\r?\n/)) {
    const s = linea.match(/^\s*\[(.+)\]\s*$/);
    if (s) { actual = s[1].toLowerCase(); continue; }
    const v = actual === seccion.toLowerCase() && linea.match(/^\s*Version\s*=\s*(.+?)\s*$/i);
    if (v) return v[1];
  }
  return null;
}

// mysql.exe, mysqldump.exe… de la versión de MySQL activa en Laragon; si no está, el nombre solo (el del PATH).
function binMysql(dirLaragon, nombre) {
  const version = versionActiva(dirLaragon, 'mysql');
  const exe = version && path.join(dirLaragon, 'bin', 'mysql', version, 'bin', `${nombre}.exe`);
  return exe && fs.existsSync(exe) ? exe : nombre;
}

module.exports = { versionActiva, binMysql };
