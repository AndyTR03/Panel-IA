// Ejecuta un agente de Claude Code en modo headless (claude -p) y traduce su salida stream-json a eventos.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { config } = require('./config');
const { matarArbol, recortar } = require('./util');

// Comandos de solo lectura que cualquier agente puede usar. Read, Glob y Grep NO van aquí: sin regla,
// Claude Code solo los permite dentro de la carpeta del proyecto (y de las carpetas --add-dir).
// Los de la terminal (cat, grep, head...) sí: los agentes los usan igual, y negarlos solo les hacía
// perder un turno por intento. Las reglas son por comienzo del comando y aceptan cualquier opción, así que no
// van los que con alguna opción ejecutan programas: sed ('1e comando'), rg (--pre) y git grep (-O). Para eso
// están Read (con offset/limit) y Grep. Es un freno, no un aislamiento: ver "Privacidad y seguridad" en TECNICO.
const PERMITIDAS_BASE = [
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)',
  'Bash(git ls-files:*)', 'Bash(git blame:*)',
  'Bash(grep:*)', 'Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)',
  'Bash(wc:*)', 'Bash(ls:*)', 'Bash(sort:*)', 'Bash(uniq:*)', 'Bash(cut:*)', 'Bash(diff:*)', 'Bash(pwd)',
  'Bash(php -l:*)', 'Bash(php -v)', 'Bash(node --check:*)',
];
// Con PERMITIR_CODIGO=si: fragmentos de código para comprobar el trabajo (sin crear scripts de prueba).
const PERMITIDAS_CODIGO = ['Bash(php -r:*)', 'Bash(node -e:*)'];
// Con BD_LECTURA=si: la herramienta del panel para consultar MySQL con un usuario que solo tiene SELECT.
const { CONSULTAR_BD, PROBAR_VUE } = require('./herramientas');
const PERMITIDAS_BD = [`Bash(${CONSULTAR_BD}:*)`];
// Con PROBAR_CALCULOS=si: prueba con números los cálculos de un componente Vue (herramientas/agentes/probar-vue.js).
const PERMITIDAS_PROBAR = [`Bash(${PROBAR_VUE}:*)`];

// Nada de commits, cambios de rama, instalaciones, borrados ni base de datos: eso lo controla el panel o el usuario.
const PROHIBIDAS = [
  'WebFetch', 'WebSearch',
  'Bash(git commit:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git reset:*)',
  'Bash(git restore:*)', 'Bash(git push:*)', 'Bash(git pull:*)', 'Bash(git fetch:*)', 'Bash(git stash:*)',
  'Bash(git merge:*)', 'Bash(git rebase:*)', 'Bash(git branch:*)', 'Bash(git clean:*)', 'Bash(git tag:*)',
  'Bash(composer:*)', 'Bash(npm:*)', 'Bash(yarn:*)', 'Bash(pnpm:*)', 'Bash(rm:*)', 'Bash(del:*)',
  'Bash(php artisan migrate:*)', 'Bash(php artisan db:*)', 'Bash(mysql:*)',
];

const VARIABLES_DE_SESION = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|EXECPATH|CHILD_SESSION|SESSION_\w+|MESSAGING_\w+|ENABLE_SDK_FILE_CHECKPOINTING|ENABLE_TASKS))$/i;

const HERRAMIENTAS = {
  ninguna: [],
  lectura: ['Read', 'Glob', 'Grep', 'Bash'],
  escritura: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
};

// Skills del propio proyecto (<proyecto>/.claude/skills/<nombre>/SKILL.md), por ejemplo una guía de diseño. Claude Code
// las lista aunque falte la herramienta Skill, pero sin ella el agente no puede abrirlas. Solo se permiten estas y las
// integradas que un agente pide con skillsIntegradas (code-review): las demás (update-config, schedule…) quedan denegadas.
function skillsDelProyecto(cwd) {
  try {
    return fs.readdirSync(path.join(cwd, '.claude', 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(cwd, '.claude', 'skills', e.name, 'SKILL.md')))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function resumirHerramienta(bloque, cwd) {
  const e = bloque.input || {};
  // Rutas relativas al proyecto para que la bitácora se lea mejor.
  const rel = (ruta) => {
    if (!ruta) return '';
    const relativa = path.relative(cwd, ruta);
    return relativa && !relativa.startsWith('..') && !path.isAbsolute(relativa) ? relativa.replace(/\\/g, '/') : ruta;
  };
  switch (bloque.name) {
    case 'Read': return `Lee ${rel(e.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Edita ${rel(e.file_path)}`;
    case 'Write': return `Escribe ${rel(e.file_path)}`;
    case 'Grep': return `Busca "${e.pattern}"${e.path ? ` en ${rel(e.path)}` : ''}`;
    case 'Glob': return `Lista ${e.pattern}`;
    case 'Bash': return `$ ${e.command}`;
    case 'StructuredOutput': return 'Entrega el resultado';
    default: return bloque.name;
  }
}

// Hora en que se reinicia el límite a partir del texto "resets 2:20pm (America/Lima)", por si no llegó resetsAt.
function reinicioDesdeTexto(texto) {
  const m = String(texto || '').match(/resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(([^)]+)\))?/i);
  if (!m) return null;
  const sufijo = (m[3] || '').toLowerCase();
  const hora = sufijo ? (Number(m[1]) % 12) + (sufijo === 'pm' ? 12 : 0) : Number(m[1]);
  const minuto = Number(m[2] || 0);
  const zona = m[4] || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    // Diferencia entre la zona indicada y UTC en este momento.
    const partes = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: zona, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    const ahoraEnZona = Date.UTC(partes.year, partes.month - 1, partes.day, partes.hour, partes.minute, partes.second);
    const desfase = ahoraEnZona - Date.now();
    let objetivo = Date.UTC(partes.year, partes.month - 1, partes.day, hora, minuto) - desfase;
    if (objetivo < Date.now() - 60000) objetivo += 24 * 3600 * 1000;
    return objetivo;
  } catch {
    return null;
  }
}

const TEXTO_LIMITE = /hit your .*limit|usage limit|session limit|limit reached|rate limit/i;

function textoResultadoHerramienta(contenido) {
  if (typeof contenido === 'string') return contenido;
  if (Array.isArray(contenido)) return contenido.map((c) => c.text || '').join('\n');
  return '';
}

/**
 * @param {object} op
 * @param {string} op.cwd       Carpeta del proyecto (el agente solo puede editar dentro de ella)
 * @param {string} op.prompt
 * @param {'ninguna'|'lectura'|'escritura'} op.modo
 * @param {object} [op.esquema] JSON Schema de la salida estructurada
 * @param {string[]} [op.permitidasExtra]  Reglas extra, por ejemplo el comando de pruebas del proyecto
 * @param {string[]} [op.carpetasLectura]  Otros repos que el agente puede leer (solo en modo lectura)
 * @param {string[]} [op.carpetasEscritura]  Otros repos que el agente puede editar (solo en modo escritura): el API,
 *   cuyos cambios commitea y sigue el panel
 * @param {object} [op.env]
 * @param {{ruta: string, tipo: string, etiqueta: string}[]} [op.imagenes]  Capturas que el agente debe ver
 * @param {{id: string, reanudar?: boolean, seguir?: boolean}} [op.sesion]  Guardar la conversación con ese
 *   id o continuarla (reanudar). Con seguir, lo nuevo también se guarda (una conversación de varias preguntas).
 * @param {AbortSignal} [op.senal]
 * @param {(ev: {tipo: string, texto: string}) => void} [op.alEvento]
 */
function ejecutarAgente({ cwd, prompt, modo = 'lectura', esquema, modelo, esfuerzo, permitidasExtra = [], carpetasLectura = [], carpetasEscritura = [], imagenes = [], skillsIntegradas = [], sesion, env, senal, alEvento = () => {} }) {
  return new Promise((resolve) => {
    // Las del proyecto y, si el agente las pide, alguna de las que trae Claude Code (como code-review).
    const skills = [...(modo === 'ninguna' ? [] : skillsDelProyecto(cwd)), ...skillsIntegradas];
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config',
      '--permission-mode', 'acceptEdits',
      '--tools', [...HERRAMIENTAS[modo], ...(skills.length ? ['Skill'] : [])].join(','),
    ];
    // Por defecto la conversación no se guarda. El análisis la guarda para que la implementación la continúe
    // con todo lo que ya leyó (como cuando sigues trabajando en la misma sesión de VS Code), y las preguntas
    // sobre una rama la van alargando pregunta a pregunta.
    if (sesion && sesion.reanudar) args.push('--resume', sesion.id, ...(sesion.seguir ? [] : ['--no-session-persistence']));
    else if (sesion) args.push('--session-id', sesion.id);
    else args.push('--no-session-persistence');
    // Sin plugins, hooks ni estilos de tu ~/.claude/settings.json: el agente trabaja igual aunque los cambies.
    if (config.aislarAgentes) args.push('--setting-sources', 'project,local');
    // Las imágenes van dentro del mensaje, en formato stream-json (el texto plano no las admite).
    if (imagenes.length) args.push('--input-format', 'stream-json');
    // Un agente que puede editar solo recibe las carpetas que el panel controla: acceptEdits también aplica allí.
    if (modo === 'lectura') for (const dir of carpetasLectura) args.push('--add-dir', dir);
    if (modo === 'escritura') for (const dir of carpetasEscritura) args.push('--add-dir', dir);
    if (modelo || config.claudeModelo) args.push('--model', modelo || config.claudeModelo);
    if (esfuerzo || config.claudeEsfuerzo) args.push('--effort', esfuerzo || config.claudeEsfuerzo);
    if (esquema) args.push('--json-schema', JSON.stringify(esquema));
    // Las listas van al final porque son variádicas.
    args.push('--disallowedTools', ...PROHIBIDAS);
    args.push('--allowedTools', ...PERMITIDAS_BASE, ...(config.permitirCodigo ? PERMITIDAS_CODIGO : []),
      ...(config.bdLectura ? PERMITIDAS_BD : []), ...(config.probarCalculos ? PERMITIDAS_PROBAR : []),
      ...skills.map((s) => `Skill(${s})`), ...permitidasExtra);

    const entorno = { ...(env || process.env) };
    // Si el panel se inició desde una sesión de Claude Code, quita las variables propias de esa sesión
    // para que cada agente arranque como una sesión independiente (sin anidarse ni engancharse a ella).
    for (const clave of Object.keys(entorno)) {
      if (VARIABLES_DE_SESION.test(clave)) delete entorno[clave];
    }
    // Siempre con la suscripción: una llave del API en el entorno la reemplazaría.
    delete entorno.ANTHROPIC_API_KEY;
    delete entorno.ANTHROPIC_AUTH_TOKEN;

    let hijo;
    try {
      hijo = spawn(config.claudeBin, args, { cwd, env: entorno, windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, error: `No se pudo iniciar Claude (${config.claudeBin}): ${e.message}`, costo: 0 });
    }

    let resultado = null;
    let pendiente = '';
    let stderr = '';
    let motivoCorte = null;
    let terminado = false;
    let limite = null; // rate_limit_info cuando Claude rechaza por límite de uso
    let avisoLimite = false;
    let contexto = 0; // tokens que relee el último turno: lo que pesa la conversación si otro agente la continúa
    const usos = new Map(); // id de tool_use -> resumen, para explicar los errores de herramientas
    const llamadasSkill = new Map(); // id de tool_use -> skill que pidió el agente principal
    const resultadosSkills = []; // [{ skill, texto }]: lo que devolvió cada skill (las que corren aparte, como code-review)

    const cortar = (motivo) => {
      if (motivoCorte) return;
      motivoCorte = motivo;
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
      if (e.type === 'assistant') {
        const u = e.message && e.message.usage;
        const leidos = u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0;
        if (leidos) contexto = leidos + (u.output_tokens || 0);
        for (const b of (e.message && e.message.content) || []) {
          if (b.type === 'text' && b.text.trim()) alEvento({ tipo: 'texto', texto: b.text.trim() });
          else if (b.type === 'tool_use') {
            const resumen = resumirHerramienta(b, cwd);
            usos.set(b.id, resumen);
            if (b.name === 'Skill' && !e.parent_tool_use_id) llamadasSkill.set(b.id, String((b.input && b.input.skill) || ''));
            alEvento({ tipo: 'herramienta', texto: resumen });
          }
        }
      } else if (e.type === 'user') {
        for (const b of (e.message && e.message.content) || []) {
          if (b.type === 'tool_result' && !b.is_error && llamadasSkill.has(b.tool_use_id)) {
            resultadosSkills.push({ skill: llamadasSkill.get(b.tool_use_id), texto: textoResultadoHerramienta(b.content) });
          }
          if (b.type !== 'tool_result' || !b.is_error) continue;
          const detalle = textoResultadoHerramienta(b.content);
          const uso = usos.get(b.tool_use_id) || 'herramienta';
          if (/requires approval|permission|not allowed|haven't granted|denied/i.test(detalle)) {
            // No es algo que tengas que aprobar: el agente sigue por otro camino.
            alEvento({ tipo: 'info', texto: `No permitido (lo maneja el panel; el agente sigue por otro camino): ${uso}` });
          } else {
            alEvento({ tipo: 'aviso', texto: `Falló ${uso}: ${recortar(detalle, 600)}` });
          }
        }
      } else if (e.type === 'rate_limit_event') {
        const info = e.rate_limit_info || {};
        const hasta = info.resetsAt ? info.resetsAt * 1000 : null;
        if (info.status === 'rejected') {
          limite = { hasta, tipo: info.rateLimitType || null };
        } else if (info.status === 'allowed_warning' && !avisoLimite) {
          avisoLimite = true;
          alEvento({ tipo: 'limite', texto: 'Queda poco del límite de uso de Claude', hasta });
        }
      } else if (e.type === 'result') {
        resultado = e;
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

      // Tokens de la sesión completa: leídos (nuevos, escritos en caché y leídos de caché) y escritos.
      const uso = resultado && resultado.usage ? {
        entrada: resultado.usage.input_tokens || 0,
        cacheEscritura: resultado.usage.cache_creation_input_tokens || 0,
        cacheLectura: resultado.usage.cache_read_input_tokens || 0,
        salida: resultado.usage.output_tokens || 0,
      } : null;
      if (motivoCorte) return resolve({ ok: false, cancelado: motivoCorte === 'Cancelado', error: motivoCorte, costo: resultado ? resultado.total_cost_usd || 0 : 0, uso });
      if (!resultado) {
        const detalle = errorProceso ? errorProceso.message : `código ${codigo}`;
        return resolve({ ok: false, error: `Claude terminó sin resultado (${detalle}). ${stderr.trim()}`.trim(), costo: 0 });
      }
      const ok = !resultado.is_error && resultado.subtype === 'success';
      // Límite de uso de la suscripción: no es un error del trabajo, hay que esperar al reinicio.
      if (!ok && (limite || TEXTO_LIMITE.test(String(resultado.result || '')))) {
        const hasta = (limite && limite.hasta) || reinicioDesdeTexto(resultado.result);
        return resolve({
          ok: false,
          limiteUso: { hasta, tipo: limite ? limite.tipo : null },
          error: String(resultado.result || 'Se alcanzó el límite de uso de Claude.'),
          costo: resultado.total_cost_usd || 0,
          uso,
          denegaciones: resultado.permission_denials || [],
        });
      }
      let estructurado = resultado.structured_output;
      if (ok && esquema && estructurado == null) {
        try { estructurado = JSON.parse(resultado.result); } catch { /* se valida abajo */ }
      }
      resolve({
        ok: ok && (!esquema || estructurado != null),
        error: !ok ? (resultado.result || resultado.subtype) : (esquema && estructurado == null ? 'El agente no entregó el resultado estructurado.' : null),
        texto: resultado.result,
        estructurado,
        resultadosSkills,
        costo: resultado.total_cost_usd || 0,
        uso,
        contexto,
        turnos: resultado.num_turns,
        denegaciones: resultado.permission_denials || [],
      });
    };

    hijo.on('error', (e) => fin(-1, e));
    hijo.on('close', (codigo) => fin(codigo));
    hijo.stdin.on('error', () => {});
    hijo.stdin.end(imagenes.length ? mensajeConImagenes(prompt, imagenes) : prompt, 'utf8');
  });
}

// Un mensaje de usuario en stream-json: el prompt y, detrás, cada imagen con su etiqueta.
function mensajeConImagenes(prompt, imagenes) {
  const contenido = [{ type: 'text', text: prompt }];
  imagenes.forEach((img, i) => {
    contenido.push({ type: 'text', text: `Imagen ${i + 1}: ${img.etiqueta}` });
    contenido.push({ type: 'image', source: { type: 'base64', media_type: img.tipo, data: fs.readFileSync(img.ruta).toString('base64') } });
  });
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: contenido } })}\n`;
}

async function version() {
  const { ejecutar } = require('./util');
  const r = await ejecutar(config.claudeBin, ['--version'], { timeoutMs: 20000 });
  return r.codigo === 0 ? r.stdout.trim() : null;
}

module.exports = {
  ejecutarAgente, version, reinicioDesdeTexto, CONSULTAR_BD, PROBAR_VUE,
  // Para lib/opencode.js: las mismas reglas con otro motor.
  PERMITIDAS_BASE, PERMITIDAS_CODIGO, PERMITIDAS_BD, PERMITIDAS_PROBAR, PROHIBIDAS, VARIABLES_DE_SESION, skillsDelProyecto,
};
