// Pantalla Configuración: lo que cada persona ajusta desde el panel. Se guarda en .env (general) y en
// config/proyectos.json (por proyecto); los dos archivos son locales y no se suben al repositorio.
const fs = require('fs');
const path = require('path');
const { config, configProyecto, proyectosConfig, guardarEnv, guardarProyectos, enArchivo, delSistema, laragonDetectado } = require('./config');
const { ejecutar, ErrorHttp } = require('./util');
const proyectos = require('./proyectos');
const gitlab = require('./gitlab');
const claude = require('./claude');
const { versionesInstaladas, elegirPhp } = require('./php');

// Claves de .env que se editan desde el panel. Las demás (velocidad, modelos por agente...) siguen en .env.
const CLAVES = {
  LARAGON_DIR: 'ruta',
  LARAGON_WWW: 'ruta',
  GITLAB_TOKEN: 'secreto',
  GITLAB_ALIAS: 'texto',
  CLAUDE_BIN: 'texto',
  CLAUDE_MODELO: 'texto',
  APROBAR_PLAN: 'si_no',
  BD_LECTURA: 'si_no',
  AVISOS_WINDOWS: 'si_no',
  FORMATO_COMMIT_ISSUE: 'texto',
  FORMATO_COMMIT_PETICION: 'texto',
};
const DEFECTOS = {
  CLAUDE_BIN: 'claude',
  APROBAR_PLAN: 'no',
  BD_LECTURA: 'si',
  AVISOS_WINDOWS: 'si',
  FORMATO_COMMIT_ISSUE: 'Issue | #{numero} | {texto}',
  FORMATO_COMMIT_PETICION: '{tipo} | {texto}',
};

// Página de GitLab para crear el token, con el nombre y el permiso read_api ya marcados.
const urlToken = (host) => `https://${host}/-/user_settings/personal_access_tokens?name=Panel%20IA&scopes=read_api`;

// Servidores de GitLab que usan tus proyectos (salen del remoto origin de cada uno).
function servidoresGitlab(lista) {
  const cuenta = new Map();
  for (const p of lista) {
    if (!p.remoto || p.remoto.tipo !== 'gitlab' || !p.remoto.host) continue;
    // Un nombre viejo con alias cuenta como el GitLab al que apunta.
    const original = p.remoto.host.toLowerCase();
    const host = config.gitlabAlias[original] || original;
    cuenta.set(host, (cuenta.get(host) || 0) + 1);
  }
  return [...cuenta].sort((a, b) => b[1] - a[1]).map(([host, n]) => ({ host, proyectos: n, url: urlToken(host) }));
}

// Qué falta para que el panel funcione, con lo que hay que hacer en cada caso.
async function comprobaciones(lista, servidores) {
  const resultado = [];
  const agregar = (nombre, ok, detalle, ayuda, enlace) => resultado.push({ nombre, ok, detalle, ayuda: ok ? '' : ayuda, enlace: ok ? null : enlace || null });
  agregar('Node del panel', true, process.version);

  const vClaude = await claude.version();
  agregar('Claude Code', Boolean(vClaude), vClaude || `no responde "${config.claudeBin} --version"`,
    'Instálalo (en PowerShell: irm https://claude.ai/install.ps1 | iex), ejecuta "claude" una vez en una terminal para iniciar sesión y vuelve a comprobar. Si ya está instalado, pon su ruta en Avanzado → Comando de Claude Code.',
    { texto: 'Cómo instalar Claude Code', url: 'https://code.claude.com/docs/en/setup' });

  const vGit = await ejecutar('git', ['--version'], { timeoutMs: 10000 });
  agregar('Git', vGit.codigo === 0, vGit.codigo === 0 ? vGit.stdout.trim() : 'no se encontró git',
    'Instala Git for Windows y reinicia el panel.', { texto: 'Descargar Git for Windows', url: 'https://git-scm.com/download/win' });

  const ini = path.join(config.laragon, 'usr', 'laragon.ini');
  const hayLaragon = fs.existsSync(ini);
  agregar('Laragon', hayLaragon, hayLaragon ? config.laragon : `no encontré ${ini}`,
    'Instala Laragon o, si está en otra carpeta, ponla en Avanzado → Carpeta de Laragon.', { texto: 'Descargar Laragon', url: 'https://laragon.org' });

  const php = versionesInstaladas();
  agregar('PHP de Laragon', php.length > 0, php.length ? [...new Set(php.map((v) => v.texto))].join(', ') : `sin versiones en ${config.phpDir}`,
    'Las versiones de PHP de Laragon están en su carpeta bin\\php: revisa la carpeta de Laragon.');

  const conGit = lista.filter((p) => p.git).length;
  const hayWww = fs.existsSync(config.www);
  agregar('Proyectos', hayWww && conGit > 0,
    hayWww ? `${conGit} con git en ${config.www}` : `no existe ${config.www}`,
    'Pon tus proyectos (clonados con git) en la carpeta www de Laragon, o indica otra carpeta en Avanzado → Carpeta de proyectos.');

  // GitLab: el token contra cada servidor que usan tus proyectos.
  if (!config.gitlabToken) {
    agregar('GitLab', false, 'falta el token: mientras tanto solo puedes crear peticiones propias',
      servidores.length ? 'Pulsa "Crear token" en la sección GitLab, copia el token y pégalo ahí.' : 'Ninguno de tus proyectos usa GitLab: puedes dejarlo así y usar peticiones propias.');
  } else if (!servidores.length) {
    agregar('GitLab', true, 'token guardado (ningún proyecto tiene un remoto de GitLab)');
  } else {
    const probados = await Promise.all(servidores.slice(0, 5).map(async (s) => [s, await gitlab.probarToken(s.host)]));
    for (const [s, r] of probados) {
      agregar(`GitLab ${s.host}`, r.ok, r.ok ? `conectado como ${r.usuario}` : r.error,
        'Crea un token nuevo (permiso read_api) y pégalo en la sección GitLab. Si ese servidor ya no responde y es otro nombre de tu GitLab, usa Avanzado → Alias de GitLab.',
        { texto: `Crear token en ${s.host}`, url: s.url });
    }
  }
  return resultado;
}

// Todas las carpetas de la carpeta de proyectos, para elegir cuáles ocultar.
function carpetas(excluir) {
  const ocultas = new Set(excluir.map((n) => n.toLowerCase()));
  let entradas = [];
  try { entradas = fs.readdirSync(config.www, { withFileTypes: true }); } catch { /* sin carpeta */ }
  const lista = entradas
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && path.resolve(config.www, d.name).toLowerCase() !== config.raiz.toLowerCase())
    .map((d) => ({ nombre: d.name, git: fs.existsSync(path.join(config.www, d.name, '.git')), oculta: ocultas.has(d.name.toLowerCase()) }));
  // Las que ocultaste y ya no existen también se muestran, para poder quitarlas.
  for (const n of excluir) if (!lista.some((c) => c.nombre.toLowerCase() === n.toLowerCase())) lista.push({ nombre: n, git: false, oculta: true, falta: true });
  return lista.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { sensitivity: 'base' }));
}

async function leer() {
  const valores = {};
  for (const [clave, tipo] of Object.entries(CLAVES)) valores[clave] = tipo === 'secreto' ? '' : enArchivo(clave);
  const lista = proyectos.listar();
  const servidores = servidoresGitlab(lista);
  const { excluir } = proyectosConfig();
  return {
    valores,
    defectos: { ...DEFECTOS, LARAGON_DIR: laragonDetectado(), LARAGON_WWW: path.join(config.laragon, 'www') },
    // El token nunca vuelve completo a la página.
    token: config.gitlabToken ? { guardado: true, final: config.gitlabToken.slice(-4) } : { guardado: false },
    gitlab: servidores,
    sistema: Object.keys(CLAVES).filter(delSistema),
    carpetas: carpetas(excluir),
    comprobaciones: await comprobaciones(lista, servidores),
  };
}

async function guardar({ valores = {}, quitarToken = false, excluir } = {}) {
  const cambios = {};
  for (const [clave, bruto] of Object.entries(valores)) {
    const tipo = CLAVES[clave];
    if (!tipo) throw new ErrorHttp(400, `${clave} no se cambia desde aquí: edítalo en el archivo .env del panel.`);
    let texto = String(bruto == null ? '' : bruto).trim();
    if (tipo === 'secreto' && !texto) continue; // vacío = se deja el que había
    if (tipo === 'secreto' && /\s/.test(texto)) throw new ErrorHttp(400, 'El token no puede tener espacios.');
    if (tipo === 'si_no') texto = ['si', 'sí', 'true', '1'].includes(texto.toLowerCase()) ? 'si' : 'no';
    // El .env solo lleva lo que cambiaste: un Sí/No igual al de por defecto no se escribe.
    if (tipo === 'si_no' && !enArchivo(clave) && texto === DEFECTOS[clave]) continue;
    if (tipo === 'ruta' && texto && !fs.existsSync(texto)) throw new ErrorHttp(400, `No existe la carpeta ${texto}.`);
    cambios[clave] = texto;
  }
  if (quitarToken) cambios.GITLAB_TOKEN = '';
  if (cambios.FORMATO_COMMIT_ISSUE && !(/\{texto\}/.test(cambios.FORMATO_COMMIT_ISSUE) && /\{numero\}/.test(cambios.FORMATO_COMMIT_ISSUE))) {
    throw new ErrorHttp(400, 'El formato de commit de issues debe incluir {numero} y {texto}.');
  }
  if (cambios.FORMATO_COMMIT_PETICION && !/\{texto\}/.test(cambios.FORMATO_COMMIT_PETICION)) {
    throw new ErrorHttp(400, 'El formato de commit de peticiones debe incluir {texto}.');
  }
  if (Object.keys(cambios).length) guardarEnv(cambios);
  if (Array.isArray(excluir)) {
    const lista = [...new Set(excluir.map((s) => String(s).trim()).filter(Boolean))];
    const actual = proyectosConfig().excluir;
    // Sin cambios no se crea config/proyectos.json.
    if (lista.length !== actual.length || lista.some((n) => !actual.includes(n))) guardarProyectos((d) => { d.excluir = lista; });
  }
  return leer();
}

// ---------- Por proyecto ----------

function buscarProyecto(nombre) {
  const p = proyectos.listar().find((x) => x.nombre === nombre);
  if (!p) throw new ErrorHttp(404, `No existe el proyecto "${nombre}" en ${config.www}.`);
  return p;
}

function versionesNode() {
  const base = path.join(config.laragon, 'bin', 'nodejs');
  try {
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(base, d.name, 'node.exe')))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function leerTexto(ruta) {
  try { return fs.readFileSync(ruta, 'utf8'); } catch { return ''; }
}

// "^5.0.1" -> 5, "~2.1" -> 2, "latest" -> null
const mayor = (version) => {
  const m = String(version || '').match(/(\d+)/);
  return m ? Number(m[1]) : null;
};

// Lo que el panel deduce del proyecto, para sugerirlo en Ajustes (nunca se aplica solo).
async function sugerencias(p, cfg, nodes, todos) {
  const s = {};

  const php = elegirPhp(p.dir, null);
  if (php && php.error) s.php = php.error;
  else if (php) s.php = `PHP ${php.version}${php.restriccion ? `, según composer.json (${php.restriccion})` : ', el activo en Laragon'}`;
  else s.php = 'el PHP activo en Laragon';

  let pkg = {};
  try { pkg = JSON.parse(leerTexto(path.join(p.dir, 'package.json')) || '{}'); } catch { /* package.json inválido */ }
  const scripts = pkg.scripts || {};
  const r = await ejecutar('git', ['ls-files', '--', 'public/js/app.js', 'public/css/app.css', 'public/mix-manifest.json'], { cwd: p.dir, timeoutMs: 15000 });
  const versionados = r.codigo === 0 ? r.stdout.split('\n').map((x) => x.trim()).filter(Boolean) : [];
  const script = ['prod', 'production', 'build'].find((x) => scripts[x]);
  if (versionados.length && script) {
    s.compilar = { valor: `npm run ${script}`, motivo: `el proyecto guarda lo compilado en git (${versionados.find((x) => x.endsWith('.js')) || versionados[0]}), así que hay que compilar y commitearlo` };
  } else if (Object.keys(scripts).length) {
    s.compilarInfo = 'Este proyecto no guarda lo compilado en git: normalmente no hace falta compilar.';
  }

  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const mix = mayor(deps['laravel-mix']);
  const webpack = mayor(deps.webpack);
  if ((mix && mix < 6) || (webpack && webpack < 5)) {
    const herramienta = mix && mix < 6 ? `laravel-mix ${deps['laravel-mix']}` : `webpack ${deps.webpack}`;
    const viejo = nodes.map((n) => ({ n, v: mayor(n.replace(/^node-v/i, '')) })).filter((x) => x.v && x.v < 17).sort((a, b) => b.v - a.v)[0];
    if (viejo) s.node = { valor: viejo.n, motivo: `usa ${herramienta}, que no compila con Node 17 o superior` };
    else s.nodeInfo = `Usa ${herramienta}, que necesita Node 16 o anterior: agrega uno a Laragon (bin\\nodejs).`;
  }

  const phpunit = leerTexto(path.join(p.dir, 'phpunit.xml')) || leerTexto(path.join(p.dir, 'phpunit.xml.dist'));
  if (phpunit && fs.existsSync(path.join(p.dir, 'vendor', 'bin', 'phpunit'))) {
    const enMemoria = /DB_CONNECTION"\s+value="sqlite"/i.test(phpunit) && /DB_DATABASE"\s+value=":memory:"/i.test(phpunit);
    if (enMemoria) s.pruebas = { valor: 'php vendor/bin/phpunit', motivo: 'sus pruebas usan una base de datos en memoria y no tocan la tuya' };
    else s.pruebasInfo = 'Tiene pruebas (phpunit.xml), pero no usan una base en memoria: ponlo solo si apuntan a una base de pruebas.';
  }

  // Otros proyectos de Laragon a los que apunta su .env (por ejemplo API_URL=http://mi-api.test): candidatos a
  // repo relacionado o a API de los PDF.
  const nombres = new Map(todos.map((x) => [x.nombre.toLowerCase(), x.nombre]));
  const conectados = [];
  for (const m of leerTexto(path.join(p.dir, '.env')).matchAll(/^\s*([A-Z0-9_]+)\s*=\s*["']?https?:\/\/([a-z0-9._-]+?)\.test\b/gim)) {
    const nombre = nombres.get(m[2].toLowerCase());
    if (nombre && nombre !== p.nombre && !conectados.some((c) => c.nombre === nombre)) conectados.push({ nombre, variable: m[1] });
  }
  const usados = new Set([...(cfg.relacionados || []), cfg.api && cfg.api.repo, cfg.api && cfg.api.local].filter(Boolean));
  s.conectados = conectados.filter((c) => !usados.has(c.nombre));
  return s;
}

async function leerProyecto(nombre) {
  const p = buscarProyecto(nombre);
  const cfg = configProyecto(nombre);
  const todos = proyectos.listar();
  const nodes = versionesNode();
  return {
    config: {
      php: cfg.php || '',
      node: cfg.node || '',
      compilar: cfg.compilar || '',
      pruebas: cfg.pruebas || '',
      instrucciones: cfg.instrucciones || '',
      relacionados: Array.isArray(cfg.relacionados) ? cfg.relacionados : [],
      api: cfg.api && cfg.api.repo ? { repo: cfg.api.repo, local: cfg.api.local || '' } : { repo: '', local: '' },
    },
    opciones: {
      proyectos: todos.filter((x) => x.nombre !== nombre).map((x) => x.nombre),
      php: [...new Set(versionesInstaladas().map((v) => v.texto.split('.').slice(0, 2).join('.')))],
      node: nodes,
      scripts: Object.keys((() => { try { return JSON.parse(leerTexto(path.join(p.dir, 'package.json')) || '{}').scripts || {}; } catch { return {}; } })()),
    },
    sugerencias: await sugerencias(p, cfg, nodes, todos),
  };
}

async function guardarProyecto(nombre, datos = {}) {
  buscarProyecto(nombre);
  const existentes = new Set(proyectos.listar().map((x) => x.nombre));
  const limpio = (v) => String(v == null ? '' : v).trim();
  // Se conservan las claves que no se editan aquí (por ejemplo salidasCompilacion).
  const nuevo = { ...configProyecto(nombre) };
  for (const campo of ['php', 'node', 'compilar', 'pruebas', 'instrucciones']) {
    if (datos[campo] === undefined) continue;
    const v = campo === 'instrucciones' ? String(datos[campo] || '').trim() : limpio(datos[campo]);
    if (/[\r\n]/.test(v) && campo !== 'instrucciones') throw new ErrorHttp(400, `${campo} no puede tener saltos de línea.`);
    if (v) nuevo[campo] = v; else delete nuevo[campo];
  }
  if (Array.isArray(datos.relacionados)) {
    const lista = [...new Set(datos.relacionados.map(limpio).filter((n) => n && n !== nombre))];
    const faltan = lista.filter((n) => !existentes.has(n));
    if (faltan.length) throw new ErrorHttp(400, `No existen estos proyectos: ${faltan.join(', ')}.`);
    if (lista.length) nuevo.relacionados = lista; else delete nuevo.relacionados;
  }
  if (datos.api !== undefined) {
    const repo = limpio(datos.api && datos.api.repo);
    const local = limpio(datos.api && datos.api.local);
    for (const n of [repo, local].filter(Boolean)) if (!existentes.has(n)) throw new ErrorHttp(400, `No existe el proyecto ${n}.`);
    if (repo && repo === nombre) throw new ErrorHttp(400, 'El API no puede ser el mismo proyecto.');
    if (repo) nuevo.api = local && local !== repo ? { repo, local } : { repo }; else delete nuevo.api;
  }
  guardarProyectos((d) => {
    if (Object.keys(nuevo).length) d.proyectos[nombre] = nuevo;
    else delete d.proyectos[nombre];
  });
  return leerProyecto(nombre);
}

module.exports = { leer, guardar, leerProyecto, guardarProyecto };
