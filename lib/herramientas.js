// Dónde están las herramientas del panel y cómo se escriben los comandos que usan los agentes.
//   herramientas/agentes/  comandos que la IA ejecuta (navegar, consultar la base, probar cálculos de Vue)
//   herramientas/php/      ayudantes PHP que corre el panel (servidor y sonda de Laravel, rutas, Blade, PHPStan)
//   herramientas/          comandos para quien instala o publica el panel (doctor, revisar-publicacion)
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');
const AGENTES = path.join(RAIZ, 'herramientas', 'agentes');
const PHP = path.join(RAIZ, 'herramientas', 'php');

// "node <ruta>" con barras normales y, si la ruta tiene espacios, entre comillas. Se usa igual en el texto que
// lee el agente y en su regla de permiso: si no coinciden letra por letra, el comando se rechaza.
function comandoNode(archivo) {
  const ruta = archivo.replace(/\\/g, '/');
  return `node ${/\s/.test(ruta) ? `"${ruta}"` : ruta}`;
}

const SCRIPT_PROBAR_VUE = path.join(AGENTES, 'probar-vue.js');

module.exports = {
  AGENTES,
  PHP,
  comandoNode,
  // Comandos para los agentes.
  NAVEGAR: comandoNode(path.join(AGENTES, 'navegar.js')),
  CONSULTAR_BD: comandoNode(path.join(AGENTES, 'consultar-bd.js')),
  PROBAR_VUE: comandoNode(SCRIPT_PROBAR_VUE),
  SCRIPT_PROBAR_VUE,
  // Ayudantes PHP.
  SERVIDOR_LARAVEL: path.join(PHP, 'servidor-laravel.php'),
  CONFIG_LARAVEL: path.join(PHP, 'config-laravel.php'),
  RUTAS_LARAVEL: path.join(PHP, 'rutas-laravel.php'),
  COMPILAR_BLADE: path.join(PHP, 'compilar-blade.php'),
  PHPSTAN: path.join(PHP, 'phpstan', 'vendor', 'phpstan', 'phpstan', 'phpstan.phar'),
  PHPSTAN_CONFIG: path.join(PHP, 'phpstan', 'panel.neon'),
};
