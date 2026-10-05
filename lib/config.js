// Configuración del panel: lee .env (o variables de entorno) y config/proyectos.json.
const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');

function leerEnv(archivo) {
  const valores = {};
  if (!fs.existsSync(archivo)) return valores;
  for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let valor = m[2];
    if (/^(['"]).*\1$/.test(valor)) valor = valor.slice(1, -1);
    valores[m[1]] = valor;
  }
  return valores;
}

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

const AGENTES = ['analizar', 'investigar', 'planificar', 'implementar', 'corregir', 'revisar', 'verificar', 'guia', 'comentarios', 'lecciones', 'preguntar', 'diseno'];
// Alto donde se decide y se escribe el código; medio para revisar y corregir; bajo para tareas simples.
const ESFUERZO_POR_DEFECTO = {
  analizar: 'high', investigar: 'high', planificar: 'high', implementar: 'high', comentarios: 'high',
  corregir: 'medium', revisar: 'medium', verificar: 'low', guia: 'low', lecciones: 'low', preguntar: 'medium', diseno: 'high',
};
// Revisar código lo hace bien un modelo más rápido; lo demás usa el de tu Claude Code (Opus).
const MODELO_POR_DEFECTO = { revisar: 'sonnet' };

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
  claudeBin: valor('CLAUDE_BIN', 'claude'),
  claudeModelo: valor('CLAUDE_MODELO', ''),
  claudeEsfuerzo: valor('CLAUDE_ESFUERZO', ''),
  // "no": la IA hace todo sola y al final te avisa con la rama. "si": espera que apruebes cada plan.
  aprobarPlan: booleano(valor('APROBAR_PLAN', 'no')),
  // Los agentes no cargan tu configuración personal de Claude Code (~/.claude/settings.json: plugins,
  // hooks, estilos de salida como "caveman", esfuerzo xhigh): se comportan igual aunque la cambies.
  aislarAgentes: booleano(valor('AISLAR_AGENTES', 'si')),
  // Deja que los agentes ejecuten fragmentos de código (php -r, node -e) para comprobar su trabajo.
  // Apagado: cualquier texto de un issue podría inducirlos a ejecutar algo en tu equipo.
  permitirCodigo: booleano(valor('PERMITIR_CODIGO', 'no')),
  // Consultas de solo lectura a MySQL (herramientas/consultar-bd.js) con los datos de conexión del .env de cada
  // proyecto; la sesión es de solo lectura, así que no se puede modificar ni borrar nada.
  bdLectura: booleano(valor('BD_LECTURA', 'si')),
  // Pasadas de revisión de código. Tras la última corrección solo se repiten las verificaciones automáticas.
  maxRondasRevision: Math.max(1, Number(valor('MAX_RONDAS_REVISION', 1))),
  // "un_agente": un solo agente investiga y planifica (lee el código una vez). "separado": dos agentes.
  analisis: String(valor('ANALISIS', 'un_agente')).toLowerCase() === 'separado' ? 'separado' : 'un_agente',
  // "un_agente": un solo agente implementa todo el plan de corrido. "por_paso": un agente por paso.
  implementacion: String(valor('IMPLEMENTACION', 'un_agente')).toLowerCase() === 'por_paso' ? 'por_paso' : 'un_agente',
  // "uno": al terminar, la rama queda con un solo commit "Issue | #123 | título". "por_paso": uno por paso.
  commits: String(valor('COMMITS', 'uno')).toLowerCase() === 'por_paso' ? 'por_paso' : 'uno',
  // Etapas opcionales que repiten lo que el usuario hace al probar: apagadas por defecto para ahorrar tokens.
  qaIa: booleano(valor('QA_IA', 'no')),
  guiaIa: booleano(valor('GUIA_IA', 'no')),
  // Proponer lecciones al terminar cada tarea (un agente más). Las lecciones que ya activaste se usan igual.
  lecciones: booleano(valor('LECCIONES', 'no')),
  // Revisión de código con IA después de cada ajuste. Apagada: en un ajuste el revisor eres tú, que acabas
  // de probar; se repiten solo las verificaciones automáticas (sintaxis, compilación, pruebas).
  revisarAjustes: booleano(valor('REVISAR_AJUSTES', 'no')),
  // La implementación continúa la conversación del análisis: no vuelve a leer lo que ya leyó.
  continuarSesion: booleano(valor('CONTINUAR_SESION', 'si')),
  // En tareas chicas (hasta 2 pasos y 4 archivos) implementar, corregir y ajustar usan esfuerzo medio.
  esfuerzoSegunTamano: booleano(valor('ESFUERZO_SEGUN_TAMANO', 'si')),
  // Modelo por tipo de agente. CLAUDE_MODELO_<AGENTE> manda; si no, CLAUDE_MODELO; si tampoco, el
  // predeterminado (Sonnet para revisar, el de tu Claude Code para lo demás).
  modelos: Object.fromEntries(AGENTES.map((agente) => [agente, valor(`CLAUDE_MODELO_${agente.toUpperCase()}`, '')
    || (valor('CLAUDE_MODELO', '') ? '' : MODELO_POR_DEFECTO[agente] || '')])),
  // Esfuerzo de razonamiento por tipo de agente. Sin esto heredan el de tu Claude Code (por ejemplo xhigh),
  // que es lo más lento. CLAUDE_ESFUERZO (global) o CLAUDE_ESFUERZO_<AGENTE> los cambian.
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
  fs.writeFileSync(ARCHIVO_ENV, texto);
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

// Se relee en cada uso para que los cambios en el archivo apliquen sin reiniciar.
function proyectosConfig() {
  try {
    const datos = leerArchivoProyectos();
    return { excluir: Array.isArray(datos.excluir) ? datos.excluir : [], proyectos: datos.proyectos || {} };
  } catch (e) {
    console.error(e.message);
    return { excluir: [], proyectos: {} };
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
  fs.writeFileSync(ARCHIVO_PROYECTOS, `${JSON.stringify(datos, null, 2)}\n`);
}

// Primera vez: todavía no se guardó ninguna configuración.
const primeraVez = () => !fs.existsSync(ARCHIVO_ENV);

module.exports = { config, proyectosConfig, configProyecto, guardarEnv, guardarProyectos, enArchivo, delSistema, primeraVez, laragonDetectado };
