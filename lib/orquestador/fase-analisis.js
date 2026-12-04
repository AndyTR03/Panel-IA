// Fase 1: investigar el código, planificar y fijar los criterios de aceptación (sin tocar archivos).
const fs = require('fs');
const path = require('path');
const { config } = require('../config');
const git = require('../git');
const tareas = require('../tareas');
const lecciones = require('../lecciones');
const criterios = require('../criterios');
const mapa = require('../mapa');
const documentacion = require('../documentacion');
const memoria = require('../memoria');
const { ErrorTarea } = require('./errores');
const { ESQUEMAS } = require('./esquemas');
const { NOMBRE_ENFOQUE, planMarkdown, investigacionMarkdown } = require('./markdown');
const { ahora, avisar, etapa } = require('./comun');
const { agente } = require('./agente');
const { enRama } = require('./ramas');

// Archivos que el plan va a crear (no existen hoy en la rama base) y de qué tipo son.
function archivosNuevosDelPlan(plan, cwd) {
  const rutas = [...new Set(plan.pasos.flatMap((p) => p.archivos).map((a) => String(a).trim().replace(/\\/g, '/').replace(/^\.\//, '')))];
  return rutas
    // Los archivos del API se nombran con su carpeta (<carpeta-del-api>/...) o con la ruta completa.
    .filter((ruta) => ruta && !fs.existsSync(path.resolve(cwd, ruta)) && !fs.existsSync(path.join(path.dirname(cwd), ruta)))
    .map((ruta) => {
      let tipo = 'otro';
      if (/\.vue$|\.blade\.php$|[\\/]views?[\\/].*\.(php|xml)$/i.test(ruta)) tipo = 'pantalla';
      else if (/Controller\.php$/i.test(ruta)) tipo = 'controlador';
      else if (/[\\/]migrations[\\/]/i.test(ruta)) tipo = 'migracion';
      return { ruta, tipo };
    });
}

// Avisos para el usuario cuando lo que propone el plan no cuadra con lo que ya existe.
function alertasDeEnfoque(inv, plan) {
  const alertas = [];
  const tipo = plan.enfoque ? plan.enfoque.tipo : null;
  const aprovechables = ((inv && inv.existente) || []).filter((e) => ['es_lo_que_se_pide', 'se_puede_extender'].includes(e.relacion));
  const pantallasNuevas = (plan.archivosNuevos || []).filter((a) => a.tipo === 'pantalla' || a.tipo === 'controlador');
  if (['crear_nuevo', 'mixto'].includes(tipo) && aprovechables.length) {
    alertas.push(`Ya existe ${aprovechables.map((e) => `«${e.que}»`).join(', ')}, y la investigación dice que ${aprovechables.length === 1 ? 'sirve' : 'sirven'} para esto, pero el plan crea algo nuevo. Si prefieres que se agregue a lo existente, pídelo en "Pedir cambios al plan".`);
  }
  if (['modificar_existente', 'extender_existente'].includes(tipo) && pantallasNuevas.length) {
    alertas.push(`El plan dice que extiende lo existente, pero crea ${pantallasNuevas.map((a) => a.ruta).join(', ')}. Revisa si de verdad hace falta.`);
  }
  if (inv && inv.tipo_de_cambio && tipo && inv.tipo_de_cambio !== tipo) {
    alertas.push(`La investigación sugería «${NOMBRE_ENFOQUE[inv.tipo_de_cambio]}» y el plan eligió «${NOMBRE_ENFOQUE[tipo]}».`);
  }
  return alertas;
}

async function faseAnalisis(t, ctx, senal) {
  await enRama(ctx.cwd, t.ramaBase, async () => {
    // El mapa se arma sobre la rama base: es lo que existe hoy, antes de cualquier cambio.
    try {
      ctx.mapa = mapa.generar({ ...ctx.proyecto, dir: ctx.cwd });
      tareas.registrar(t.id, 'investigar', 'info', `Mapa del sistema: ${ctx.mapa.pantallas.length} pantallas del menú y ${ctx.mapa.totalRutas} rutas con nombre.`);
    } catch (e) {
      tareas.registrar(t.id, 'investigar', 'aviso', `No se pudo armar el mapa del sistema: ${e.message}`);
    }
    // Modo rápido: un solo agente lee el código una vez y entrega la investigación y el plan juntos.
    if (!t.investigacion && config.analisis === 'un_agente') {
      await etapa(t, 'investigar', async () => {
        const r = await agente(t, ctx, 'investigar', {
          plantillaNombre: 'analizar',
          esquema: ESQUEMAS.analizar,
          senal,
          guardarSesion: config.continuarSesion, // la implementación sigue desde aquí, sin volver a leer
          valores: { acciones_permitidas: criterios.accionesPermitidas(ctx) },
        });
        const { plan, ...investigacion } = r;
        const cambioDeBase = await adoptarRamaSugerida(t, ctx, investigacion);
        aceptarInvestigacion(t, investigacion, ctx);
        aceptarPlan(t, ctx, plan);
        if (cambioDeBase) await recalcularArchivosNuevos(t, ctx);
      });
      t.etapas.planificar = { estado: 'ok', inicio: ahora(), fin: ahora() };
      tareas.registrar(t.id, 'planificar', 'info', 'El plan se hizo junto con la investigación (un solo agente).');
      tareas.guardar(t);
      return;
    }
    if (!t.investigacion) {
      await etapa(t, 'investigar', async () => {
        const r = await agente(t, ctx, 'investigar', { plantillaNombre: 'investigar', esquema: ESQUEMAS.investigar, senal });
        await adoptarRamaSugerida(t, ctx, r);
        aceptarInvestigacion(t, r, ctx);
      });
    }
    await etapa(t, 'planificar', async () => {
      const comentario = t.comentarioPlan && t.plan
        ? `## Cambios que pidió el usuario al plan anterior\n${t.comentarioPlan}\n\n### Plan anterior\n${planMarkdown(t.plan)}`
        : '';
      const r = await agente(t, ctx, 'planificar', {
        plantillaNombre: 'planificar',
        esquema: ESQUEMAS.planificar,
        senal,
        valores: {
          investigacion: investigacionMarkdown(t.investigacion),
          comentario_plan: comentario,
          acciones_permitidas: criterios.accionesPermitidas(ctx),
        },
      });
      aceptarPlan(t, ctx, r);
    });
  }, ctx.copia);
}

// Si el análisis cree que lo que hay que ajustar está en otra rama, solo se avisa: la tarea no cambia de
// rama base por su cuenta (siempre master, salvo que la cambies tú en el detalle).
async function adoptarRamaSugerida(t, ctx, inv) {
  const sugerida = String(inv.rama_base_sugerida || '').trim().replace(/^origin\//, '');
  if (!sugerida || sugerida === t.ramaBase || t.ramaCreada || sugerida.startsWith('ia/')) return false;
  avisar(t, `El análisis sugiere partir de la rama ${sugerida}; la tarea sigue en ${t.ramaBase}.`);
  return false;
}

// Los archivos "nuevos" del plan se calcularon mirando la carpeta (que estaba en la rama anterior):
// con la rama base nueva se vuelven a calcular contra ella.
async function recalcularArchivosNuevos(t, ctx) {
  const nuevos = [];
  for (const a of t.plan.archivosNuevos || []) {
    if ((await git.contenidoEn(ctx.cwd, t.ramaBase, a.ruta)) === null) nuevos.push(a);
  }
  t.plan.archivosNuevos = nuevos;
  t.plan.alertas = alertasDeEnfoque(t.investigacion, t.plan);
  tareas.guardar(t);
}

function aceptarInvestigacion(t, r, ctx) {
  t.investigacion = r;
  // Solo páginas que existen en el manual (el agente a veces las nombra con el repo delante).
  if (ctx.docs) {
    const elegidas = [];
    for (const d of r.documentacion || []) {
      const ruta = documentacion.normalizarRuta(ctx.docs, d.ruta);
      if (ruta && !elegidas.some((x) => x.ruta === ruta)) elegidas.push({ ruta, por_que: d.por_que });
    }
    t.documentacion = elegidas;
    if (elegidas.length) tareas.registrar(t.id, 'investigar', 'info', `Páginas del manual que reciben los agentes: ${elegidas.map((d) => d.ruta).join(', ')}.`);
  }
  if (ctx.memoria) {
    const elegidas = [];
    for (const m of r.memorias || []) {
      const archivo = memoria.normalizar(ctx.memoria, m.archivo);
      if (archivo && !elegidas.some((x) => x.archivo === archivo)) elegidas.push({ archivo, por_que: m.por_que });
    }
    t.memorias = elegidas;
    if (elegidas.length) tareas.registrar(t.id, 'investigar', 'info', `Notas de la memoria que reciben los agentes: ${elegidas.map((m) => path.basename(m.archivo, '.md')).join(', ')}.`);
  }
  // Solo temas que existen (sin distinguir mayúsculas, con el nombre tal como está guardado).
  const temas = lecciones.temas(t.proyecto);
  t.leccionesTemas = [...new Set((r.lecciones || []).map((x) => temas.find((tema) => tema.toLowerCase() === String(x).trim().toLowerCase())).filter(Boolean))];
  if (temas.length) tareas.registrar(t.id, 'investigar', 'info', `Lecciones que reciben los agentes: las generales${t.leccionesTemas.length ? ` y las de ${t.leccionesTemas.join(', ')}` : ''}.`);
  // Las palabras del cliente que en el sistema se llaman distinto se proponen como glosario del proyecto
  // (solo con LECCIONES=si).
  if (config.lecciones) {
    const terminos = (r.terminos || []).slice(0, 3).map((x) => ({
      regla: `Glosario: cuando el cliente dice «${x.cliente}», se refiere a ${x.sistema}.`,
      motivo: `Lo encontró la investigación de ${t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo}.`,
    }));
    // El glosario siempre espera tu aprobación: sale de una sola investigación y puede estar mal.
    const { nuevas } = lecciones.proponer(t.proyecto, terminos, { tareaId: t.id, issue: t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo });
    t.leccionesPropuestas.push(...nuevas.map((l) => l.id));
  }
  if (r.bloqueante) {
    throw new ErrorTarea(`El issue no tiene información suficiente: ${r.motivo_bloqueo || r.dudas.join('; ')}`);
  }
}

function aceptarPlan(t, ctx, r) {
  // Coherencia: un criterio sin acción ejecutable es manual, y uno manual no tiene acción.
  for (const c of r.criterios) {
    if (c.tipo === 'automatica' && c.accion === 'ninguna') c.tipo = 'manual';
    if (c.tipo === 'manual') c.accion = 'ninguna';
  }
  // Lo nuevo se calcula mirando el disco (no se confía en lo que dice el agente) y se contrasta con lo existente.
  // Pantallas para la prueba en el navegador: solo rutas internas sin parámetros, sin dominio ni duplicados.
  r.pantallas = [...new Set((Array.isArray(r.pantallas) ? r.pantallas : [])
    .map((p) => String(p || '').trim().replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, ''))
    .filter((p) => p && !/[{}\s]/.test(p))
    .map((p) => (p.startsWith('/') ? p : `/${p}`)))].slice(0, 6);
  r.archivosNuevos = archivosNuevosDelPlan(r, ctx.cwd);
  r.alertas = alertasDeEnfoque(t.investigacion, r);
  t.plan = r;
  t.pasos = r.pasos.map(() => ({ estado: 'pendiente' }));
  for (const alerta of r.alertas) tareas.registrar(t.id, 'planificar', 'aviso', alerta);
}

module.exports = { faseAnalisis };
