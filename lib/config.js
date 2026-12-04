// Configuración del panel: lee .env (o variables de entorno) y config/proyectos.json.
const fs = require('fs');
const path = require('path');
const { leerEnv } = require('./env');

const RAIZ = path.resolve(__dirname, '..');

const ARCHIVO_ENV = path.join(RAIZ, '.env');
const ARCHIVO_PROYECTOS = path.join(RAIZ, 'config', 'proyectos.json');
let archivoEnv = leerEnv(ARCHIVO_ENV);

// Las variables de entorno del sistema tienen prioridad sobre .env
function valor(clave, defecto) {
  if (process.env[clave] !== undefined && process.env[clave] !== '') return process.env[clave];
  if (archivoEnv[clave] !== undefined && archivoEnv[clave] !== '') return archivoEnv[clave];
  return defecto;
}

function booleano(v) {
  return ['si', 'sí', 'true', '1', 'yes'].includes(String(v).trim().toLowerCase());
}

// "viejo=nuevo, otro=destino" -> { viejo: 'nuevo', otro: 'destino' }
function pares(texto) {
  const resultado = {};
  for (const par of String(texto || '').split(',')) {
    const [de, a] = par.split('=').map((s) => s.trim().toLowerCase());
    if (de && a) resultado[de] = a;
  }
  return resultado;
}

const AGENTES = ['analizar', 'investigar', 'planificar', 'implementar', 'corregir', 'revisar', 'revision_independiente', 'verificar', 'guia', 'comentarios', 'lecciones', 'preguntar', 'diseno', 'conflictos'];
// xhigh solo donde se entiende el pedido y se arma el plan: de ahí depende que salga bien a la primera. Con el
// plan hecho, implementar, revisar, corregir y ajustar con high rinden igual y hacen muchos menos turnos (cada turno
// relee todo el contexto). Corregir va en high porque primero confirma cada hallazgo y toca código ya revisado (en
// tareas chicas baja a medio, ESFUERZO_SEGUN_TAMANO). Medio para responder dudas.
const ESFUERZO_POR_DEFECTO = {
  analizar: 'xhigh', investigar: 'xhigh', planificar: 'xhigh', implementar: 'high', comentarios: 'high',
  corregir: 'high', revisar: 'high', revision_independiente: 'high', preguntar: 'medium', diseno: 'high', conflictos: 'high',
  verificar: 'low', guia: 'low', lecciones: 'low',
};
// Niveles de /code-review que acepta REVISION_INDEPENDIENTE. max y ultra no: lanzan muchos revisores a la vez.
function nivelRevisionIndependiente(texto) {
  const v = String(texto || '').trim().toLowerCase();
  if (['no', 'false', '0', 'off'].includes(v)) return 'no';
  return ['medium', 'high', 'xhigh'].includes(v) ? v : 'xhigh';
}
// Todos usan el modelo de tu Claude Code (Opus); CLAUDE_MODELO o CLAUDE_MODELO_<AGENTE> lo cambian.
const MODELO_POR_DEFECTO = {};

// Dónde está Laragon si no se indicó: C:\laragon o, si no, \laragon en otra unidad.
function laragonDetectado() {
  for (const unidad of ['C', 'D', 'E', 'F']) {
    const dir = `${unidad}:\\laragon`;
    if (fs.existsSync(path.join(dir, 'usr', 'laragon.ini'))) return dir;
  }
  return 'C:\\laragon';
}

// Se vuelve a leer al guardar la configuración desde el panel.
function leerConfig() {
  const laragon = path.resolve(valor('LARAGON_DIR', laragonDetectado()));
  return {
  raiz: RAIZ,
  datos: path.resolve(valor('PANEL_DATOS', path.join(RAIZ, 'datos'))),
  puerto: Number(valor('PUERTO', 4100)),
  laragon,
  www: path.resolve(valor('LARAGON_WWW', path.join(laragon, 'www'))),
  phpDir: valor('LARAGON_PHP_DIR', path.join(laragon, 'bin', 'php')),
  // Asunto de los commits: {numero} del issue, {tipo} (Feature o Fix) y {texto} (explicación breve).
  formatoCommitIssue: valor('FORMATO_COMMIT_ISSUE', 'Issue | #{numero} | {texto}'),
  formatoCommitPeticion: valor('FORMATO_COMMIT_PETICION', '{tipo} | {texto}'),
  gitlabToken: valor('GITLAB_TOKEN', ''),
  gitlabAlias: pares(valor('GITLAB_ALIAS', '')),
  githubToken: valor('GITHUB_TOKEN', ''),
  claudeBin: valor('CLAUDE_BIN', 'claude'),
  claudeModelo: valor('CLAUDE_MODELO', ''),
  claudeEsfuerzo: valor('CLAUDE_ESFUERZO', ''),
  // Motor de los agentes: "claude" (Claude Code) u "opencode" (OpenCode con cualquier proveedor: Ollama local,
  // OpenRouter, OpenAI…). Cada proyecto puede elegir el suyo en sus Opciones ("motor" y "modelo").
  motor: String(valor('MOTOR', 'claude')).toLowerCase() === 'opencode' ? 'opencode' : 'claude',
  opencodeBin: valor('OPENCODE_BIN', 'opencode'),
  // "proveedor/modelo" o "proveedor/modelo#variante", por ejemplo "ollama/qwen3-coder:30b".
  opencodeModelo: valor('OPENCODE_MODELO', ''),
  // "no": la IA hace todo sola y al final te avisa con la rama. "si": espera que apruebes cada plan.
  aprobarPlan: booleano(valor('APROBAR_PLAN', 'no')),
  // Los agentes no cargan tu configuración personal de Claude Code (~/.claude/settings.json: plugins,
  // hooks, estilos de salida como "caveman", esfuerzo xhigh): se comportan igual aunque la cambies.
  aislarAgentes: booleano(valor('AISLAR_AGENTES', 'si')),
  // Deja que los agentes ejecuten fragmentos de código (php -r, node -e) para comprobar su trabajo.
  // Apagado: cualquier texto de un issue podría inducirlos a ejecutar algo en tu equipo.
  permitirCodigo: booleano(valor('PERMITIR_CODIGO', 'no')),
  // Consultas de solo lectura a MySQL (herramientas/agentes/consultar-bd.js) con los datos de conexión del .env de cada
  // proyecto; la sesión es de solo lectura, así que no se puede modificar ni borrar nada.
  bdLectura: booleano(valor('BD_LECTURA', 'si')),
  // Los agentes prueban cálculos de componentes Vue con herramientas/agentes/probar-vue.js (el código corre en un
  // contexto vm sin acceso a archivos ni a la red).
  probarCalculos: booleano(valor('PROBAR_CALCULOS', 'si')),
  // Análisis estático sin tokens de lo que cambió la rama: plantillas Blade compiladas y PHPStan (solo errores seguros
  // y solo en las líneas que tocó la IA).
  analisisEstatico: booleano(valor('ANALISIS_ESTATICO', 'si')),
  // Prueba en el navegador (lib/navegador.js), sin tokens: abre con un usuario de prueba las pantallas que tocó la rama
  // y las que usan lo mismo, y junta errores de consola, respuestas 4xx/5xx, errores del log y capturas. Necesita
  // "qa" en config/proyectos.json: { "host": "demo.proyecto.test", "usuario": "...", "clave": "..." }.
  navegador: booleano(valor('NAVEGADOR', 'si')),
  navegadorPantallas: Math.max(1, Number(valor('NAVEGADOR_PANTALLAS', 6)) || 6),
  navegadorMovil: booleano(valor('NAVEGADOR_MOVIL', 'si')),
  // Revisión independiente con la skill /code-review de Claude Code (sin ver el issue ni el plan), en la primera
  // ronda de revisión: su nivel (medium, high o xhigh) o "no".
  revisionIndependiente: nivelRevisionIndependiente(valor('REVISION_INDEPENDIENTE', 'xhigh')),
  // Pasadas de revisión de código. Tras la última corrección solo se repiten las verificaciones automáticas.
  maxRondasRevision: Math.max(1, Number(valor('MAX_RONDAS_REVISION', 1))),
  // Pasadas de revisión cuando el plan toca dinero, impuestos o stock.
  rondasRevisionDinero: Math.max(1, Number(valor('RONDAS_REVISION_DINERO', 2))),
  // "un_agente": un solo agente investiga y planifica (lee el código una vez). "separado": dos agentes.
  analisis: String(valor('ANALISIS', 'un_agente')).toLowerCase() === 'separado' ? 'separado' : 'un_agente',
  // "un_agente": un solo agente implementa todo el plan de corrido. "por_paso": un agente por paso.
  implementacion: String(valor('IMPLEMENTACION', 'un_agente')).toLowerCase() === 'por_paso' ? 'por_paso' : 'un_agente',
  // "uno": al terminar, la rama queda con un solo commit "Issue | #123 | título". "por_paso": uno por paso.
  commits: String(valor('COMMITS', 'uno')).toLowerCase() === 'por_paso' ? 'por_paso' : 'uno',
  // Etapas opcionales que repiten lo que el usuario hace al probar: apagadas por defecto para ahorrar tokens.
  qaIa: booleano(valor('QA_IA', 'no')),
  guiaIa: booleano(valor('GUIA_IA', 'no')),
  // Proponer lecciones al terminar cada tarea (un agente barato que solo corre si hubo errores). Las lecciones
  // que ya activaste se usan igual.
  lecciones: booleano(valor('LECCIONES', 'si')),
  // Lo aprendido se usa desde la próxima tarea sin esperar tu aprobación (queda marcado para que lo revises).
  // "no": cada lección espera a que la aceptes.
  leccionesAuto: booleano(valor('LECCIONES_AUTO', 'si')),
  // Al fusionar, si tu rama cambió las mismas líneas que la de la IA, un agente une los dos cambios. Si no puede,
  // no se fusiona nada y te dice en qué archivos.
  fusionIa: booleano(valor('FUSION_IA', 'si')),
  // Revisión de código con IA después de cada ajuste. Apagada: en un ajuste el revisor eres tú, que acabas
  // de probar; se repiten solo las verificaciones automáticas (sintaxis, compilación, pruebas).
  revisarAjustes: booleano(valor('REVISAR_AJUSTES', 'no')),
  // La implementación continúa la conversación del análisis: no vuelve a leer lo que ya leyó.
  continuarSesion: booleano(valor('CONTINUAR_SESION', 'si')),
  // Tokens de contexto a partir de los cuales la implementación o un ajuste ya no continúa la conversación anterior
  // y empieza una nueva con el plan, lo encontrado y el historial: cada turno de una conversación larga relee todo.
  maxContextoContinuar: Number(valor('MAX_CONTEXTO_CONTINUAR', 120000)) || 120000,
  // "si": en tareas chicas (hasta 2 pasos y 4 archivos) implementar, corregir y ajustar usan esfuerzo medio.
  esfuerzoSegunTamano: booleano(valor('ESFUERZO_SEGUN_TAMANO', 'si')),
  // Modelo por tipo de agente. CLAUDE_MODELO_<AGENTE> manda; si no, CLAUDE_MODELO; si tampoco, el de tu Claude Code.
  modelos: Object.fromEntries(AGENTES.map((agente) => [agente, valor(`CLAUDE_MODELO_${agente.toUpperCase()}`, '')
    || (valor('CLAUDE_MODELO', '') ? '' : MODELO_POR_DEFECTO[agente] || '')])),
  // Esfuerzo de razonamiento por tipo de agente. Se pasa siempre: los agentes aislados no leen el de tu
  // ~/.claude/settings.json. CLAUDE_ESFUERZO (global) o CLAUDE_ESFUERZO_<AGENTE> los cambian.
  esfuerzos: Object.fromEntries(AGENTES.map((agente) => [agente,
    valor(`CLAUDE_ESFUERZO_${agente.toUpperCase()}`, '') || valor('CLAUDE_ESFUERZO', '') || ESFUERZO_POR_DEFECTO[agente] || ''])),
  // Los que fijaste tú en .env no se ajustan según el tamaño de la tarea.
  esfuerzoFijo: Object.fromEntries(AGENTES.map((agente) => [agente,
    Boolean(valor(`CLAUDE_ESFUERZO_${agente.toUpperCase()}`, '') || valor('CLAUDE_ESFUERZO', ''))])),
  maxReintentosPruebas: Number(valor('MAX_REINTENTOS_PRUEBAS', 3)),
  // Solo para cortar un agente colgado: un ajuste grande con Opus puede pasar de media hora.
  minutosPorAgente: Number(valor('MINUTOS_MAX_POR_AGENTE', 120)),
  maxParalelo: Math.max(1, Number(valor('MAX_TAREAS_PARALELO', 1))),
  abrirNavegador: booleano(valor('ABRIR_NAVEGADOR', 'si')),
  avisosWindows: booleano(valor('AVISOS_WINDOWS', 'si')),
  };
}

const config = leerConfig();

// Lo que trae .env sin aplicar valores por defecto ni variables del sistema (para la pantalla Configuración).
const enArchivo = (clave) => (archivoEnv[clave] !== undefined ? archivoEnv[clave] : '');
// Claves que vienen de las variables de entorno de Windows: mandan sobre .env.
const delSistema = (clave) => process.env[clave] !== undefined && process.env[clave] !== '';

function recargar() {
  archivoEnv = leerEnv(ARCHIVO_ENV);
  const { datos, puerto } = config; // cambiarlos pide reiniciar el panel
  Object.assign(config, leerConfig(), { datos, puerto });
}

const ENCABEZADO_ENV = '# Configuración local del Panel IA (la escribe la pantalla Configuración). Tiene tu token: no la compartas.\n';

// Cambia esas claves en .env (o las agrega) sin tocar el resto del archivo, y recarga la configuración.
// El archivo se crea con lo primero que guardes: solo lleva lo que cambiaste, lo demás usa su valor por defecto.
function guardarEnv(cambios) {
  let texto = fs.existsSync(ARCHIVO_ENV) ? fs.readFileSync(ARCHIVO_ENV, 'utf8') : ENCABEZADO_ENV;
  const salto = texto.includes('\r\n') ? '\r\n' : '\n';
  for (const [clave, bruto] of Object.entries(cambios)) {
    if (!/^[A-Z0-9_]+$/.test(clave)) throw new Error(`Clave no válida: ${clave}`);
    const v = String(bruto == null ? '' : bruto).trim();
    if (/[\r\n]/.test(v)) throw new Error(`${clave} no puede tener saltos de línea.`);
    const linea = `${clave}=${/[\s#'"]/.test(v) ? `"${v}"` : v}`;
    const re = new RegExp(`^[ \\t]*${clave}[ \\t]*=.*$`, 'm');
    if (re.test(texto)) texto = texto.replace(re, () => linea);
    else if (v) texto = `${texto.replace(/\s*$/, '')}${salto}${linea}${salto}`;
  }
  escribirSeguro(ARCHIVO_ENV, texto);
  recargar();
}

function leerArchivoProyectos() {
  try {
    return JSON.parse(fs.readFileSync(ARCHIVO_PROYECTOS, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`config/proyectos.json no es válido: ${e.message}`);
  }
}

// Primero a un archivo aparte y después se reemplaza: un corte a mitad no deja el archivo a medias.
function escribirSeguro(ruta, texto) {
  const temporal = `${ruta}.${process.pid}.tmp`;
  fs.writeFileSync(temporal, texto);
  try {
    fs.renameSync(temporal, ruta);
  } catch {
    fs.writeFileSync(ruta, texto); // Windows a veces no deja reemplazar un archivo abierto (antivirus, editor)
    fs.rmSync(temporal, { force: true });
  }
}

// Se relee en cada uso para que los cambios en el archivo apliquen sin reiniciar. Si el archivo se daña (por
// ejemplo, al editarlo a mano), se sigue con lo último que se leyó bien: si no, el panel olvidaría la copia aparte
// y la IA pasaría a trabajar en tu carpeta. Configuración muestra el error (lib/ajustes.js).
let ultimaBuena = null;
function proyectosConfig() {
  try {
    const datos = leerArchivoProyectos();
    ultimaBuena = { excluir: Array.isArray(datos.excluir) ? datos.excluir : [], proyectos: datos.proyectos || {} };
    return ultimaBuena;
  } catch (e) {
    console.error(e.message);
    return ultimaBuena || { excluir: [], proyectos: {} };
  }
}

function configProyecto(nombre) {
  return proyectosConfig().proyectos[nombre] || {};
}

// cambiar(datos) modifica { excluir, proyectos } y se guarda config/proyectos.json.
function guardarProyectos(cambiar) {
  const datos = leerArchivoProyectos();
  if (!Array.isArray(datos.excluir)) datos.excluir = [];
  if (!datos.proyectos || typeof datos.proyectos !== 'object') datos.proyectos = {};
  cambiar(datos);
  fs.mkdirSync(path.dirname(ARCHIVO_PROYECTOS), { recursive: true });
  escribirSeguro(ARCHIVO_PROYECTOS, `${JSON.stringify(datos, null, 2)}\n`);
}

// Primera vez: todavía no se guardó ninguna configuración.
const primeraVez = () => !fs.existsSync(ARCHIVO_ENV);

module.exports = { config, proyectosConfig, leerArchivoProyectos, configProyecto, guardarEnv, guardarProyectos, enArchivo, delSistema, primeraVez, laragonDetectado };
