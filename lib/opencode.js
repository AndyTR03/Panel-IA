// Ejecuta un agente con OpenCode (opencode run) en vez de Claude Code, con el mismo contrato que lib/claude.js:
// recibe lo mismo y devuelve { ok, error, texto, estructurado, costo, uso, contexto, turnos, denegaciones, limiteUso,
// cancelado }. OpenCode sirve para cualquier proveedor que soporte (Ollama, LM Studio, vLLM, OpenAI, OpenRouter…).
//
// Cada ejecución arranca un servidor privado (--standalone) con una configuración propia en datos/opencode/<id>
// (XDG_CONFIG_HOME): no lee ni toca ~/.config/opencode del usuario ni escribe nada en la carpeta del proyecto.
// Ahí va un agente "panel" con una lista blanca cerrada: todo denegado salvo lo que el panel permite, igual que
// con Claude. Nada pregunta: lo no permitido se niega y el agente sigue por otro camino.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { config } = require('./config');
const { matarArbol, recortar, leerJson, escribirJson } = require('./util');
const claude = require('./claude');
const herramientas = require('./herramientas');

const DIR = () => path.join(config.datos, 'opencode');
const ARCHIVO_SESIONES = () => path.join(DIR(), 'sesiones.json');
const barras = (p) => path.resolve(p).replace(/\\/g, '/');

// ---------- Ejecutable y shell ----------

// opencode.cmd (instalación de Windows) es un envoltorio de opencode-cli.exe: se lanza el .exe directo, porque Node no
// arranca un .cmd sin shell y con shell habría que escapar cada argumento.
function resolverBin() {
  const bin = config.opencodeBin || 'opencode';
  const candidatos = [];
  if (/[\\/]/.test(bin)) candidatos.push(bin);
  else {
    const ext = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const dir of String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean)) {
      for (const e of ext) candidatos.push(path.join(dir, bin + e));
    }
  }
  for (const c of candidatos) {
    if (!fs.existsSync(c) || fs.statSync(c).isDirectory()) continue;
    if (/\.(cmd|bat)$/i.test(c)) {
      const exe = (fs.readFileSync(c, 'utf8').match(/"([^"]+\.exe)"/i) || [])[1];
      if (exe && fs.existsSync(exe)) return { exe, shell: false };
      return { exe: c, shell: true };
    }
    return { exe: c, shell: false };
  }
  return { exe: bin, shell: process.platform === 'win32' };
}

// Los agentes usan comandos de bash (grep, head, git…), como con Claude Code en Windows: se usa el bash de Git.
function bashDeGit() {
  if (process.platform !== 'win32') return null;
  const candidatos = [
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    path.join(config.laragon || 'C:\\laragon', 'bin', 'git', 'bin', 'bash.exe'),
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ].filter(Boolean);
  return candidatos.find((c) => fs.existsSync(c)) || null;
}

// ---------- Permisos ----------

// "Bash(git status:*)" de Claude Code → "git status *" de OpenCode (también coincide sin argumentos).
function reglaShell(regla) {
  const m = String(regla).match(/^Bash\((.*)\)$/);
  if (!m) return null;
  return m[1].endsWith(':*') ? `${m[1].slice(0, -2)} *` : m[1];
}

function reglas({ modo, permitidasExtra, carpetasLectura, carpetasEscritura, skills }) {
  const r = [{ action: '*', resource: '*', effect: 'deny' }];
  if (modo === 'ninguna') return r;
  const permitir = (action, resource) => r.push({ action, resource, effect: 'allow' });
  const negar = (action, resource) => r.push({ action, resource, effect: 'deny' });
  // Lectura dentro del proyecto. Lo de fuera pasa además por external_directory, que solo abre las carpetas dadas.
  permitir('read', '*');
  permitir('glob', '*');
  permitir('grep', '*');
  const externas = modo === 'escritura' ? carpetasEscritura : carpetasLectura;
  for (const dir of externas) {
    permitir('external_directory', `${barras(dir)}/*`);
    permitir('read', `${barras(dir)}/*`);
  }
  // Las herramientas del panel para los agentes (consultar-bd, probar-vue, navegar) se ejecutan desde su carpeta.
  permitir('external_directory', `${barras(herramientas.AGENTES)}/*`);
  if (modo === 'escritura') {
    permitir('edit', '*');
    // Una ruta relativa que sube de la carpeta de la tarea saldría de ella aunque siga en el mismo repositorio.
    negar('edit', '../*');
    for (const dir of carpetasEscritura) permitir('edit', `${barras(dir)}/*`);
  }
  for (const s of skills) permitir('skill', s);
  const base = [...claude.PERMITIDAS_BASE, ...(config.permitirCodigo ? claude.PERMITIDAS_CODIGO : []),
    ...(config.bdLectura ? claude.PERMITIDAS_BD : []), ...(config.probarCalculos ? claude.PERMITIDAS_PROBAR : []), ...permitidasExtra];
  for (const regla of base) {
    const cmd = reglaShell(regla);
    if (cmd) permitir('shell', cmd);
  }
  // Lo prohibido va al final: gana aunque una regla anterior lo abriera.
  for (const regla of claude.PROHIBIDAS) {
    const cmd = reglaShell(regla);
    if (cmd) negar('shell', cmd);
  }
  return r;
}

// ---------- Sesiones ----------

// El id de la conversación del panel (UUID) se traduce a uno de OpenCode; se anota cuál motor la creó para no
// "continuar" con OpenCode una conversación de Claude (o al revés), que empezaría vacía sin avisar.
const idOpenCode = (id) => `ses_panel${String(id).replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`;
function anotarSesion(id) {
  const datos = leerJson(ARCHIVO_SESIONES(), {});
  datos[id] = { motor: 'opencode', fecha: Date.now() };
  // Se guardan las de los últimos 30 días.
  for (const [k, v] of Object.entries(datos)) if (Date.now() - (v.fecha || 0) > 30 * 86400000) delete datos[k];
  escribirJson(ARCHIVO_SESIONES(), datos);
}
const sesionDeOpenCode = (id) => Boolean(leerJson(ARCHIVO_SESIONES(), {})[id]);
function olvidarSesion(id) {
  const datos = leerJson(ARCHIVO_SESIONES(), {});
  if (!datos[id]) return;
  delete datos[id];
  escribirJson(ARCHIVO_SESIONES(), datos);
}

// ---------- Salida estructurada ----------

function instruccionEsquema(esquema) {
  return '\n\n---\nFORMATO DE LA RESPUESTA FINAL (obligatorio): cuando termines el trabajo, tu último mensaje debe ser '
    + 'ÚNICAMENTE un bloque ```json con un objeto que cumpla este JSON Schema, sin texto antes ni después:\n'
    + `\`\`\`json\n${JSON.stringify(esquema)}\n\`\`\``;
}

// El último objeto JSON del texto: primero un bloque ```json, si no el último {…} balanceado.
function extraerJson(texto) {
  const s = String(texto || '');
  const bloques = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const b of bloques.reverse()) {
    try { return { valor: JSON.parse(b) }; } catch { /* sigue */ }
  }
  for (let fin = s.lastIndexOf('}'); fin >= 0; fin = s.lastIndexOf('}', fin - 1)) {
    let nivel = 0;
    let enTexto = false;
    for (let i = fin; i >= 0; i--) {
      const c = s[i];
      if (c === '"' && s[i - 1] !== '\\') enTexto = !enTexto;
      if (enTexto) continue;
      if (c === '}') nivel++;
      else if (c === '{' && --nivel === 0) {
        try { return { valor: JSON.parse(s.slice(i, fin + 1)) }; } catch { break; }
      }
    }
  }
  return null;
}

// Validador mínimo: type, properties, required, items, enum, minItems y maxItems (lo que usan los esquemas del panel).
function validar(valor, esquema, ruta = '$') {
  if (!esquema || typeof esquema !== 'object') return [];
  const errores = [];
  const tipos = Array.isArray(esquema.type) ? esquema.type : (esquema.type ? [esquema.type] : []);
  const tipoDe = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
  if (tipos.length) {
    const t = tipoDe(valor);
    const vale = tipos.some((x) => x === t || (x === 'integer' && Number.isInteger(valor)) || (x === 'number' && t === 'number'));
    if (!vale) return [`${ruta} debe ser ${tipos.join(' o ')} (es ${t})`];
  }
  if (esquema.enum && !esquema.enum.includes(valor)) errores.push(`${ruta} debe ser uno de ${JSON.stringify(esquema.enum)}`);
  if (Array.isArray(valor)) {
    if (esquema.minItems != null && valor.length < esquema.minItems) errores.push(`${ruta} necesita al menos ${esquema.minItems} elementos`);
    if (esquema.maxItems != null && valor.length > esquema.maxItems) errores.push(`${ruta} admite como máximo ${esquema.maxItems} elementos`);
    if (esquema.items) valor.forEach((v, i) => errores.push(...validar(v, esquema.items, `${ruta}[${i}]`)));
  } else if (valor && typeof valor === 'object') {
    for (const req of esquema.required || []) if (!(req in valor)) errores.push(`falta ${ruta}.${req}`);
    for (const [k, sub] of Object.entries(esquema.properties || {})) {
      if (k in valor) errores.push(...validar(valor[k], sub, `${ruta}.${k}`));
    }
  }
  return errores;
}

// Si quedó largo de más (maxItems), se recorta en vez de pedir otra vuelta: es lo que haría el usuario.
function recortarListas(valor, esquema) {
  if (!esquema || valor == null) return valor;
  if (Array.isArray(valor)) {
    const v = esquema.maxItems != null ? valor.slice(0, esquema.maxItems) : valor;
    return esquema.items ? v.map((x) => recortarListas(x, esquema.items)) : v;
  }
  if (typeof valor === 'object') {
    for (const [k, sub] of Object.entries(esquema.properties || {})) if (k in valor) valor[k] = recortarListas(valor[k], sub);
  }
  return valor;
}

// ---------- Eventos ----------

function resumirHerramienta(nombre, entrada, cwd) {
  const e = entrada || {};
  const rel = (ruta) => {
    if (!ruta) return '';
    const relativa = path.relative(cwd, path.resolve(cwd, ruta));
    return relativa && !relativa.startsWith('..') && !path.isAbsolute(relativa) ? relativa.replace(/\\/g, '/') : ruta;
  };
  const ruta = e.path || e.filePath || e.file_path;
  switch (String(nombre).toLowerCase()) {
    case 'read': return `Lee ${rel(ruta)}`;
    case 'edit': case 'patch': return `Edita ${rel(ruta) || 'archivos'}`;
    case 'write': return `Escribe ${rel(ruta)}`;
    case 'grep': return `Busca "${e.pattern}"${e.path ? ` en ${rel(e.path)}` : ''}`;
    case 'glob': return `Lista ${e.pattern}`;
    case 'shell': case 'bash': return `$ ${e.command}`;
    case 'skill': return `Skill ${e.name || e.id || ''}`.trim();
    default: return nombre;
  }
}

const DENEGADO = /denied|permission|not allowed|rejected|no permitido|forbidden|blocked/i;

// Una ejecución de "opencode run". Resuelve siempre con lo que pasó.
function correr({ cwd, prompt, modo, modelo, sesionOc, fork, imagenes, senal, alEvento, entornoBase }) {
  return new Promise((resolve) => {
    const { exe, shell } = resolverBin();
    const args = ['run', '--standalone', '--format', 'json', '--agent', 'panel', '--session', sesionOc];
    if (fork) args.push('--fork');
    if (modelo) args.push('--model', modelo);
    for (const img of imagenes) args.push('--file', img.ruta);
    // Con título fijo OpenCode no gasta otra llamada al modelo para ponerle nombre a la conversación.
    args.push('--title', 'Panel IA');
    let hijo;
    try {
      hijo = spawn(exe, args, { cwd, env: entornoBase, windowsHide: true, shell });
    } catch (e) {
      return resolve({ errorProceso: `No se pudo iniciar OpenCode (${exe}): ${e.message}` });
    }
    const salida = {
      textos: [], ultimoPaso: [], pasos: 0, costo: 0, uso: { entrada: 0, cacheEscritura: 0, cacheLectura: 0, salida: 0 },
      contexto: 0, denegaciones: [], error: null, limite: null, motivoCorte: null, sesion: null,
    };
    let pendiente = '';
    let stderr = '';
    let terminado = false;
    const usos = new Map();
    const cortar = (motivo) => {
      if (salida.motivoCorte) return;
      salida.motivoCorte = motivo;
      matarArbol(hijo.pid);
    };
    const reloj = setTimeout(() => cortar(`Tiempo agotado (${config.minutosPorAgente} min)`), config.minutosPorAgente * 60000);
    const alAbortar = () => cortar('Cancelado');
    if (senal) {
      if (senal.aborted) alAbortar();
      else senal.addEventListener('abort', alAbortar, { once: true });
    }
    const procesar = (linea) => {
      let e;
      try { e = JSON.parse(linea); } catch { return; }
      const p = e.part || {};
      if (e.sessionID) salida.sesion = e.sessionID;
      if (e.type === 'step_start') {
        salida.pasos++;
        salida.ultimoPaso = [];
      } else if (e.type === 'text' && p.text && p.text.trim()) {
        salida.textos.push(p.text);
        salida.ultimoPaso.push(p.text);
        alEvento({ tipo: 'texto', texto: p.text.trim() });
      } else if (e.type === 'tool_use') {
        const estado = p.state || {};
        const nombre = p.tool || p.name || estado.tool || 'herramienta';
        let entrada = estado.input;
        if (!entrada && estado.rawInput) { try { entrada = JSON.parse(estado.rawInput); } catch { entrada = {}; } }
        const resumen = resumirHerramienta(nombre, entrada, cwd);
        const id = p.callID || p.id;
        if (!usos.has(id)) {
          usos.set(id, resumen);
          alEvento({ tipo: 'herramienta', texto: resumen });
        }
        const err = estado.status === 'error' ? String(estado.error || estado.output || '') : '';
        if (err) {
          if (DENEGADO.test(err)) {
            salida.denegaciones.push({ tool_name: nombre, tool_input: entrada || {} });
            alEvento({ tipo: 'info', texto: `No permitido (lo maneja el panel; el agente sigue por otro camino): ${resumen}` });
          } else {
            alEvento({ tipo: 'aviso', texto: `Falló ${resumen}: ${recortar(err, 600)}` });
          }
        }
      } else if (e.type === 'step_finish') {
        const t = p.tokens || {};
        const c = t.cache || {};
        salida.costo += Number(p.cost) || 0;
        salida.uso.entrada += t.input || 0;
        salida.uso.salida += (t.output || 0) + (t.reasoning || 0);
        salida.uso.cacheLectura += c.read || 0;
        salida.uso.cacheEscritura += c.write || 0;
        const leidos = (t.input || 0) + (c.read || 0) + (c.write || 0);
        if (leidos) salida.contexto = leidos + (t.output || 0);
      } else if (e.type === 'error') {
        const err = e.error || {};
        salida.error = String(err.message || err.type || 'Error de OpenCode');
        if (err.status === 429 || /limit|rate/i.test(`${err.type} ${err.message}`)) {
          salida.limite = { hasta: err.retryAfterMs ? Date.now() + Number(err.retryAfterMs) : null, tipo: err.type || null };
        }
      }
    };
    hijo.stdout.setEncoding('utf8');
    hijo.stdout.on('data', (trozo) => {
      pendiente += trozo;
      let i;
      while ((i = pendiente.indexOf('\n')) >= 0) {
        const linea = pendiente.slice(0, i).trim();
        pendiente = pendiente.slice(i + 1);
        if (linea) procesar(linea);
      }
    });
    hijo.stderr.setEncoding('utf8');
    hijo.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    const fin = (codigo, errorProceso) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(reloj);
      if (senal) senal.removeEventListener('abort', alAbortar);
      if (pendiente.trim()) procesar(pendiente.trim());
      resolve({ ...salida, codigo, stderr: stderr.replace(/\u001b\[[0-9;]*m/g, '').trim(), errorProceso: errorProceso && errorProceso.message });
    };
    hijo.on('error', (e) => fin(-1, e));
    hijo.on('close', (codigo) => fin(codigo));
    hijo.stdin.on('error', () => {});
    hijo.stdin.end(prompt, 'utf8');
  });
}

// Ollama atiende con el contexto que tenga configurado (4096 tokens por defecto) y si el pedido no cabe recorta el
// principio sin avisar: el agente perdería las instrucciones. Se compara con el contexto del modelo cargado.
async function avisarContextoOllama(modelo, caracteres, alEvento) {
  if (!/^ollama\//.test(modelo)) return;
  const nombre = modelo.slice('ollama/'.length).split('#')[0];
  const host = String(process.env.OLLAMA_HOST || '127.0.0.1:11434').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  try {
    const r = await fetch(`http://${host}/api/ps`, { signal: AbortSignal.timeout(2000) });
    const cargado = ((await r.json()).models || []).find((m) => m.name === nombre || m.model === nombre);
    const contexto = cargado && cargado.context_length;
    // ~3,5 caracteres por token, más lo que el agente lee y responde.
    const necesita = Math.round(caracteres / 3.5) + 3000;
    if (contexto && contexto < necesita) {
      alEvento({ tipo: 'aviso', texto: `Ollama atiende ${nombre} con ${contexto} tokens de contexto y este pedido necesita unos ${necesita}: recortará el principio. Sube OLLAMA_CONTEXT_LENGTH (32768 o más) y reinicia Ollama.` });
    }
  } catch { /* Ollama en otra dirección o sin el modelo cargado: no se puede saber */ }
}

/**
 * Mismo contrato que claude.ejecutarAgente. modelo: "proveedor/modelo" o "proveedor/modelo#variante".
 */
async function ejecutarAgente({ cwd, prompt, modo = 'lectura', esquema, modelo, permitidasExtra = [], carpetasLectura = [], carpetasEscritura = [], imagenes = [], sesion, env, senal, alEvento = () => {} }) {
  const modeloFinal = modelo || config.opencodeModelo || '';
  if (!modeloFinal) {
    return { ok: false, error: 'Falta el modelo de OpenCode: ponlo en las Opciones del proyecto (Modelo, como "ollama/qwen3-coder:30b") o en OPENCODE_MODELO.', costo: 0 };
  }
  // Configuración solo de esta ejecución.
  const idEjecucion = crypto.randomUUID();
  const dirConfig = path.join(DIR(), 'ejecuciones', idEjecucion);
  const skills = modo === 'ninguna' ? [] : claude.skillsDelProyecto(cwd);
  const configOc = {
    $schema: 'https://opencode.ai/config.json',
    update: 'disable',
    snapshots: false,
    default_agent: 'panel',
    agents: {
      panel: {
        description: 'Agente del Panel IA',
        mode: 'primary',
        permissions: reglas({ modo, permitidasExtra, carpetasLectura, carpetasEscritura, skills }),
      },
    },
  };
  const bash = bashDeGit();
  if (bash) configOc.shell = bash;
  fs.mkdirSync(path.join(dirConfig, 'opencode'), { recursive: true });
  fs.writeFileSync(path.join(dirConfig, 'opencode', 'opencode.json'), JSON.stringify(configOc, null, 2));

  // OpenCode toma la carpeta de trabajo de PWD (no del cwd del proceso): sin esto leería y editaría en la carpeta desde
  // la que se arrancó el panel.
  const entornoBase = { ...(env || process.env), PWD: path.resolve(cwd), XDG_CONFIG_HOME: dirConfig, NO_COLOR: '1' };
  for (const clave of Object.keys(entornoBase)) if (claude.VARIABLES_DE_SESION.test(clave)) delete entornoBase[clave];

  // Sesión: la del panel si la hay; si no, una propia de esta ejecución (sirve para pedir el JSON corregido).
  let idPanel = sesion ? sesion.id : idEjecucion;
  let fork = false;
  if (sesion && sesion.reanudar) {
    if (sesionDeOpenCode(sesion.id)) {
      // Sin "seguir", lo nuevo no se agrega a la conversación guardada: se trabaja sobre una copia.
      fork = !sesion.seguir;
    } else {
      alEvento({ tipo: 'aviso', texto: 'La conversación anterior se hizo con otro motor (Claude): OpenCode empieza una nueva y vuelve a leer lo que necesite.' });
      idPanel = sesion.id;
    }
  }
  if (sesion) anotarSesion(idPanel);
  const sesionOc = idOpenCode(idPanel);

  const etiquetas = imagenes.length
    ? `\n\nImágenes adjuntas, en este orden:\n${imagenes.map((img, i) => `- Imagen ${i + 1}: ${img.etiqueta} (${path.basename(img.ruta)})`).join('\n')}`
    : '';
  const total = { costo: 0, uso: { entrada: 0, cacheEscritura: 0, cacheLectura: 0, salida: 0 }, pasos: 0, denegaciones: [], contexto: 0 };
  const sumar = (s) => {
    total.costo += s.costo;
    for (const k of Object.keys(total.uso)) total.uso[k] += s.uso[k];
    total.pasos += s.pasos;
    total.denegaciones.push(...s.denegaciones);
    if (s.contexto) total.contexto = s.contexto;
  };
  const temporales = new Set();
  try {
    await avisarContextoOllama(modeloFinal, prompt.length, alEvento);
    let s = await correr({
      cwd, modo, modelo: modeloFinal, sesionOc, fork, imagenes, senal, alEvento, entornoBase,
      prompt: `${prompt}${etiquetas}${esquema ? instruccionEsquema(esquema) : ''}`,
    });
    sumar(s);
    // Sin conversación pedida (o sobre una copia con --fork) no se guarda nada, como con Claude: se borra al terminar.
    if (!sesion) temporales.add(sesionOc);
    if (fork && s.sesion && s.sesion !== sesionOc) temporales.add(s.sesion);
    const base = () => ({ costo: total.costo, uso: total.uso, contexto: total.contexto, turnos: total.pasos, denegaciones: total.denegaciones });
    if (s.motivoCorte) return { ok: false, cancelado: s.motivoCorte === 'Cancelado', error: s.motivoCorte, ...base() };
    if (s.limite) {
      return { ok: false, limiteUso: { hasta: s.limite.hasta, tipo: s.limite.tipo }, error: s.error || 'Se alcanzó el límite de uso del proveedor de OpenCode.', ...base() };
    }
    if (s.errorProceso || s.error || (s.codigo !== 0 && !s.textos.length)) {
      return { ok: false, error: `OpenCode: ${s.errorProceso || s.error || `terminó con código ${s.codigo}`}${s.stderr ? `. ${recortar(s.stderr, 800)}` : ''}`, ...base() };
    }
    let texto = (s.ultimoPaso.length ? s.ultimoPaso : s.textos.slice(-1)).join('\n').trim();
    if (!esquema) return { ok: true, error: null, texto, estructurado: undefined, ...base() };

    // Con esquema: se valida y, si no cumple, una vuelta más en la misma conversación para corregirlo.
    let estructurado = null;
    let problema = '';
    for (let intento = 0; intento < 2; intento++) {
      const j = extraerJson(texto) || extraerJson(s.textos.join('\n'));
      if (j) {
        const valor = recortarListas(j.valor, esquema);
        const errores = validar(valor, esquema);
        if (!errores.length) { estructurado = valor; break; }
        problema = errores.slice(0, 8).join('; ');
      } else {
        problema = 'no encontré un bloque ```json en tu último mensaje';
      }
      if (intento === 1) break;
      alEvento({ tipo: 'info', texto: `El resultado no cumplía el formato (${recortar(problema, 200)}): se le pide corregirlo.` });
      // En la misma conversación (la copia, si se trabajó sobre una copia con --fork).
      s = await correr({
        cwd, modo, modelo: modeloFinal, sesionOc: s.sesion || sesionOc, fork: false, imagenes: [], senal, alEvento, entornoBase,
        prompt: `Tu respuesta final no cumple el formato pedido: ${problema}.\nResponde ahora SOLO con el bloque \`\`\`json corregido que cumpla este JSON Schema, sin texto adicional:\n\`\`\`json\n${JSON.stringify(esquema)}\n\`\`\``,
      });
      sumar(s);
      if (s.motivoCorte) return { ok: false, cancelado: s.motivoCorte === 'Cancelado', error: s.motivoCorte, ...base() };
      if (s.limite) return { ok: false, limiteUso: { hasta: s.limite.hasta, tipo: s.limite.tipo }, error: s.error || 'Se alcanzó el límite de uso.', ...base() };
      texto = (s.ultimoPaso.length ? s.ultimoPaso : s.textos.slice(-1)).join('\n').trim();
    }
    return {
      ok: estructurado != null,
      error: estructurado != null ? null : `El agente no entregó el resultado estructurado (${problema}).`,
      texto,
      estructurado: estructurado == null ? undefined : estructurado,
      ...base(),
    };
  } finally {
    fs.rmSync(dirConfig, { recursive: true, force: true });
    for (const id of temporales) borrarSesion(cwd, id);
  }
}

// Se borra en segundo plano: no demora el resultado.
function borrarSesion(cwd, id) {
  const { exe, shell } = resolverBin();
  try {
    const hijo = spawn(exe, ['session', 'delete', id, '--standalone'], {
      cwd, shell, windowsHide: true, stdio: 'ignore', env: { ...process.env, PWD: path.resolve(cwd), NO_COLOR: '1' },
    });
    hijo.on('error', () => {});
  } catch { /* queda en la lista de OpenCode; no afecta al panel */ }
}

async function version() {
  const { ejecutar } = require('./util');
  const { exe, shell } = resolverBin();
  const r = await ejecutar(exe, ['--version'], { timeoutMs: 20000, shell });
  return r.codigo === 0 ? r.stdout.trim() : null;
}

module.exports = { ejecutarAgente, version, reglas, validar, extraerJson, idOpenCode, sesionDeOpenCode, olvidarSesion, resolverBin, avisarContextoOllama };
