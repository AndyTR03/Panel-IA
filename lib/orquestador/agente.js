// Ejecuta un agente (Claude Code u OpenCode) en una etapa: prompt, esfuerzo según el tamaño de la tarea, sesión
// que continúa la anterior y reintentos cuando se corta la conexión.
const { config } = require('../config');
const { recortar } = require('../util');
const tareas = require('../tareas');
const memoria = require('../memoria');
const reposExtra = require('../repos-extra');
const { ErrorTarea, Cancelado, SinConexion, LimiteUso } = require('./errores');
const { mensajeOtros } = require('./formato-commit');
const { ejecutarAgente } = require('../motor');
const crypto = require('crypto');
const { dirCopia, usaCopia } = require('./puestos');
const { horaLocal, nombreEtapa, avisar } = require('./comun');
const { entornoAgente, mismaCarpeta } = require('./contexto');
const { plantilla, contextoTarea, imagenesDelAgente, textoMapa, textoHerramientas } = require('./prompts');

// "cd "C:\...\proyecto" && php -r "echo 1;"" -> "php -r"; una lectura fuera del proyecto -> "Read fuera del proyecto".
function normalizarIntento(d) {
  const entrada = d.tool_input || {};
  if (!entrada.command) return d.tool_name ? `${d.tool_name} fuera del proyecto` : null;
  const comando = String(entrada.command).trim().replace(/^cd\s+("[^"]*"|\S+)\s*&&\s*/i, '');
  const [programa, opcion] = comando.split(/\s+/);
  return opcion && opcion.startsWith('-') ? `${programa} ${opcion}` : String(programa || comando).slice(0, 60);
}

// Tarea chica: hasta 2 pasos y 4 archivos. Ahí implementar, corregir y ajustar no necesitan esfuerzo alto.
const TIPOS_SEGUN_TAMANO = ['implementar', 'corregir', 'comentarios'];
function tareaChica(t) {
  if (!t.plan) return false;
  const archivos = new Set(t.plan.pasos.flatMap((p) => p.archivos || []));
  return t.plan.pasos.length <= 2 && archivos.size <= 4;
}
function esfuerzoDe(t, tipo) {
  if (config.esfuerzoSegunTamano && !config.esfuerzoFijo[tipo] && TIPOS_SEGUN_TAMANO.includes(tipo) && tareaChica(t)) return 'medium';
  return config.esfuerzos[tipo] || undefined;
}
// La conversación del análisis ya no existe (por ejemplo, se limpiaron las sesiones de Claude Code).
const SIN_SESION = /No conversation found|session.{0,40}(not found|no existe)|could not (find|resume)/i;

// Una conversación guardada solo se continúa en la carpeta donde se tuvo. Con copia de trabajo, la implementación
// es en la copia y el ajuste de la rama que estás probando en tu carpeta: si continuara, el agente recordaría las
// rutas de la otra carpeta y leería o editaría allí. Las conversaciones de versiones anteriores del panel no
// anotaban la carpeta: con copia se asume la copia (ahí se analiza e implementa).
function sesionEnEstaCarpeta(t, id, ctx) {
  if (!id) return false;
  const dir = t.dirSesiones[id] || (usaCopia(t.proyecto) ? dirCopia(t.proyecto) : ctx.proyecto.dir);
  return mismaCarpeta(dir, ctx.cwd);
}

// Una conversación larga ya no se continúa: cada turno relee todo su contexto y el agente se enfoca peor. Las de
// versiones anteriores del panel no anotaban su tamaño: se mide una vez en el archivo de la conversación.
function sesionLarga(t, id, ctx) {
  if (t.tamanoSesiones[id] === undefined) t.tamanoSesiones[id] = memoria.contextoConversacion(ctx.cwd, id);
  return t.tamanoSesiones[id] > config.maxContextoContinuar;
}
const milesDeTokens = (t, id) => Math.round((t.tamanoSesiones[id] || 0) / 1000);

// guardarSesion: la conversación se guarda para que otro agente la continúe; su id queda en t[guardarSesion]
//   (true = 't.sesionAnalisis').
// continuar: id de una conversación guardada que este agente continúa en vez de empezar de cero.
// seguir: al continuar, lo nuevo también se guarda (la conversación de preguntas crece pregunta a pregunta).
// sinSesion: { plantillaNombre, valores, imagenesExtra } para cuando la conversación a continuar ya no existe
//   (por ejemplo, el seguimiento corto de un ajuste pasa a ser el prompt completo con todo el historial).
// imagenesExtra: [{ archivo, etiqueta }] además de las que le tocan a ese tipo de agente.
// skillsIntegradas: skills que trae Claude Code y este agente puede usar (por ejemplo ['code-review']).
// completo: devuelve todo lo que entregó el motor (texto, resultadosSkills…), no solo el texto o el resultado.
async function agente(t, ctx, idEtapa, { plantillaNombre, valores = {}, modo = 'lectura', esquema, senal, guardarSesion = false, continuar = null, seguir = false, sinSesion = null, imagenesExtra = [], skillsIntegradas = [], completo = false }) {
  const claveSesion = guardarSesion === true ? 'sesionAnalisis' : guardarSesion;
  // Tipo de agente para modelo, esfuerzo, costo y tiempo ("implementar_todo" cuenta como "implementar").
  const TIPOS = { implementar_todo: 'implementar', comentarios_seguir: 'comentarios' };
  const tipo = TIPOS[plantillaNombre] || plantillaNombre;
  let continuarId = continuar;
  const armar = (nombre, vals) => plantilla(nombre, {
    contexto: contextoTarea(t, ctx, modo, tipo, Boolean(continuarId)),
    reglas: plantilla('_reglas', { herramientas: textoHerramientas(ctx, t) }),
    // Lista de comprobación antes de entregar: lo que suelen encontrar el revisor y el usuario.
    autorrevision: plantilla('_autorrevision', { base: t.ramaBase }),
    base: t.ramaBase,
    rama: t.rama,
    mapa: textoMapa(ctx, true),
    mapa_archivos: textoMapa(ctx, false),
    ...vals,
  });
  let prompt = armar(plantillaNombre, valores);
  let { imagenes, omitidas } = imagenesDelAgente(t, tipo, imagenesExtra);
  for (const o of omitidas) avisar(t, `No se envió a la IA la ${o}: pesa más de lo que acepta Claude. Adjúntala más pequeña.`);
  // Un agente que edita también puede editar el API si esta tarea lo necesita: se anota lo que cambie.
  const editaApi = modo === 'escritura' && ctx.api && ctx.api.escritura;
  const fotosApi = editaApi ? await reposExtra.fotos(ctx) : null;
  let r;
  if (continuarId && !sesionEnEstaCarpeta(t, continuarId, ctx)) {
    tareas.registrar(t.id, idEtapa, 'info', `La conversación anterior fue en otra carpeta: el agente empieza una nueva en ${ctx.cwd}${sinSesion ? ' con todo el historial' : ''}, para no leer ni editar la carpeta equivocada.`);
    continuarId = null;
    if (sinSesion) {
      prompt = armar(sinSesion.plantillaNombre, sinSesion.valores);
      ({ imagenes } = imagenesDelAgente(t, tipo, sinSesion.imagenesExtra || []));
    } else {
      prompt = armar(plantillaNombre, valores);
    }
  }
  // Un corte de conexión o una sobrecarga de la API no es un fallo del trabajo: se reintenta solo. Lo que el
  // agente ya editó sigue en la carpeta y el siguiente intento lo completa.
  for (let intento = 0; ; intento++) {
    const inicio = Date.now();
    const nuevaSesion = claveSesion && !continuarId ? crypto.randomUUID() : null;
    r = await ejecutarAgente({
      proyecto: t.proyecto,
      cwd: ctx.cwd,
      prompt: intento ? `${prompt}\n\n${NOTA_REINTENTO}` : prompt,
      modo,
      esquema,
      imagenes,
      sesion: continuarId ? { id: continuarId, reanudar: true, seguir } : (nuevaSesion ? { id: nuevaSesion } : undefined),
      modelo: config.modelos[tipo] || undefined,
      esfuerzo: esfuerzoDe(t, tipo),
      permitidasExtra: ctx.permitidasExtra,
      skillsIntegradas,
      // Los agentes de solo lectura pueden consultar los repos relacionados, el API, el mapa, el manual del sistema
      // y la memoria del proyecto.
      carpetasLectura: [...new Set([...ctx.relacionados.map((x) => x.dir), ...reposExtra.carpetas(ctx.api), ...(ctx.mapa ? [ctx.mapa.dir] : []), ...(ctx.docs ? [ctx.docs.dir] : []), ...(ctx.memoria ? ctx.memoria.carpetas : [])])],
      carpetasEscritura: editaApi ? reposExtra.carpetasEscritura(ctx.api) : [],
      env: entornoAgente(ctx, editaApi),
      senal,
      alEvento: (ev) => {
        // El aviso de "queda poco límite" llega en cada llamada: se registra una vez por ventana de uso.
        if (ev.tipo === 'limite') {
          const clave = String(ev.hasta || 'sin-hora');
          if (t.avisoLimite === clave) return;
          t.avisoLimite = clave;
          tareas.registrar(t.id, idEtapa, 'aviso', `${ev.texto}${ev.hasta ? `; se reinicia ${horaLocal(ev.hasta)}` : ''}.`);
          return;
        }
        tareas.registrar(t.id, idEtapa, ev.tipo, ev.texto);
      },
    });
    t.costoUsd = Math.round((t.costoUsd + (r.costo || 0)) * 10000) / 10000;
    // Costo y tiempo por tipo de agente, para ver dónde se van los tokens y los minutos.
    t.costoEtapas[tipo] = Math.round(((t.costoEtapas[tipo] || 0) + (r.costo || 0)) * 10000) / 10000;
    t.tiempoEtapas[tipo] = (t.tiempoEtapas[tipo] || 0) + Math.round((Date.now() - inicio) / 1000);
    // Tokens por agente: cuánto se va en leer (código, prompt) y cuánto en escribir (código, razonamiento, respuestas).
    if (r.uso) {
      const acumulado = t.tokensEtapas[tipo] || { entrada: 0, cacheEscritura: 0, cacheLectura: 0, salida: 0 };
      for (const clave of Object.keys(acumulado)) acumulado[clave] += r.uso[clave] || 0;
      t.tokensEtapas[tipo] = acumulado;
    }
    // Lo que los permisos bloquearon sirve después para proponer lecciones (agrupado: "php -r", "Read").
    for (const d of r.denegaciones || []) {
      const intentado = normalizarIntento(d);
      if (intentado && !t.denegaciones.includes(intentado) && t.denegaciones.length < 30) t.denegaciones.push(intentado);
    }
    if (r.ok) t.pausasConexion = 0;
    if (r.ok && nuevaSesion) {
      t[claveSesion] = nuevaSesion;
      t.dirSesiones[nuevaSesion] = ctx.cwd;
      if (r.contexto) t.tamanoSesiones[nuevaSesion] = r.contexto;
    } else if (r.ok && claveSesion && continuarId && seguir) {
      // La conversación continuada (y guardada) queda como la de esa clave: el siguiente agente sigue desde ahí.
      t[claveSesion] = continuarId;
      t.dirSesiones[continuarId] = ctx.cwd;
      if (r.contexto) t.tamanoSesiones[continuarId] = r.contexto;
    }
    tareas.guardar(t);
    if (!r.ok && continuarId && !r.cancelado && !r.limiteUso && SIN_SESION.test(String(r.error || ''))) {
      tareas.registrar(t.id, idEtapa, 'info', 'No se pudo continuar la conversación anterior: el agente lee el código de nuevo.');
      continuarId = null;
      if (sinSesion) {
        prompt = armar(sinSesion.plantillaNombre, sinSesion.valores);
        ({ imagenes } = imagenesDelAgente(t, tipo, sinSesion.imagenesExtra || []));
      } else {
        prompt = armar(plantillaNombre, valores);
      }
      intento--; // no cuenta como reintento
      continue;
    }
    if (r.ok || r.cancelado || r.limiteUso || (senal && senal.aborted)) break;
    if (!ERROR_PASAJERO.test(String(r.error || '')) || intento >= ESPERAS_REINTENTO.length) break;
    const espera = ESPERAS_REINTENTO[intento];
    tareas.registrar(t.id, idEtapa, 'aviso', `Error pasajero de Claude (${recortar(String(r.error), 160).replace(/\s+/g, ' ')}). Se reintenta solo en ${espera} s (intento ${intento + 2} de ${ESPERAS_REINTENTO.length + 1}); lo que ya hizo se conserva.`);
    await pausa(espera * 1000, senal);
  }
  if (fotosApi) {
    const c = await reposExtra.registrar(t, ctx, fotosApi, mensajeOtros(t, nombreEtapa(idEtapa).toLowerCase()));
    for (const x of c.tocados) tareas.registrar(t.id, idEtapa, 'info', `Cambios en ${x.nombre} (${reposExtra.PAPELES[x.papel] || 'otro repo'}): ${x.rutas.join(', ')}`);
    if (c.replicados.length) tareas.registrar(t.id, idEtapa, 'info', `Se copió lo mismo a ${c.copia} (el archivo era igual en los dos): ${c.replicados.join(', ')}`);
    if (c.faltantes.length) avisar(t, `En ${c.copia} no se aplicó el cambio de ${c.faltantes.join(', ')} (su versión es distinta). Aplícalo a mano para probar en local o pide un ajuste.`);
    for (const x of c.commits) tareas.registrar(t.id, idEtapa, 'commit', `${x.nombre}: ${x.sha} en ${t.rama}`);
    tareas.guardar(t);
  }
  if (r.cancelado || (senal && senal.aborted)) throw new Cancelado('Cancelada por el usuario.');
  if (r.limiteUso) throw new LimiteUso(r.limiteUso.hasta, r.error);
  if (!r.ok && ERROR_PASAJERO.test(String(r.error || ''))) throw new SinConexion(String(r.error));
  if (!r.ok) throw new ErrorTarea(`El agente de "${nombreEtapa(idEtapa)}" falló: ${r.error}`);
  if (completo) return r;
  return esquema ? r.estructurado : r.texto;
}

// Errores de la API o de la conexión que se arreglan solos al rato (no del trabajo ni del límite de uso).
const ERROR_PASAJERO = /API Error|Connection (closed|error|reset|refused)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|overloaded|Internal server error|Service Unavailable|Bad Gateway|Gateway Time-?out|\b(500|502|503|504|529)\b|terminó sin resultado/i;
const ESPERAS_REINTENTO = [20, 60, 180]; // segundos entre intentos
const NOTA_REINTENTO = '**Aviso:** un intento anterior de este mismo trabajo se cortó por un error de conexión. Puede haber cambios a medias sin commitear en la carpeta: revísalos con `git status` y `git diff` y complétalos en lugar de empezar de cero.';

// Espera que se corta si cancelas la tarea.
function pausa(ms, senal) {
  return new Promise((resolve) => {
    const reloj = setTimeout(resolve, ms);
    if (senal) senal.addEventListener('abort', () => { clearTimeout(reloj); resolve(); }, { once: true });
  });
}

module.exports = { sesionEnEstaCarpeta, sesionLarga, milesDeTokens, agente };
