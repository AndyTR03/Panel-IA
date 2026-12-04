// Cola de tareas y acciones del panel sobre ellas (encolar, pausar, aprobar, ajustes, preguntas, archivar…).
// Lleva cada tarea por sus etapas (analizar, implementar, verificar, cerrar, ajustes) y reparte dónde trabaja: sin
// copia aparte, en la carpeta real del proyecto y una a la vez; con copia, cada tarea en su propia copia de trabajo
// (hasta "paralelo" a la vez) y el ajuste de la rama que tienes abierta va en tu carpeta. Todo queda en ramas
// locales: nada se envía a GitLab ni a GitHub.
// Las etapas y sus piezas están en lib/orquestador/ (mapa de archivos en docs/TECNICO.md).
const { config } = require('./config');
const { ejecutar, recortar, slug, ErrorHttp } = require('./util');
const proyectos = require('./proyectos');
const git = require('./git');
const issues = require('./issues');
const tareas = require('./tareas');
const lecciones = require('./lecciones');
const adjuntos = require('./adjuntos');
const reposExtra = require('./repos-extra');
const { notificar } = require('./avisos');
const { ErrorTarea, Cancelado, SinConexion, LimiteUso } = require('./orquestador/errores');
const { PREFIJO_PETICION, asuntoIssue, asuntoOtros } = require('./orquestador/formato-commit');
const { planMarkdown } = require('./orquestador/markdown');
const {
  activos, claveCarpeta, clavePuesto, puestos, ocupado, tareasActivas, tareaActiva, tareaCarpeta, carpetaOcupada,
  fusionEnCurso, activoDe, enCopia, lugarOcupado, usaCopia, vaEnTuCarpeta, ramasEnUso, puestoLibre,
} = require('./orquestador/puestos');
const { horaLocal, ahora, urlLocal, urlPanel, avisar, obtenerTarea } = require('./orquestador/comun');
const { prepararContexto } = require('./orquestador/contexto');
const {
  contextoTarea, textoAntecedentes, imagenesDelAgente, asegurarImagenesIssue, textoHerramientas, historialAjustes,
  imagenesRondaAnterior, preguntasRecientes,
} = require('./orquestador/prompts');
const { asegurarCopia } = require('./orquestador/copias');
const { sesionEnEstaCarpeta, agente } = require('./orquestador/agente');
const { descartarCompilados } = require('./orquestador/ramas');
const { faseAnalisis } = require('./orquestador/fase-analisis');
const { quitarArchivosNuevos, pendientesDeRonda } = require('./orquestador/calidad');
const { restaurar } = require('./orquestador/cierre');
const { faseImplementacion } = require('./orquestador/fase-implementacion');
const { faseComentarios } = require('./orquestador/fase-comentarios');
const { guiaDisenoAutomatica, generarGuiaDiseno } = require('./orquestador/guia-diseno');
const { ponerAlDia, fusionar, deshacerFusion, quitarCambiosApi } = require('./orquestador/fusion');
const preparar = require('./preparar');

// Claude no responde: cada cuánto se reintenta y cuántas veces antes de dar la tarea por fallida.
const PAUSA_CONEXION = 10 * 60 * 1000;
const MAX_PAUSAS_CONEXION = 6; // unas dos horas intentando antes de darla por fallida

let deteniendo = false;
let pausaHasta = 0; // mientras dure el límite de uso no arranca ninguna tarea (todas usan la misma suscripción)
const MARGEN_REINICIO = 90 * 1000;

const ESTADOS_ACTIVOS = [...tareas.ACTIVOS, 'esperando_aprobacion', 'pausada'];

// ---------- Cola ----------

function avisoWindows(t, tipo) {
  const issue = `${t.issue.iid ? `#${t.issue.iid} ` : ''}${t.issue.titulo}`;
  const propuestas = lecciones.listar(t.proyecto).filter((l) => lecciones.porRevisar(l) && t.leccionesPropuestas.includes(l.id)).length;
  const extra = propuestas ? ` · aprendió ${propuestas} lección(es)` : '';
  const ref = t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo;
  const mensajes = {
    plan: { titulo: `Plan listo para revisar · ${t.proyecto}`, mensaje: issue },
    lista: {
      titulo: `Listo para probar: ${ref} · ${t.proyecto}`,
      mensaje: `Rama ${t.rama}${t.avisos.length ? ' (con avisos)' : ''}. Clic para abrir el panel y pulsar Probar.${extra}`,
    },
    comentarios: {
      titulo: `Ajuste listo: ${ref} · ${t.proyecto}`,
      mensaje: `${(t.resumenesAjuste[t.rondasComentarios] || {}).texto || `${t.comentarios.filter((c) => c.ronda === t.rondasComentarios && c.estado === 'aplicado').length} cambio(s) aplicado(s).`}`.slice(0, 220) + ` Pruébala de nuevo.${extra}`,
    },
    fallo: { titulo: `La tarea no pudo terminar · ${t.proyecto}`, mensaje: `${issue}: ${String(t.error).slice(0, 140)}` },
    pausa: {
      titulo: `Límite de uso de Claude alcanzado · ${t.proyecto}`,
      mensaje: `${issue}: se reanudará sola ${t.reanudarDesde ? horaLocal(new Date(t.reanudarDesde).getTime()) : 'más tarde'}, desde donde quedó.`,
    },
    sinConexion: {
      titulo: `Sin conexión con Claude · ${t.proyecto}`,
      mensaje: `${issue}: se reintentará sola ${t.reanudarDesde ? horaLocal(new Date(t.reanudarDesde).getTime()) : 'más tarde'}, desde donde quedó.`,
    },
  };
  notificar({ ...mensajes[tipo], url: urlPanel(t) });
}

async function correr(t, enCarpeta = false, puesto = 1) {
  const controlador = new AbortController();
  const activo = { id: t.id, controlador, motivo: null };
  const clave = enCarpeta ? claveCarpeta(t.proyecto) : clavePuesto(t.proyecto, puesto);
  activos.set(clave, activo);
  if (!enCarpeta) t.puesto = puesto; // su copia de trabajo (con varias tareas a la vez, cada una tiene la suya)
  t.estado = 'ejecutando';
  t.error = null;
  if (enCarpeta) t.enCarpeta = true; // se guarda: si el panel se cierra a mitad, la restauración sabe dónde quedó
  tareas.guardar(t);
  let ctx = null;
  try {
    if (enCarpeta) tareas.registrar(t.id, 'comentarios', 'info', `Tu carpeta está en ${t.rama}: el ajuste se hace ahí mismo, sin esperar a la copia de trabajo. No edites archivos ni cambies de rama hasta que termine.`);
    else if (usaCopia(t.proyecto)) await asegurarCopia(t, proyectos.obtener(t.proyecto), controlador.signal);
    ctx = prepararContexto(t);
    ctx.senal = controlador.signal; // compilar, pruebas y npm ci se cortan si cancelas o pausas
    for (const mensaje of ctx.avisos) if (!t.avisos.includes(mensaje)) avisar(t, mensaje);
    guiaDisenoAutomatica(t, ctx);
    await asegurarImagenesIssue(t, ctx);
    if (t.fase === 'analisis') {
      await faseAnalisis(t, ctx, controlador.signal);
      t.actualizarContexto = false; // el plan ya se hizo con el código de este proyecto
      if (config.aprobarPlan) {
        t.etapas.aprobar = { estado: 'en_curso', inicio: ahora() };
        t.etapaActual = 'aprobar';
        t.estado = 'esperando_aprobacion';
        tareas.registrar(t.id, 'aprobar', 'etapa', 'Esperando que apruebes el plan');
        avisoWindows(t, 'plan');
        return;
      }
      t.etapas.aprobar = { estado: 'omitida' };
      t.fase = 'implementacion';
    }
    if (t.fase === 'comentarios') {
      await faseComentarios(t, ctx, controlador.signal);
      t.estado = 'completada';
      t.etapaActual = null;
      const resumenAjuste = (t.resumenesAjuste[t.rondasComentarios] || {}).texto;
      tareas.registrar(t.id, 'finalizar', 'fin', `Listo: ajuste aplicado en ${t.rama}.${resumenAjuste ? ` ${resumenAjuste}` : ' Revisa las respuestas y pruébala de nuevo.'}`);
      avisoWindows(t, 'comentarios');
    } else {
      await faseImplementacion(t, ctx, controlador.signal);
      t.estado = 'completada';
      t.etapaActual = null;
      const conApi = reposExtra.tieneCambios(t)
        ? `; también cambió ${reposExtra.conCambios(t).map((x) => (x.rama ? `${x.nombre} (rama ${x.rama})` : `${x.nombre} (sin commit)`)).join(', ')}` : '';
      tareas.registrar(t.id, 'finalizar', 'fin', `Listo para probar: rama ${t.rama} (${t.commits.map((c) => c.mensaje).join(', ') || 'sin commits en el proyecto'})${conApi}. Pulsa "Probar en local".`);
      avisoWindows(t, 'lista');
    }
  } catch (e) {
    const cancelado = e instanceof Cancelado || controlador.signal.aborted;
    const sinConexion = e instanceof SinConexion && (t.pausasConexion || 0) < MAX_PAUSAS_CONEXION;
    if ((e instanceof LimiteUso || sinConexion) && !cancelado) {
      // No es un fallo del trabajo: se pausa (hasta el reinicio del límite, o unos minutos si no hay conexión)
      // y luego continúa sola desde donde quedó.
      let hasta;
      if (sinConexion) {
        t.pausasConexion = (t.pausasConexion || 0) + 1;
        hasta = Date.now() + PAUSA_CONEXION;
        t.error = `No hay conexión con Claude (${recortar(e.message, 160).replace(/\s+/g, ' ')}). Se reintentará sola ${horaLocal(hasta)}, desde donde quedó.`;
      } else {
        hasta = e.hasta ? e.hasta + MARGEN_REINICIO : Date.now() + 30 * 60000;
        t.error = `Se alcanzó el límite de uso de Claude. Se reanudará sola ${horaLocal(hasta)}, desde donde quedó.`;
      }
      t.estado = 'pausada';
      t.pausaUsuario = false;
      t.reanudarDesde = new Date(hasta).toISOString();
      tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', t.error);
      if (ctx) await restaurar(t, ctx).catch((err) => avisar(t, `No se pudo volver a tu rama: ${err.message}`));
      pausarCola(hasta);
      avisoWindows(t, sinConexion ? 'sinConexion' : 'pausa');
    } else if (cancelado && activo.pausa) {
      // Pausada por el usuario: lo hecho queda en la rama (como en un corte) y sigue con "Continuar".
      for (const etapaT of Object.values(t.etapas)) if (etapaT.estado === 'cancelada') etapaT.estado = 'pausada';
      t.estado = 'pausada';
      t.pausaUsuario = true;
      t.pausaEnCola = false;
      t.reanudarDesde = null;
      t.error = `En pausa: lo hecho quedó guardado en la rama.${usaCopia(t.proyecto) ? '' : ' Mientras esté en pausa no arranca otra tarea en este proyecto.'} Pulsa Continuar para seguir desde donde quedó.`;
      tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', 'Pausada por ti.');
      if (ctx) await restaurar(t, ctx).catch((err) => avisar(t, `No se pudo volver a tu rama: ${err.message}`));
    } else {
      t.estado = cancelado ? 'cancelada' : 'fallida';
      t.error = cancelado ? (activo.motivo || 'Cancelada por el usuario.') : e.message;
      if (!(e instanceof ErrorTarea) && !(e instanceof ErrorHttp) && !cancelado) console.error(e);
      tareas.registrar(t.id, t.etapaActual || 'finalizar', 'error', t.error);
      if (ctx) {
        await restaurar(t, ctx).catch((err) => avisar(t, `No se pudo volver a tu rama: ${err.message}`));
      }
      if (!cancelado) avisoWindows(t, 'fallo');
    }
  } finally {
    delete t.enCarpeta;
    tareas.guardar(t);
    activos.delete(clave);
    if (t.estado === 'completada' && t.fase === 'comentarios') prepararDeNuevo(t);
    setImmediate(programar);
  }
}

// Si estabas probando la rama del ajuste, se vuelve a preparar sola con lo nuevo (migraciones, pantallas...).
function prepararDeNuevo(t) {
  if (!preparar.estado(t.proyecto)) return; // nunca la probaste desde el panel
  try {
    const p = proyectos.obtener(t.proyecto);
    if (p.rama !== t.rama) return;
    preparar.iniciar(p, { rama: t.rama, tareaId: t.id });
    tareas.registrar(t.id, 'finalizar', 'info', 'Preparando la rama para probar de nuevo (dependencias, base de datos y pantallas)…');
  } catch (e) {
    tareas.registrar(t.id, 'finalizar', 'aviso', `No se pudo preparar la rama para probar: ${e.message} Pulsa "Probar en local".`);
  }
}

// La pausaste en la cola, antes de que arrancara. Las guardadas antes de existir la marca: ninguna etapa empezó.
const pausadaEnCola = (t) => Boolean(t.pausaEnCola) || Object.values(t.etapas).every((e) => e.estado === 'pendiente');

function programar() {
  if (deteniendo || Date.now() < pausaHasta) return;
  const todas = tareas.listar();
  // Sin copia aparte, una tarea que pausaste mientras trabajaba aparta su proyecto: pausaste para usar la carpeta
  // y otra tarea no debe cambiarla. Con copia tu carpeta ya está libre, así que sigue la siguiente de la cola.
  // No apartan nada las que pausaste en la cola (nunca tomaron la carpeta: la cola sigue con las demás) ni las
  // que esperan actualizar el contexto (nunca usaron la carpeta de este proyecto).
  const pausadas = new Map(todas.filter((t) => t.estado === 'pausada' && t.pausaUsuario && !pausadaEnCola(t) && !t.actualizarContexto && !usaCopia(t.proyecto)).map((t) => [t.proyecto, t]));
  // Primero las que adelantaste (la última que adelantaste va primero); después, la más antigua.
  const enCola = todas.filter((t) => t.estado === 'en_cola')
    .sort((a, b) => (b.prioridad || 0) - (a.prioridad || 0) || a.creada.localeCompare(b.creada));
  const ramaCarpeta = new Map(proyectos.listar().map((p) => [p.nombre, p.rama]));
  for (const t of enCola) {
    if (activoDe(t)) continue; // se está fusionando: su rama está en tu carpeta
    const pausada = pausadas.get(t.proyecto);
    if (pausada) {
      if (t.esperaPorPausa !== pausada.id) {
        t.esperaPorPausa = pausada.id;
        tareas.registrar(t.id, t.etapaActual || 'investigar', 'aviso', `Espera: pausaste ${pausada.issue.iid ? `#${pausada.issue.iid}` : `"${pausada.issue.titulo}"`} en este proyecto. Continúala o cancélala y esta arranca.`);
        tareas.guardar(t);
      }
      continue;
    }
    // No cuenta para MAX_TAREAS_PARALELO: es el ajuste que esperas para seguir probando.
    if (vaEnTuCarpeta(t, ramaCarpeta.get(t.proyecto))) {
      if (!activos.has(claveCarpeta(t.proyecto))) correr(t, true);
      continue;
    }
    if (enCopia() >= config.maxParalelo) continue;
    const puesto = puestoLibre(t);
    if (puesto) correr(t, false, puesto);
  }
}

// Detiene la tarea para usar la carpeta del proyecto un momento (probar otra rama) y seguir después sin
// perder nada: guarda lo hecho en su rama, devuelve el proyecto a tu rama y espera a que pulses Continuar.
function pausar(id) {
  const t = obtenerTarea(id);
  const activo = activoDe(t);
  if (activo) {
    tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', 'Pausando: se guarda lo hecho y el proyecto vuelve a tu rama…');
    activo.pausa = true;
    activo.motivo = 'Pausada por ti.';
    activo.controlador.abort();
    return { ok: true };
  }
  if (t.estado !== 'en_cola') throw new ErrorHttp(400, 'Solo se puede pausar una tarea que está trabajando o en cola.');
  t.estado = 'pausada';
  t.pausaUsuario = true;
  t.pausaEnCola = true;
  t.reanudarDesde = null;
  t.error = 'En pausa antes de empezar: las demás tareas de la cola siguen. Pulsa Continuar cuando quieras que arranque.';
  tareas.registrar(t.id, t.etapaActual || 'investigar', 'aviso', 'Pausada por ti (todavía no había empezado).');
  tareas.guardar(t);
  setImmediate(programar);
  return { ok: true };
}

function priorizar(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'en_cola') throw new ErrorHttp(400, 'Solo se puede adelantar una tarea en cola.');
  t.prioridad = Date.now();
  tareas.registrar(t.id, t.etapaActual || 'investigar', 'info', 'La pasaste al frente de la cola.');
  tareas.guardar(t);
  setImmediate(programar);
  return { ok: true };
}

// ---------- Pausas por límite de uso y continuación ----------

function pausarCola(hasta) {
  if (hasta <= pausaHasta) return;
  pausaHasta = hasta;
  tareas.bus.emit('evento', { tipo: 'pausa', hasta: new Date(pausaHasta).toISOString() });
}

const estadoPausa = () => (pausaHasta > Date.now() ? new Date(pausaHasta).toISOString() : null);

// Deja la tarea lista para seguir desde donde quedó, sin repetir lo que ya estaba hecho.
function prepararReanudacion(t) {
  // Primero se mira dónde se cortó (antes de limpiar el estado de las etapas).
  const planListo = Boolean(t.plan) && t.etapas.planificar.estado === 'ok';
  const cortadaCorrigiendo = t.etapas.revisar.estado === 'error' && t.etapas.verificar.estado === 'ok';
  if (!t.correccionPendiente && cortadaCorrigiendo && t.revisiones.length && t.verificaciones.length) {
    // Tareas guardadas por versiones anteriores del panel, que no anotaban la corrección pendiente.
    const revision = t.revisiones[t.revisiones.length - 1];
    const qa = t.verificaciones[t.verificaciones.length - 1];
    const { texto } = pendientesDeRonda(t, revision, qa);
    if (texto) t.correccionPendiente = { etiqueta: revision.etiqueta || 'Ronda anterior', pendientes: texto };
  }
  for (const e of Object.values(t.etapas)) {
    if (['en_curso', 'error', 'cancelada', 'pausada'].includes(e.estado)) e.estado = 'pendiente';
  }
  t.error = null;
  t.reanudarDesde = null;
  t.pausaUsuario = false;
  t.pausaEnCola = false;
  t.etapaActual = null;
  t.reanudaciones += 1;
  if (!planListo) {
    t.fase = 'analisis'; // la investigación, si ya existía, se reutiliza
  } else if (t.fase === 'analisis') {
    if (config.aprobarPlan && t.etapas.aprobar.estado !== 'ok') {
      // El plan ya estaba hecho: se vuelve a esperar tu aprobación sin gastar en agentes.
      t.etapas.aprobar = { estado: 'en_curso', inicio: ahora() };
      t.etapaActual = 'aprobar';
      t.estado = 'esperando_aprobacion';
      return;
    }
    t.fase = 'implementacion';
  }
  t.estado = 'en_cola';
}

function revisarPausas() {
  const ahoraMs = Date.now();
  if (pausaHasta && ahoraMs >= pausaHasta) {
    pausaHasta = 0;
    tareas.bus.emit('evento', { tipo: 'pausa', hasta: null });
  }
  for (const t of tareas.listar()) {
    if (t.estado !== 'pausada' || !t.reanudarDesde || new Date(t.reanudarDesde).getTime() > ahoraMs) continue;
    tareas.registrar(t.id, t.etapaActual || 'finalizar', 'info', 'Se reinició el límite de uso: la tarea continúa desde donde quedó.');
    prepararReanudacion(t);
    tareas.guardar(t);
  }
  programar();
}

// Al arrancar el panel: respeta las pausas pendientes y revisa cada 30 s si ya se puede continuar.
function iniciar() {
  for (const t of tareas.listar()) {
    if (t.estado === 'pausada' && t.reanudarDesde) pausarCola(new Date(t.reanudarDesde).getTime());
  }
  setInterval(revisarPausas, 30000).unref();
  revisarPausas();
}

async function continuar(id) {
  const t = obtenerTarea(id);
  if (['en_cola', 'ejecutando', 'esperando_aprobacion'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea ya está activa.');
  if (['completada', 'fusionada'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea ya terminó. Para cambiar algo usa "Pedir ajuste".');
  if (t.estado === 'interrumpida') {
    // El panel se cerró a mitad: primero se guarda lo hecho y el proyecto vuelve a tu rama.
    if (lugarOcupado(t)) throw new ErrorHttp(409, 'Hay otra tarea trabajando en su copia o en tu carpeta. Espera a que termine.');
    await restaurarTrasCorte(t);
  }
  if (t.estado === 'pausada' && pausaHasta && !t.pausaUsuario) {
    // Decidiste no esperar el reinicio: si el límite sigue activo, la tarea se volverá a pausar.
    pausaHasta = 0;
    tareas.bus.emit('evento', { tipo: 'pausa', hasta: null });
  }
  tareas.registrar(t.id, t.etapaActual || 'finalizar', 'info', t.actualizarContexto
    ? `Actualizando el contexto: la IA vuelve a analizar el pedido en ${t.proyecto}, con lo hecho en ${t.migrada ? t.migrada.desde : 'el proyecto anterior'} como referencia.`
    : 'Continuando desde donde quedó.');
  prepararReanudacion(t);
  tareas.guardar(t);
  setImmediate(programar);
}

// ---------- Acciones que llegan desde la página ----------

// Capturas enviadas por la página ("data:image/...;base64,..."): se validan todas antes de crear nada.
function leerCapturas(lista) {
  const buffers = (Array.isArray(lista) ? lista : []).map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  return buffers;
}

// notas: { [iid]: { texto, imagenes } } con información adicional que agregaste a cada issue al elegirlo.
// excluir: tareas que no cuentan como trabajo anterior del issue (la que se está repitiendo).
// Rama de la que parten las tareas si no eliges otra: master (o main), nunca la rama en que esté tu carpeta.
async function ramaPrincipal(dir) {
  return (await git.existeRama(dir, 'master')) ? 'master' : 'main';
}

async function encolar({ proyecto: nombre, ramaBase, iids = [], manual, notas = {}, excluir = [] }) {
  const p = proyectos.obtener(nombre);
  const base = ramaBase || await ramaPrincipal(p.dir);
  if (base === 'HEAD' || !(await git.existeRama(p.dir, base))) {
    throw new ErrorHttp(400, `La rama base "${base}" no existe en ${nombre}.`);
  }
  const activasPorIssue = new Set(tareas.listar({ proyecto: nombre })
    .filter((t) => ESTADOS_ACTIVOS.includes(t.estado) && t.issue.iid)
    .map((t) => t.issue.iid));
  const creadas = [];
  const omitidas = [];
  // Las notas se validan antes de crear tareas, para no dejar una a medias si una captura no sirve.
  const notasPorIssue = new Map(iids.map((iid) => {
    const n = (notas && notas[iid]) || {};
    return [Number(iid), { texto: String(n.texto || '').trim(), capturas: leerCapturas(n.imagenes) }];
  }));
  for (const iid of iids) {
    if (activasPorIssue.has(Number(iid))) {
      omitidas.push(`#${iid} ya tiene una tarea en curso`);
      continue;
    }
    const issue = await issues.obtenerIssue(p.remotoIssues, iid);
    const nota = notasPorIssue.get(Number(iid));
    if (nota.texto) issue.notaUsuario = nota.texto;
    const t = tareas.crear({ proyecto: nombre, origen: p.remotoIssues.tipo, issue, ramaBase: base, rama: `ia/${issue.iid}-${slug(issue.titulo)}` });
    if (nota.capturas.length) {
      t.imagenesNota = nota.capturas.map((b, n) => ({ archivo: adjuntos.guardar(t.id, `nota-${n + 1}`, b), nombre: `captura ${n + 1}` }));
    }
    t.antecedentes = await antecedentesDe(p, issue.iid, [...excluir, t.id]);
    if (t.antecedentes.length) {
      tareas.registrar(t.id, 'investigar', 'info', `Este issue ya se trabajó en ${t.antecedentes.length} tarea(s) anterior(es): la IA parte de lo que se hizo.`);
    }
    tareas.guardar(t);
    creadas.push(t);
  }
  if (manual && String(manual.titulo || '').trim()) {
    // Las capturas se validan antes de crear la tarea.
    const capturas = (Array.isArray(manual.imagenes) ? manual.imagenes : [])
      .map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
    if (capturas.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
    const issue = {
      iid: null,
      titulo: manual.titulo.trim(),
      descripcion: String(manual.descripcion || '').trim(),
      // "feature" o "fix" si lo elegiste; si no, lo decide el análisis según lo que haya que hacer.
      tipoCommit: PREFIJO_PETICION[manual.tipo] ? manual.tipo : null,
      etiquetas: [],
      url: null,
      comentarios: [],
    };
    const t = tareas.crear({ proyecto: nombre, origen: 'manual', issue, ramaBase: base, rama: `ia/${issue.tipoCommit || 'peticion'}-${slug(issue.titulo)}` });
    if (capturas.length) {
      t.imagenesIssue = capturas.map((b, n) => ({ archivo: adjuntos.guardar(t.id, `peticion-${n + 1}`, b), nombre: `captura ${n + 1} de la petición`, url: null }));
      tareas.guardar(t);
    }
    creadas.push(t);
  }
  setImmediate(programar);
  return { creadas: creadas.map(tareas.resumen), omitidas };
}

function aprobar(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'esperando_aprobacion') throw new ErrorHttp(400, 'La tarea no está esperando aprobación.');
  t.etapas.aprobar = { ...t.etapas.aprobar, estado: 'ok', fin: ahora() };
  t.fase = 'implementacion';
  t.estado = 'en_cola';
  t.etapaActual = null;
  tareas.registrar(t.id, 'aprobar', 'info', 'Plan aprobado.');
  tareas.guardar(t);
  setImmediate(programar);
}

function replanificar(id, comentario) {
  const t = obtenerTarea(id);
  if (t.estado !== 'esperando_aprobacion') throw new ErrorHttp(400, 'Solo se puede pedir cambios a un plan que espera aprobación.');
  if (!String(comentario || '').trim()) throw new ErrorHttp(400, 'Escribe qué quieres cambiar del plan.');
  t.comentarioPlan = String(comentario).trim();
  t.historialPlan.push(t.comentarioPlan);
  t.etapas.planificar = { estado: 'pendiente' };
  t.etapas.aprobar = { estado: 'pendiente' };
  t.fase = 'analisis';
  t.estado = 'en_cola';
  t.etapaActual = null;
  tareas.registrar(t.id, 'aprobar', 'info', `Pediste cambios al plan: ${t.comentarioPlan}`);
  tareas.guardar(t);
  setImmediate(programar);
}

function cancelar(id) {
  const t = obtenerTarea(id);
  const activo = activoDe(t);
  if (activo) {
    tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', 'Cancelando…');
    activo.motivo = 'Cancelada por el usuario.';
    activo.controlador.abort();
    return;
  }
  if (!['en_cola', 'esperando_aprobacion', 'pausada'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea no está activa.');
  for (const e of Object.values(t.etapas)) if (e.estado === 'en_curso' || e.estado === 'pausada') e.estado = 'cancelada';
  t.estado = 'cancelada';
  t.pausaUsuario = false;
  t.pausaEnCola = false;
  t.error = 'Cancelada por el usuario.';
  t.etapaActual = null;
  tareas.guardar(t);
}

// Empieza de cero con una tarea nueva que REEMPLAZA a esta (no quedan dos iguales en la lista). La rama
// vieja se borra, salvo que el proyecto esté en ella; los cambios en otros repos pasan a la tarea nueva.
async function reintentar(id) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'La tarea todavía está activa.');
  if (t.fusion) throw new ErrorHttp(400, 'Esta tarea ya está fusionada: para cambiar algo crea una tarea nueva del issue o deshaz la fusión.');
  const p = proyectos.obtener(t.proyecto);
  // Si la rama vieja sigue en uso (por ejemplo, la estabas probando), no se puede borrar ni reemplazar.
  if (t.ramaCreada && (await git.ramaActual(p.dir)) === t.rama) {
    throw new ErrorHttp(409, `El proyecto está en ${t.rama}. Vuelve a tu rama (botón "Volver a…") y repite.`);
  }
  const abiertas = await reposExtra.ramasAbiertas(t);
  if (abiertas.length) {
    throw new ErrorHttp(409, `${abiertas.join(', ')} está en ${t.rama}. Vuelve a tu rama ahí (botón "Volver a…") y repite.`);
  }
  // La nueva tarea conserva lo que agregaste (texto y capturas).
  const comoDataUrl = (archivo) => {
    try {
      const { contenido, tipo } = adjuntos.leer(t.id, archivo);
      return `data:${tipo};base64,${contenido.toString('base64')}`;
    } catch { return null; }
  };
  let r;
  if (t.origen !== 'manual') {
    const imagenes = (t.imagenesNota || []).map((img) => comoDataUrl(img.archivo)).filter(Boolean);
    r = await encolar({ proyecto: t.proyecto, iids: [t.issue.iid], notas: { [t.issue.iid]: { texto: t.issue.notaUsuario || '', imagenes } }, excluir: [t.id] });
  } else {
    const imagenes = (t.imagenesIssue || []).map((img) => comoDataUrl(img.archivo)).filter(Boolean);
    r = await encolar({ proyecto: t.proyecto, manual: { titulo: t.issue.titulo, descripcion: t.issue.descripcion, tipo: t.issue.tipoCommit || '', imagenes } });
  }
  const nueva = r.creadas[0] && obtenerTarea(r.creadas[0].id);
  if (nueva) {
    // La rama vieja se borra recién ahora (si algo fallaba antes, no se perdía nada). La nueva crea la suya
    // después del análisis, así que usa el mismo nombre.
    let ramaBorrada = false;
    if (t.ramaCreada && await git.existeRama(p.dir, t.rama)) {
      await git.eliminarRama(p.dir, t.rama);
      ramaBorrada = true;
    }
    // En otros repos (API, documentación) también empieza de cero: sus ramas se borran. Lo que una versión
    // anterior del panel dejó sin commit en sus carpetas sigue siendo de esta tarea y pasa a la nueva.
    const otrasBorradas = await reposExtra.borrarRamas(t, true).catch(() => []);
    const legado = reposExtra.conCambios(t).filter((x) => !x.rama);
    if (legado.length) {
      nueva.api = { repos: legado };
      reposExtra.moverRespaldos(t.id, nueva.id);
      tareas.guardar(nueva);
    }
    // Si venía de otro proyecto, la nueva conserva esa referencia y vuelve a actualizar el contexto.
    if (t.migrada) {
      nueva.migrada = t.migrada;
      nueva.actualizarContexto = true;
      nueva.antecedentes = [...nueva.antecedentes, ...t.antecedentes.filter((a) => a.repo)];
      tareas.guardar(nueva);
    }
    const borradas = [...(ramaBorrada ? [t.rama] : []), ...otrasBorradas.map((n) => `${t.rama} de ${n}`)];
    tareas.registrar(nueva.id, 'investigar', 'info', `Reemplaza a una tarea anterior que se repitió desde cero${borradas.length ? ` (se borró: ${borradas.join(', ')})` : ''}.`);
    tareas.eliminar(t.id);
    adjuntos.eliminarDeTarea(t.id);
    reposExtra.eliminarRespaldos(t.id);
  }
  return { ...r, reemplazada: nueva ? t.id : null };
}

// El panel se cerró con la IA trabajando en la rama.
async function restaurarTrasCorte(t) {
  await restaurar(t, { ...prepararContexto(t), enRama: true });
  delete t.enCarpeta;
}

async function restaurarInterrumpida(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'interrumpida') throw new ErrorHttp(400, 'Solo se restauran tareas interrumpidas.');
  if (lugarOcupado(t)) throw new ErrorHttp(409, 'Hay otra tarea trabajando en su copia o en tu carpeta. Espera a que termine.');
  await restaurarTrasCorte(t);
  t.estado = 'cancelada';
  t.error = t.ramaCreada
    ? `Se interrumpió al cerrarse el panel. El proyecto volvió a tu rama; lo que alcanzó a hacer quedó en ${t.rama}.`
    : 'Se interrumpió al cerrarse el panel. El proyecto volvió a tu rama.';
  tareas.guardar(t);
}

function eliminar(id) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'Cancela la tarea antes de borrarla.');
  tareas.eliminar(id);
  adjuntos.eliminarDeTarea(id);
  reposExtra.eliminarRespaldos(id);
}

// Borra la rama de la tarea si todo lo que tiene ya está en su rama base (no se pierde nada) y el proyecto no
// está en ella. Devuelve true si la borró.
async function borrarRamaSiYaEstaEnBase(t) {
  if (!t.ramaCreada || t.fusion) return false;
  const dir = proyectos.obtener(t.proyecto).dir;
  if (!(await git.existeRama(dir, t.rama))) {
    t.ramaCreada = false;
    return false;
  }
  if ((await git.ramaActual(dir)) === t.rama) return false;
  if (!(await git.existeRama(dir, t.ramaBase)) || !(await git.esAncestro(dir, t.rama, t.ramaBase))) return false;
  await git.eliminarRama(dir, t.rama);
  t.ramaCreada = false;
  return true;
}

// Ya no la necesitas en la lista (la fusionaste a mano, la descartaste…): pasa a "Terminadas".
async function archivar(id) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado) || t.estado === 'interrumpida') throw new ErrorHttp(400, 'Primero detén o restaura la tarea.');
  t.archivada = ahora();
  const ramaBorrada = await borrarRamaSiYaEstaEnBase(t).catch(() => false);
  // En los otros repos también se borra si ya está entera en su rama base.
  const otrasBorradas = await reposExtra.borrarRamas(t).catch(() => []);
  tareas.registrar(t.id, 'finalizar', 'info', `${ramaBorrada
    ? `Marcada como terminada. La rama ${t.rama} se borró porque ya está en ${t.ramaBase}.`
    : `Marcada como terminada.${t.ramaCreada ? ` La rama ${t.rama} se conserva porque tiene cambios que no están en ${t.ramaBase} (puedes borrarla en Ramas IA).` : ''}`}${otrasBorradas.length ? ` También se borró en ${otrasBorradas.join(', ')}.` : ''}`);
  tareas.guardar(t);
  return { ramaBorrada };
}

function desarchivar(id) {
  const t = obtenerTarea(id);
  t.archivada = null;
  tareas.registrar(t.id, 'finalizar', 'info', 'Volvió a la lista de tareas.');
  tareas.guardar(t);
  return { ok: true };
}

// Ramas ia/ cuyo contenido ya está entero en su rama base (fusionadas): se pueden borrar sin perder nada.
async function ramasYaFusionadas(nombre) {
  const p = proyectos.obtener(nombre);
  const actual = await git.ramaActual(p.dir);
  const deTareas = new Map(tareas.listar({ proyecto: nombre }).map((t) => [t.rama, t]));
  const lista = [];
  for (const r of await git.ramasIa(p.dir)) {
    if (r.rama === actual) continue;
    const t = deTareas.get(r.rama);
    const base = t && await git.existeRama(p.dir, t.ramaBase) ? t.ramaBase : (await git.existeRama(p.dir, 'master') ? 'master' : 'main');
    if (await git.esAncestro(p.dir, r.rama, base)) lista.push({ rama: r.rama, base, tarea: t || null });
  }
  return lista;
}

async function limpiarRamasFusionadas(nombre) {
  const p = proyectos.obtener(nombre);
  if (ocupado(nombre)) throw new ErrorHttp(409, 'La IA está trabajando en este proyecto. Espera a que termine.');
  const borradas = [];
  for (const r of await ramasYaFusionadas(nombre)) {
    await git.eliminarRama(p.dir, r.rama);
    borradas.push(r.rama);
    if (r.tarea) {
      r.tarea.ramaCreada = false;
      tareas.registrar(r.tarea.id, 'finalizar', 'info', `La rama ${r.rama} se borró porque ya está en ${r.base}.`);
      tareas.guardar(r.tarea);
    }
  }
  return { borradas };
}

// Lo que ya se hizo antes en el mismo issue (otra tarea): si se pide de nuevo, casi siempre es un ajuste o algo
// más sobre eso, y la IA debe partir de ahí en vez de empezar de cero.
async function antecedentesDe(p, iid, excluir = []) {
  const previas = tareas.listar({ proyecto: p.nombre })
    .filter((t) => t.issue.iid === iid && !excluir.includes(t.id) && (t.fusion || t.commits.length || t.plan))
    .reverse(); // de la más antigua a la más reciente
  const lista = [];
  for (const t of previas.slice(-3)) {
    let archivos = [];
    try {
      if (t.fusion && t.fusion.commit) {
        const r = await ejecutar('git', ['-c', 'core.quotepath=off', 'diff-tree', '--no-commit-id', '--name-only', '-r', t.fusion.commit], { cwd: p.dir });
        archivos = r.stdout.split('\n').map((x) => x.trim()).filter(Boolean);
      } else if (t.ramaCreada && await git.existeRama(p.dir, t.rama)) {
        archivos = (await git.archivosCambiados(p.dir, t.ramaBase, t.rama)).map((x) => x.ruta);
      }
    } catch { /* sin git o sin la rama */ }
    lista.push({
      id: t.id,
      fecha: t.creada,
      estado: t.estado,
      rama: t.ramaCreada ? t.rama : null,
      commit: t.fusion ? t.fusion.corto : null,
      base: t.fusion ? t.fusion.base : t.ramaBase,
      asunto: t.fusion ? t.fusion.asunto : (t.commits[0] ? t.commits[0].mensaje : ''),
      resumen: t.plan ? t.plan.resumen : '',
      ajustes: t.comentarios.filter((c) => c.estado === 'aplicado').slice(-8).map((c) => ({ pedido: c.texto, hecho: c.respuesta })),
      archivos: archivos.filter((a) => !/^public\/(js|css)\/|mix-manifest\.json$/.test(a)).slice(0, 40),
    });
  }
  return lista;
}

// Cambia la rama de la que parte una tarea que todavía no creó su rama, y la vuelve a analizar desde ahí
// (lo analizado contra la rama anterior no sirve). Conserva el issue, tus notas y tus capturas.
async function cambiarRamaBase(id, rama) {
  const t = obtenerTarea(id);
  // En cola todavía no hizo nada: se puede cambiar sin cancelarla.
  if (activoDe(t) || (ESTADOS_ACTIVOS.includes(t.estado) && t.estado !== 'en_cola')) throw new ErrorHttp(400, 'Espera a que la tarea termine o cancélala.');
  if (t.ramaCreada) throw new ErrorHttp(400, `La tarea ya trabajó en ${t.rama}: para partir de otra rama usa "Repetir".`);
  const nueva = String(rama || '').trim();
  const p = proyectos.obtener(t.proyecto);
  if (!nueva || nueva.startsWith('ia/') || !(await git.existeRama(p.dir, nueva))) throw new ErrorHttp(400, `La rama "${nueva}" no existe en ${t.proyecto}.`);
  const anterior = t.ramaBase;
  t.ramaBase = nueva;
  t.investigacion = null;
  t.plan = null;
  t.pasos = [];
  t.sesionAnalisis = null;
  t.sesionAjustes = null;
  for (const e of Object.keys(t.etapas)) t.etapas[e] = { estado: 'pendiente' };
  t.fase = 'analisis';
  t.estado = 'en_cola';
  t.error = null;
  t.etapaActual = null;
  tareas.registrar(t.id, 'investigar', 'info', `Rama base cambiada de ${anterior} a ${nueva}: se vuelve a analizar desde ahí.`);
  tareas.guardar(t);
  setImmediate(programar);
  return { ramaBase: nueva };
}

function exigirRevisable(t) {
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'Espera a que la tarea termine.');
  if (activoDe(t)) throw new ErrorHttp(409, 'Se está fusionando esta tarea. Espera a que termine.');
  if (!t.ramaCreada || !t.plan) throw new ErrorHttp(400, 'Esta tarea no tiene una rama que revisar.');
}

function agregarComentario(id, textoComentario) {
  const t = obtenerTarea(id);
  exigirRevisable(t);
  const limpio = String(textoComentario || '').trim();
  if (!limpio) throw new ErrorHttp(400, 'Escribe el comentario.');
  const siguiente = t.comentarios.reduce((max, c) => Math.max(max, Number(String(c.id).slice(1)) || 0), 0) + 1;
  const comentario = { id: `c${siguiente}`, texto: limpio, estado: 'pendiente', respuesta: null, ronda: null, fecha: ahora() };
  t.comentarios.push(comentario);
  tareas.guardar(t);
  return comentario;
}

function quitarComentario(id, idComentario) {
  const t = obtenerTarea(id);
  const c = t.comentarios.find((x) => x.id === idComentario);
  if (!c) throw new ErrorHttp(404, 'El comentario no existe.');
  if (c.estado !== 'pendiente') throw new ErrorHttp(400, 'Solo se pueden quitar comentarios que la IA aún no atendió.');
  t.comentarios = t.comentarios.filter((x) => x.id !== idComentario);
  tareas.guardar(t);
}

function atenderComentarios(id) {
  const t = obtenerTarea(id);
  exigirRevisable(t);
  if (!t.comentarios.some((c) => c.estado === 'pendiente')) throw new ErrorHttp(400, 'No hay comentarios pendientes.');
  for (const etapaId of ['comentarios', 'probar', 'revisar', 'verificar', 'guia', 'lecciones', 'finalizar']) {
    t.etapas[etapaId] = { estado: 'pendiente' };
  }
  t.fase = 'comentarios';
  t.estado = 'en_cola';
  t.error = null;
  t.etapaActual = null;
  tareas.registrar(t.id, 'comentarios', 'info', 'Comentarios enviados a la IA.');
  tareas.guardar(t);
  setImmediate(programar);
}

// "Pedir ajuste": lo que está mal o falta (con capturas, si quieres) y la IA lo corrige de inmediato en la
// misma rama. Sin límite de rondas ni de texto.
function pedirAjuste(id, texto, imagenes = []) {
  const t = obtenerTarea(id);
  if (t.estado === 'fusionada') {
    throw new ErrorHttp(400, `Ya está fusionada en ${t.fusion.base}. Pulsa "Deshacer fusión" para poder ajustarla.`);
  }
  exigirRevisable(t);
  const limpio = String(texto || '').trim();
  const lista = Array.isArray(imagenes) ? imagenes : [];
  if (!limpio && !lista.length) throw new ErrorHttp(400, 'Escribe qué está mal o qué falta, o adjunta una captura.');
  // Se validan todas las imágenes antes de guardar nada.
  const buffers = lista.map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  const c = agregarComentario(id, limpio || 'Mira las capturas adjuntas: muestran lo que está mal o lo que falta.');
  c.imagenes = buffers.map((b, n) => adjuntos.guardar(t.id, `${c.id}-${n + 1}`, b));
  tareas.guardar(t);
  atenderComentarios(id);
  return c;
}

// ---------- Preguntas sobre la rama (como una conversación de Claude Code en VS Code) ----------

// Responde leyendo el código de la rama, sin tocar nada. Cada pregunta continúa la misma conversación.
function preguntar(id, texto, imagenes = []) {
  const t = obtenerTarea(id);
  if (!t.ramaCreada && !t.fusion) throw new ErrorHttp(400, 'Esta tarea todavía no tiene una rama sobre la que preguntar.');
  if (t.preguntas.some((p) => p.estado === 'pensando')) throw new ErrorHttp(409, 'Espera la respuesta anterior.');
  const limpio = String(texto || '').trim();
  const lista = Array.isArray(imagenes) ? imagenes : [];
  if (!limpio && !lista.length) throw new ErrorHttp(400, 'Escribe tu pregunta.');
  const buffers = lista.map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  const siguiente = t.preguntas.reduce((max, p) => Math.max(max, Number(String(p.id).slice(1)) || 0), 0) + 1;
  const p = { id: `p${siguiente}`, texto: limpio || 'Mira las capturas adjuntas.', estado: 'pensando', respuesta: null, fecha: ahora() };
  p.imagenes = buffers.map((b, n) => adjuntos.guardar(t.id, `${p.id}-${n + 1}`, b));
  t.preguntas.push(p);
  tareas.registrar(t.id, 'preguntar', 'info', `Pregunta: ${p.texto}`);
  tareas.guardar(t);
  responderPregunta(t, p).catch((e) => console.error(e));
  return p;
}

async function responderPregunta(t, p) {
  try {
    const ctx = prepararContexto(t);
    const rama = t.fusion ? t.fusion.base : t.rama;
    const texto = await agente(t, ctx, 'preguntar', {
      plantillaNombre: 'preguntar',
      guardarSesion: 'sesionPreguntas',
      continuar: t.sesionPreguntas || null,
      seguir: true,
      valores: {
        plan: t.plan ? planMarkdown(t.plan) : '(sin plan)',
        rama,
        cambios_api: await reposExtra.textoCambios(t, 20000),
        pregunta: `${p.texto}${(p.imagenes || []).length ? `\n(Adjuntó ${p.imagenes.length} captura(s); van al final de este mensaje.)` : ''}`,
      },
    });
    p.estado = 'respondida';
    p.respuesta = texto;
  } catch (e) {
    p.estado = 'error';
    p.respuesta = e instanceof LimiteUso
      ? `Se alcanzó el límite de uso de Claude${e.hasta ? `; vuelve a preguntar ${horaLocal(e.hasta)}` : ''}.`
      : `No se pudo responder: ${e.message}`;
  }
  tareas.registrar(t.id, 'preguntar', p.estado === 'respondida' ? 'info' : 'aviso', p.estado === 'respondida' ? 'Pregunta respondida.' : p.respuesta);
  tareas.guardar(t);
}

// Marca como subida una fusión cuando git ya ve el commit en el remoto (después de tu git push).
async function revisarSubida(t) {
  if (t.estado !== 'fusionada' || !t.fusion) return;
  let cambio = false;
  try {
    if (!t.fusion.subida && t.fusion.commit && await git.estaEnRemoto(proyectos.obtener(t.proyecto).dir, t.fusion.commit)) {
      t.fusion.subida = true;
      tareas.registrar(t.id, 'finalizar', 'info', `Subida: ${t.fusion.base} ya tiene el commit en el remoto.`);
      cambio = true;
    }
  } catch { /* el proyecto pudo desaparecer */ }
  for (const f of t.fusion.otros || []) {
    try {
      if (!f.subida && await git.estaEnRemoto(f.dir, f.commit)) {
        f.subida = true;
        tareas.registrar(t.id, 'finalizar', 'info', `Subida: ${f.base} de ${f.nombre} ya tiene el commit en el remoto.`);
        cambio = true;
      }
    } catch { /* el repo pudo desaparecer */ }
  }
  if (cambio) tareas.guardar(t);
}

// "Probar en local" también abre la rama de la tarea en los otros repos que cambió (el API, la documentación…), y
// "Volver" los deja en la rama en la que estaban.
async function probarOtros(t) {
  try {
    return await reposExtra.probar(t);
  } catch (e) {
    throw new ErrorHttp(409, e.message);
  } finally {
    tareas.guardar(t);
  }
}

async function volverOtros(t) {
  try {
    return await reposExtra.volver(t);
  } finally {
    tareas.guardar(t);
  }
}

// Al cerrar el panel: detiene los agentes; cada tarea guarda lo hecho en su rama y devuelve el proyecto a la rama del usuario.
function detenerTodo(motivo) {
  deteniendo = true;
  for (const activo of activos.values()) {
    activo.motivo = motivo;
    activo.controlador.abort();
  }
  return activos.size;
}

async function esperarInactivo(maxMs) {
  const limite = Date.now() + maxMs;
  while (activos.size && Date.now() < limite) await new Promise((r) => setTimeout(r, 200));
  return activos.size === 0;
}

// La fusión usa la cola (programar al soltar el proyecto, pedir el ajuste tras poner al día).
require('./orquestador/fusion').conectar({ programar, pedirAjuste });
// "Probar en local" también: suelta tu carpeta al terminar y pide a la IA que arregle lo que falló al preparar.
preparar.conectar({ programar, pedirAjuste });

module.exports = {
  iniciar, programar, ocupado, tareaActiva, tareasActivas, tareaCarpeta, carpetaOcupada, fusionEnCurso, usaCopia, puestos, ramasEnUso, urlLocal, detenerTodo, esperarInactivo, estadoPausa,
  encolar, aprobar, replanificar, cancelar, reintentar, continuar, restaurarInterrumpida, eliminar,
  agregarComentario, quitarComentario, atenderComentarios, pedirAjuste,
  pausar, priorizar, archivar, desarchivar, ramasYaFusionadas, limpiarRamasFusionadas, ponerAlDia, fusionar, deshacerFusion, revisarSubida, descartarCompilados, quitarCambiosApi, asuntoIssue, asuntoOtros, preguntar, generarGuiaDiseno, cambiarRamaBase,
  probarOtros, volverOtros,
  prepararReanudacion, quitarArchivosNuevos, prepararContexto, textoHerramientas, contextoTarea, sesionEnEstaCarpeta, imagenesDelAgente, historialAjustes, imagenesRondaAnterior, preguntasRecientes, antecedentesDe, textoAntecedentes, // expuestas para poder probarlas por separado
};
