// Pantalla Configuración: lo que cada persona ajusta desde el panel. Se guarda en .env (general) y en
// config/proyectos.json (por proyecto); los dos archivos son locales y no se suben al repositorio.
const fs = require('fs');
const path = require('path');
const { config, configProyecto, proyectosConfig, leerArchivoProyectos, guardarEnv, guardarProyectos, enArchivo, delSistema, laragonDetectado } = require('./config');
const { ejecutar, ErrorHttp } = require('./util');
const proyectos = require('./proyectos');
const issues = require('./issues');
const claude = require('./claude');
const opencode = require('./opencode');
const { versionesInstaladas, elegirPhp } = require('./php');

// Claves de .env que se editan desde el panel. Las demás (velocidad, modelos por agente...) siguen en .env.
const CLAVES = {
  LARAGON_DIR: 'ruta',
  LARAGON_WWW: 'ruta',
  GITLAB_TOKEN: 'secreto',
  GITLAB_ALIAS: 'texto',
  GITHUB_TOKEN: 'secreto',
  CLAUDE_BIN: 'texto',
  CLAUDE_MODELO: 'texto',
  MOTOR: 'texto',
  OPENCODE_BIN: 'texto',
  OPENCODE_MODELO: 'texto',
  APROBAR_PLAN: 'si_no',
  MAX_TAREAS_PARALELO: 'numero',
  LECCIONES: 'si_no',
  LECCIONES_AUTO: 'si_no',
  FUSION_IA: 'si_no',
  BD_LECTURA: 'si_no',
  AVISOS_WINDOWS: 'si_no',
  FORMATO_COMMIT_ISSUE: 'texto',
  FORMATO_COMMIT_PETICION: 'texto',
};
const DEFECTOS = {
  CLAUDE_BIN: 'claude',
  MOTOR: 'claude',
  OPENCODE_BIN: 'opencode',
  APROBAR_PLAN: 'no',
  MAX_TAREAS_PARALELO: '1',
  LECCIONES: 'si',
  LECCIONES_AUTO: 'si',
  FUSION_IA: 'si',
  BD_LECTURA: 'si',
  AVISOS_WINDOWS: 'si',
  FORMATO_COMMIT_ISSUE: 'Issue | #{numero} | {texto}',
  FORMATO_COMMIT_PETICION: '{tipo} | {texto}',
};

// Tareas a la vez: en total (todos los proyectos) y en un mismo proyecto (cada una en su copia de trabajo).
const MAX_TOTAL = 8;
// proveedor/modelo[#variante], sin caracteres que la consola de Windows interprete (& | < > ^ " espacios).
const MODELO_OPENCODE = /^[\w.:-]+\/[\w.:/@-]+(#[\w.-]+)?$/;
const MAX_POR_PROYECTO = 4;

// Página de GitLab para crear el token, con el nombre y el permiso read_api ya marcados.
const urlToken = (host) => `https://${host}/-/user_settings/personal_access_tokens?name=Panel%20IA&scopes=read_api`;

// Página de GitHub para crear un token fine-grained con el nombre y el permiso de leer issues ya puestos (falta
// elegir el repositorio).
const URL_TOKEN_GITHUB = 'https://github.com/settings/personal-access-tokens/new?name=Panel%20IA&description=Leer%20issues%20desde%20el%20panel%20local&issues=read';

const gitlab = issues.proveedor('gitlab');
const github = issues.proveedor('github');

// Cuántos de tus proyectos tienen el remoto origin en GitHub.
const reposGithub = (lista) => lista.filter((p) => p.remoto && p.remoto.tipo === 'github').length;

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

  // OpenCode solo es obligatorio si algún proyecto (o el panel entero) lo usa como motor.
  const usaOpenCode = config.motor === 'opencode'
    || Object.values(proyectosConfig().proyectos).some((c) => String(c.motor || '').toLowerCase() === 'opencode');
  const vOpenCode = await opencode.version();
  if (usaOpenCode || vOpenCode) {
    agregar('OpenCode', Boolean(vOpenCode), vOpenCode ? `${vOpenCode}${usaOpenCode ? '' : ' (instalado; ningún proyecto lo usa)'}` : `no responde "${config.opencodeBin} --version"`,
      'Instálalo (npm i -g opencode-ai o desde opencode.ai), conecta un proveedor o arranca Ollama, y vuelve a comprobar. Si ya está instalado, pon su ruta en Avanzado → Comando de OpenCode.',
      { texto: 'Cómo instalar OpenCode', url: 'https://opencode.ai/docs/' });
  }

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

  try {
    leerArchivoProyectos();
  } catch (e) {
    agregar('Opciones de los proyectos', false, e.message,
      'Abre config/proyectos.json y corrige el error (falta una coma o una llave). Mientras tanto el panel usa los últimos ajustes que pudo leer y no guarda cambios de Opciones.');
  }

  const conGit = lista.filter((p) => p.git).length;
  const hayWww = fs.existsSync(config.www);
  agregar('Proyectos', hayWww && conGit > 0,
    hayWww ? `${conGit} con git en ${config.www}` : `no existe ${config.www}`,
    'Pon tus proyectos (clonados con git) en la carpeta www de Laragon, o indica otra carpeta en Avanzado → Carpeta de proyectos.');

  // GitLab: el token contra cada servidor que usan tus proyectos.
  if (!config.gitlabToken) {
    if (servidores.length) {
      agregar('GitLab', false, 'falta el token: mientras tanto solo puedes crear peticiones propias',
        'Pulsa "Crear token" en la sección Issues, copia el token y pégalo ahí.');
    }
  } else if (!servidores.length) {
    agregar('GitLab', true, 'token guardado (ningún proyecto tiene un remoto de GitLab)');
  } else {
    const probados = await Promise.all(servidores.slice(0, 5).map(async (s) => [s, await gitlab.probarToken(s.host)]));
    for (const [s, r] of probados) {
      agregar(`GitLab ${s.host}`, r.ok, r.ok ? `conectado como ${r.usuario}` : r.error,
        'Crea un token nuevo (permiso read_api) y pégalo en la sección Issues. Si ese servidor ya no responde y es otro nombre de tu GitLab, usa Avanzado → Alias de GitLab.',
        { texto: `Crear token en ${s.host}`, url: s.url });
    }
  }

  // GitHub: solo si algún proyecto está en GitHub o ya hay un token. Sin token se leen los repositorios públicos.
  const enGithub = reposGithub(lista);
  const origenGithub = github.origenToken();
  if (enGithub && !origenGithub) {
    agregar('GitHub', false, `${enGithub} proyecto(s) en GitHub sin token: solo se leen los issues de repositorios públicos`,
      'Pulsa "Crear token en GitHub" en la sección Issues, elige el repositorio, crea el token y pégalo ahí. Si ya usas GitHub CLI, basta con "gh auth login".',
      { texto: 'Crear token en GitHub', url: URL_TOKEN_GITHUB });
  } else if (origenGithub) {
    const r = await github.probarToken();
    agregar('GitHub', r.ok, r.ok ? `conectado como ${r.usuario}${origenGithub === 'gh' ? ' (con la sesión de GitHub CLI)' : ''}` : r.error,
      'Crea un token nuevo (Issues: solo lectura) y pégalo en la sección Issues.', { texto: 'Crear token en GitHub', url: URL_TOKEN_GITHUB });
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
    github: {
      repos: reposGithub(lista),
      url: URL_TOKEN_GITHUB,
      token: config.githubToken ? { guardado: true, final: config.githubToken.slice(-4) } : { guardado: false },
      gh: github.origenToken() === 'gh', // sin token propio, usa la sesión de GitHub CLI
    },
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
    if (tipo === 'numero') {
      const n = Number(texto || DEFECTOS[clave]);
      if (!Number.isInteger(n) || n < 1 || n > MAX_TOTAL) throw new ErrorHttp(400, `Tareas a la vez debe ser un número del 1 al ${MAX_TOTAL}.`);
      texto = String(n);
      if (!enArchivo(clave) && texto === DEFECTOS[clave]) continue;
    }
    // El .env solo lleva lo que cambiaste: un Sí/No igual al de por defecto no se escribe.
    if (tipo === 'si_no' && !enArchivo(clave) && texto === DEFECTOS[clave]) continue;
    if (tipo === 'ruta' && texto && !fs.existsSync(texto)) throw new ErrorHttp(400, `No existe la carpeta ${texto}.`);
    if (clave === 'OPENCODE_MODELO' && texto && !MODELO_OPENCODE.test(texto)) throw new ErrorHttp(400, 'El modelo de OpenCode va como proveedor/modelo, por ejemplo ollama/qwen3-coder:30b.');
    if (clave === 'MOTOR' && texto && !['claude', 'opencode'].includes(texto.toLowerCase())) throw new ErrorHttp(400, 'El motor debe ser claude u opencode.');
    if (clave === 'MOTOR' && !enArchivo(clave) && (texto || 'claude') === DEFECTOS.MOTOR) continue;
    cambios[clave] = texto;
  }
  // quitarToken: true o 'gitlab' quita el de GitLab; 'github', el de GitHub.
  if (quitarToken === true || quitarToken === 'gitlab') cambios.GITLAB_TOKEN = '';
  if (quitarToken === 'github') cambios.GITHUB_TOKEN = '';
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

// Lo que el panel deduce del proyecto, para sugerirlo en Opciones (nunca se aplica solo).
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
  const usados = new Set([...(cfg.relacionados || []), ...(cfg.editables || []), cfg.api && cfg.api.repo, cfg.api && cfg.api.local].filter(Boolean));
  s.conectados = conectados.filter((c) => !usados.has(c.nombre));
  // La documentación del sistema suele estar en otra carpeta con su nombre (docu-mi-sistema, mi-sistema-docs).
  const base = p.nombre.toLowerCase();
  s.documentacion = todos.map((x) => x.nombre)
    .filter((n) => n !== p.nombre && !usados.has(n) && /doc/i.test(n) && n.toLowerCase().includes(base));
  return s;
}

// Modelos que OpenCode puede usar (incluye los de Ollama). Se pide una vez cada 10 minutos: tarda un par de segundos.
let cacheModelos = { fecha: 0, lista: [] };
async function modelosOpenCode() {
  if (Date.now() - cacheModelos.fecha < 600000) return cacheModelos.lista;
  const { exe, shell } = opencode.resolverBin();
  const r = await ejecutar(exe, ['models'], { timeoutMs: 20000, shell, env: { ...process.env, NO_COLOR: '1' } });
  const lista = r.codigo === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[^\s/]+\/\S+$/.test(l)) : [];
  cacheModelos = { fecha: Date.now(), lista };
  return lista;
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
      motor: cfg.motor || '',
      modelo: cfg.modelo || '',
      copia: Boolean(cfg.copia),
      paralelo: cfg.copia ? Math.min(MAX_POR_PROYECTO, Math.max(1, Number(cfg.paralelo) || 1)) : 1,
      relacionados: Array.isArray(cfg.relacionados) ? cfg.relacionados : [],
      editables: Array.isArray(cfg.editables) ? cfg.editables : [],
      api: cfg.api && cfg.api.repo ? { repo: cfg.api.repo, local: cfg.api.local || '' } : { repo: '', local: '' },
    },
    opciones: {
      proyectos: todos.filter((x) => x.nombre !== nombre).map((x) => x.nombre),
      php: [...new Set(versionesInstaladas().map((v) => v.texto.split('.').slice(0, 2).join('.')))],
      node: nodes,
      motorPanel: config.motor,
      maxParalelo: config.maxParalelo,
      maxPorProyecto: MAX_POR_PROYECTO,
      modelosOpenCode: await modelosOpenCode(),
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
  if (datos.copia !== undefined) {
    if (datos.copia) nuevo.copia = true; else delete nuevo.copia;
  }
  // Varias tareas a la vez: cada una necesita su copia aparte, así que la copia se activa sola. Si el total del
  // panel es menor, se sube: si no, el proyecto nunca llegaría a usarlas.
  let subirTotal = null;
  if (datos.paralelo !== undefined) {
    const n = Number(datos.paralelo || 1);
    if (!Number.isInteger(n) || n < 1 || n > MAX_POR_PROYECTO) throw new ErrorHttp(400, `Tareas a la vez en un proyecto debe ser un número del 1 al ${MAX_POR_PROYECTO}.`);
    if (n > 1) {
      nuevo.copia = true;
      nuevo.paralelo = n;
      if (n > config.maxParalelo) subirTotal = n;
    } else delete nuevo.paralelo;
  }
  if (!nuevo.copia) delete nuevo.paralelo;
  // Motor de los agentes de este proyecto: vacío = el del panel (MOTOR).
  if (datos.motor !== undefined) {
    const m = limpio(datos.motor).toLowerCase();
    if (m && !['claude', 'opencode'].includes(m)) throw new ErrorHttp(400, 'El motor debe ser claude u opencode.');
    if (m) nuevo.motor = m; else delete nuevo.motor;
  }
  if (datos.modelo !== undefined) {
    const m = limpio(datos.modelo);
    if (m && !MODELO_OPENCODE.test(m)) throw new ErrorHttp(400, 'El modelo de OpenCode va como proveedor/modelo, por ejemplo ollama/qwen3-coder:30b.');
    if (m) nuevo.modelo = m; else delete nuevo.modelo;
  }
  // relacionados: los puede leer; editables: los puede editar (sin commits) cuando el pedido lo necesita.
  for (const campo of ['relacionados', 'editables']) {
    if (!Array.isArray(datos[campo])) continue;
    const lista = [...new Set(datos[campo].map(limpio).filter((n) => n && n !== nombre))];
    const faltan = lista.filter((n) => !existentes.has(n));
    if (faltan.length) throw new ErrorHttp(400, `No existen estos proyectos: ${faltan.join(', ')}.`);
    if (lista.length) nuevo[campo] = lista; else delete nuevo[campo];
  }
  // Uno que puede editar ya se puede leer: no se repite en relacionados.
  if (nuevo.editables && nuevo.relacionados) {
    nuevo.relacionados = nuevo.relacionados.filter((n) => !nuevo.editables.includes(n));
    if (!nuevo.relacionados.length) delete nuevo.relacionados;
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
  if (subirTotal) guardarEnv({ MAX_TAREAS_PARALELO: String(subirTotal) });
  return { ...(await leerProyecto(nombre)), totalSubido: subirTotal };
}

module.exports = { leer, guardar, leerProyecto, guardarProyecto };
