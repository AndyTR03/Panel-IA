#!/usr/bin/env node
// Revisa que el equipo tenga todo lo que necesita el Panel IA y dice qué falta y cómo arreglarlo.
// Uso: npm run doctor        (o node herramientas/doctor.js)
//      npm run doctor -- --ci   en integración continua: no exige Claude Code, GitLab, Laragon ni MySQL.
// No cambia nada: solo mira. ✔ bien · ✖ falta (hay que arreglarlo) · • opcional o informativo.
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawnSync } = require('child_process');

const RAIZ = path.resolve(__dirname, '..');
const { leerEnv } = require(path.join(RAIZ, 'lib', 'env'));
const CI = process.argv.includes('--ci');
const { config } = require(path.join(RAIZ, 'lib', 'config'));

const filas = [];
let problemas = 0;
const bien = (que, detalle = '') => filas.push(`✔ ${que}${detalle ? ` · ${detalle}` : ''}`);
const mal = (que, arreglo) => { problemas++; filas.push(`✖ ${que}${arreglo ? `\n    → ${arreglo}` : ''}`); };
const info = (que, detalle = '') => filas.push(`• ${que}${detalle ? ` · ${detalle}` : ''}`);
// En CI lo que depende del equipo de quien lo usa solo se informa.
const exigir = (que, arreglo) => (CI ? info(que, `(no se exige en CI) ${arreglo || ''}`.trim()) : mal(que, arreglo));

// Ejecuta un programa y devuelve la primera línea de su salida, o null si no está.
function version(comando) {
  const r = spawnSync(comando, { shell: true, encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  return `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
}

function puertoLibre(puerto) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(puerto, '127.0.0.1');
  });
}

function obtener(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 3000 }, (res) => {
      let cuerpo = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (cuerpo.length < 200000) cuerpo += c; });
      res.on('end', () => resolve({ estado: res.statusCode, cuerpo }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

function conecta(host, puerto) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: puerto, timeout: 2000 });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(false));
  });
}

const subcarpetas = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
};

async function main() {
  const env = { ...leerEnv(path.join(RAIZ, '.env')), ...process.env };
  const motor = String(config.motor || env.MOTOR || 'claude').toLowerCase();

  // Node
  const mayor = Number(process.versions.node.split('.')[0]);
  if (mayor >= 18) bien(`Node ${process.versions.node}`, process.execPath);
  else mal(`Node ${process.versions.node} (hace falta 18 o superior)`, 'Instala Node LTS desde https://nodejs.org o agrégalo en Laragon (Menú > Node.js).');

  // Git
  const git = version('git --version');
  if (git) bien(git);
  else mal('Git no está instalado o no está en el PATH', 'Instala Git for Windows: https://git-scm.com');
  if (git) {
    const nombre = version('git config --global user.name');
    const correo = version('git config --global user.email');
    if (nombre && correo) bien('Git sabe quién eres', 'user.name y user.email configurados');
    else exigir('Git no tiene tu nombre o tu correo (los commits de las ramas ia/ los necesitan)',
      'git config --global user.name "Tu Nombre"  y  git config --global user.email "tu-correo@ejemplo.com"');
  }

  // Dependencias del panel
  try {
    const pw = require(path.join(path.dirname(require.resolve('playwright-core', { paths: [RAIZ] })), 'package.json'));
    bien(`playwright-core ${pw.version}`, 'prueba en el navegador');
  } catch {
    mal('Faltan las dependencias del panel (playwright-core)', 'En la carpeta del panel: npm install   (iniciar.bat lo hace solo)');
  }

  // Edge o Chrome (playwright-core usa el que ya está instalado: no descarga navegadores)
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const navegadores = [
    ...pf.map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...pf.map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ];
  const nav = navegadores.find((f) => fs.existsSync(f));
  if (nav) bien(`Navegador para las pruebas: ${/msedge/i.test(nav) ? 'Edge' : 'Chrome'}`, nav);
  else exigir('No encontré Edge ni Chrome', 'Instala Microsoft Edge o Google Chrome; sin uno no hay prueba en el navegador.');

  // Motor de los agentes
  const claude = (version(`"${config.claudeBin}" --version`) || '').replace(/\s*\(Claude Code\)\s*$/i, '') || null;
  if (claude) bien(`Claude Code ${claude}`, config.claudeBin);
  else if (motor === 'claude') exigir(`Claude Code no responde (${config.claudeBin})`, 'Instálalo (https://code.claude.com/docs/en/setup) y abre "claude" una vez para iniciar sesión.');
  else info('Claude Code no está instalado', `usas MOTOR=${motor}`);
  const opencodeBin = config.opencodeBin || env.OPENCODE_BIN || 'opencode';
  const opencode = (version(`"${opencodeBin}" --version`) || '').replace(/^opencode\s+/i, '') || null;
  if (motor === 'opencode') {
    if (opencode) bien(`OpenCode ${opencode}`, `modelo: ${config.opencodeModelo || env.OPENCODE_MODELO || '(el de tu OpenCode)'}`);
    else exigir(`MOTOR=opencode pero OpenCode no responde (${opencodeBin})`, 'Instálalo: npm install -g opencode-ai  (o https://opencode.ai)');
  } else {
    info(opencode ? `OpenCode ${opencode} (opcional)` : 'OpenCode no instalado (opcional)', 'motor alternativo: MOTOR=opencode');
  }
  const ollama = await obtener('http://127.0.0.1:11434/api/tags');
  if (ollama && ollama.estado === 200) {
    let modelos = [];
    try { modelos = (JSON.parse(ollama.cuerpo).models || []).map((m) => m.name); } catch { /* respuesta rara */ }
    info('Ollama en marcha (opcional)', modelos.length ? `modelos: ${modelos.join(', ')}` : 'sin modelos descargados');
  } else {
    info('Ollama no está en marcha (opcional)', 'solo hace falta para modelos locales con OpenCode');
  }

  // Laragon, proyectos y PHP
  if (fs.existsSync(config.www)) {
    const proyectos = subcarpetas(config.www).filter((n) => fs.existsSync(path.join(config.www, n, '.git')));
    if (proyectos.length) bien(`Proyectos con git en ${config.www}`, `${proyectos.length}`);
    else exigir(`No hay proyectos con git en ${config.www}`, 'Clona tus proyectos dentro de esa carpeta (o ajusta LARAGON_WWW en .env).');
  } else {
    exigir(`No existe la carpeta de proyectos ${config.www}`, 'Instala Laragon (https://laragon.org) o indica LARAGON_DIR / LARAGON_WWW en .env.');
  }
  const phps = subcarpetas(config.phpDir).filter((n) => fs.existsSync(path.join(config.phpDir, n, 'php.exe')));
  if (phps.length) bien(`PHP de Laragon: ${phps.length} versión(es)`, `la más nueva: ${phps.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop()}`);
  else {
    const php = version('php -v');
    if (php) bien(php, 'PHP del PATH');
    else exigir('No encontré PHP', `Instálalo con Laragon o indica LARAGON_PHP_DIR en .env (buscado en ${config.phpDir}).`);
  }

  // PHPStan (revisión de errores en el PHP que cambia la IA): opcional, se instala aparte con composer.
  const { PHPSTAN } = require(path.join(RAIZ, 'lib', 'herramientas'));
  if (fs.existsSync(PHPSTAN)) bien('PHPStan', 'revisa el PHP que cambia la IA');
  else info('PHPStan no está instalado (opcional)', 'en la carpeta herramientas/php/phpstan ejecuta una vez: composer install');

  // Puerto del panel
  if (await puertoLibre(config.puerto)) bien(`Puerto ${config.puerto} libre`, 'el panel puede arrancar');
  else {
    const r = await obtener(`http://127.0.0.1:${config.puerto}/`);
    if (r && /<title>Panel IA<\/title>/i.test(r.cuerpo)) bien(`El panel ya está corriendo en http://localhost:${config.puerto}`);
    else mal(`El puerto ${config.puerto} lo usa otro programa`, 'Ciérralo o cambia PUERTO en .env.');
  }

  // Configuración local
  if (fs.existsSync(path.join(RAIZ, '.env'))) bien('.env', 'configuración guardada');
  else info('.env todavía no existe', 'se crea al guardar la pantalla Configuración (ejemplo: .env.example)');
  if (fs.existsSync(path.join(RAIZ, 'config', 'proyectos.json'))) {
    try {
      const n = Object.keys(JSON.parse(fs.readFileSync(path.join(RAIZ, 'config', 'proyectos.json'), 'utf8')).proyectos || {}).length;
      bien('config/proyectos.json', `${n} proyecto(s) con ajustes`);
    } catch (e) {
      mal('config/proyectos.json no es un JSON válido', e.message);
    }
  } else info('config/proyectos.json todavía no existe', 'se crea al guardar la pestaña Opciones de un proyecto (ejemplo: config/proyectos.example.json)');
  if (!CI) {
    if (config.gitlabToken) bien('Token de GitLab', `termina en …${config.gitlabToken.slice(-4)}`);
    else info('Sin token de GitLab', 'solo hace falta si tus issues están en GitLab: pégalo en Configuración (permiso read_api)');
    if (config.githubToken) bien('Token de GitHub', `termina en …${config.githubToken.slice(-4)}`);
    else info('Sin token de GitHub', 'solo hace falta si tus issues están en repos privados de GitHub: pégalo en Configuración o usa "gh auth login"');
  }

  // MySQL (para consultas de solo lectura y la empresa de prueba)
  if (!CI) {
    if (await conecta('127.0.0.1', 3306)) bien('MySQL responde en 127.0.0.1:3306');
    else info('MySQL no responde en 127.0.0.1:3306', 'inicia Laragon si quieres consultas a la base o la empresa de prueba');
  }

  console.log(`Panel IA · revisión del equipo${CI ? ' (modo CI)' : ''}\n`);
  console.log(filas.join('\n'));
  console.log(`\n${problemas ? `✖ ${problemas} cosa(s) por arreglar.` : '✔ Todo listo.'}`);
  process.exit(problemas ? 1 : 0);
}

main().catch((e) => {
  console.error(`No se pudo terminar la revisión: ${e.message}`);
  process.exit(2);
});
