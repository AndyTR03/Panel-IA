// Compilación del front (config/proyectos.json → "compilar"): qué archivos son fuentes, cuáles son lo compilado
// y cómo leer los errores. Lo usan el pipeline (compila antes del commit) y herramientas/agentes/navegar.js
// (compila antes de abrir la pantalla), así que los dos deciden igual. Debe seguir funcionando en Node 14.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ES_FUENTE_FRONT = /\.(vue|jsx?|tsx?|s[ac]ss|less|css)$/i;
const ES_ESTILO = /\.(s[ac]ss|less|css)$/i;
// Errores del entorno (falta Node o dependencias), no del código: no tiene sentido pedirle a la IA que los arregle.
const ERROR_ENTORNO_COMPILAR = /Cannot find module '(?:laravel-mix|webpack|vite|cross-env)|ERR_OSSL|no se reconoce como un comando|is not recognized as an internal|missing script|spawn \S+ ENOENT/i;
// Lo que genera la compilación cuando el proyecto no dice otra cosa ("salidasCompilacion").
const SALIDAS_POR_DEFECTO = ['public/js/', 'public/css/', 'public/mix-manifest.json'];

const salidas = (cfg) => (cfg && cfg.salidasCompilacion) || SALIDAS_POR_DEFECTO;
const esSalida = (cfg, ruta) => salidas(cfg).some((s) => ruta === s || ruta.startsWith(s));
const esFuente = (cfg, ruta) => ES_FUENTE_FRONT.test(ruta) && !esSalida(cfg, ruta);

// Huella del contenido de esas fuentes: si no cambió, lo compilado sigue sirviendo.
function firmaFuentes(cwd, rutas) {
  const hash = crypto.createHash('sha1');
  for (const ruta of [...rutas].sort()) {
    hash.update(ruta);
    try { hash.update(fs.readFileSync(path.join(cwd, ruta))); } catch (e) { hash.update('(sin archivo)'); }
  }
  return hash.digest('hex');
}

// De la salida de webpack o Vite, la parte que sirve para corregir: desde el primer error.
function erroresDeCompilacion(salida, max = 5000) {
  const texto = String(salida).replace(/\u001b\[[0-9;]*m/g, '');
  const i = texto.search(/ERROR in|Module build failed|SyntaxError|error during build/);
  return (i >= 0 ? texto.slice(i, i + max) : texto.slice(-max)).trim();
}

module.exports = {
  ES_FUENTE_FRONT, ES_ESTILO, ERROR_ENTORNO_COMPILAR, SALIDAS_POR_DEFECTO,
  salidas, esSalida, esFuente, firmaFuentes, erroresDeCompilacion,
};
