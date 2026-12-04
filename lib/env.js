// Lee un archivo .env (CLAVE=valor, con o sin comillas); sin el archivo devuelve {}. Lo usan el panel y las
// herramientas de los agentes, que corren con el Node del proyecto: debe seguir funcionando en Node 14.
'use strict';
const fs = require('fs');

function leerEnv(archivo) {
  const valores = {};
  let texto;
  try {
    texto = fs.readFileSync(archivo, 'utf8');
  } catch (e) {
    return valores; // sin .env todavía
  }
  for (const linea of texto.split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) valores[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return valores;
}

module.exports = { leerEnv };
