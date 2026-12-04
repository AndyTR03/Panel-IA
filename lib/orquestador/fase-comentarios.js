// Ajustes pedidos sobre una tarea ya entregada (en el código se llaman "comentarios"): el agente sigue la sesión
// de la tarea, aplica cada ajuste y pasa otra vez por el ciclo de calidad.
const { config } = require('../config');
const tareas = require('../tareas');
const { referencia, mensajeCommit } = require('./formato-commit');
const { ESQUEMAS } = require('./esquemas');
const { planMarkdown } = require('./markdown');
const { ahora, etapa } = require('./comun');
const { plantilla, historialAjustes, imagenesRondaAnterior, preguntasRecientes } = require('./prompts');
const { sesionEnEstaCarpeta, sesionLarga, milesDeTokens, agente } = require('./agente');
const { entrarEnRama, crearCommit } = require('./ramas');
const { quitarArchivosNuevos, cicloCalidad } = require('./calidad');
const { cierre } = require('./cierre');

async function faseComentarios(t, ctx, senal) {
  const ref = referencia(t);
  const pendientes = t.comentarios.filter((c) => c.estado === 'pendiente');
  if (!pendientes.length) {
    // Se retoma después de aplicar los comentarios (por ejemplo, tras una pausa por límite de uso).
    await entrarEnRama(t, ctx);
    await cicloCalidad(t, ctx, senal, crearCommit(t, ctx), ref);
    await cierre(t, ctx, senal);
    return;
  }
  const ronda = t.rondasComentarios + 1;

  await etapa(t, 'comentarios', async () => {
    await entrarEnRama(t, ctx);
    t.rondasComentarios = ronda; // solo cuenta si de verdad empezó (no si la carpeta estaba ocupada)
    tareas.registrar(t.id, 'comentarios', 'info', `Ajuste ${ronda}: ${pendientes.length} pedido(s) sobre ${t.rama}.`);

    // Si el intento anterior se cortó, lo que alcanzó a hacer quedó en un commit "trabajo sin terminar".
    const ultimo = t.commits[t.commits.length - 1];
    const retomado = Boolean(ultimo && /trabajo sin terminar/.test(ultimo.mensaje));
    const notaReanudacion = retomado
      ? '**Este ajuste ya se empezó y se cortó.** Lo que alcanzó a hacerse está en el último commit ("trabajo sin terminar"; míralo con `git show HEAD --stat` y `git show HEAD`). Complétalo en lugar de empezar de cero.'
      : '';
    const pedidos = pendientes.map((c) => `- [${c.id}] ${c.texto}${(c.imagenes || []).length ? ` (adjuntó ${c.imagenes.length} captura(s); van al final de este mensaje)` : ''}`).join('\n');
    // Los ajustes son una sola conversación, como en VS Code: cada uno continúa la anterior (que empieza en la
    // implementación), así recuerda el código, las capturas y lo que ya hizo. Si no hay conversación que
    // continuar, el agente recibe el historial completo y las capturas de la ronda anterior.
    const completo = {
      plantillaNombre: 'comentarios',
      valores: { nota_reanudacion: notaReanudacion, plan: planMarkdown(t.plan), comentarios: pedidos, historial: historialAjustes(t), reglas_ajuste: plantilla('_reglas_ajuste') },
      imagenesExtra: imagenesRondaAnterior(t, ronda),
    };
    // Solo se continúa si fue en esta misma carpeta (ver sesionEnEstaCarpeta); si no, va el historial completo.
    // Tampoco si ya es muy larga: va el historial completo, que pesa mucho menos.
    const enCarpeta = config.continuarSesion && sesionEnEstaCarpeta(t, t.sesionAjustes, ctx);
    const sesion = enCarpeta && !sesionLarga(t, t.sesionAjustes, ctx) ? t.sesionAjustes : null;
    if (sesion) tareas.registrar(t.id, 'comentarios', 'info', 'Continúa la conversación de la rama: recuerda lo que pediste antes, tus capturas y lo que hizo.');
    else if (enCarpeta) tareas.registrar(t.id, 'comentarios', 'info', `La conversación de la rama ya va en ${milesDeTokens(t, t.sesionAjustes)} mil tokens: el agente empieza una nueva con el plan, todo lo que pediste y respondió antes y las capturas de la ronda anterior.`);
    else if (config.continuarSesion && t.sesionAjustes) tareas.registrar(t.id, 'comentarios', 'info', `La conversación anterior de esta rama fue en otra carpeta: el agente empieza una nueva en ${ctx.cwd} con todo lo que pediste y respondió antes, para trabajar sobre tu rama y no sobre la otra carpeta.`);
    const r = await agente(t, ctx, 'comentarios', {
      modo: 'escritura',
      esquema: ESQUEMAS.comentarios,
      senal,
      guardarSesion: 'sesionAjustes',
      ...(sesion ? {
        plantillaNombre: 'comentarios_seguir',
        continuar: sesion,
        seguir: true,
        valores: { nota_reanudacion: notaReanudacion, comentarios: pedidos, preguntas: preguntasRecientes(t), reglas_ajuste: plantilla('_reglas_ajuste') },
        sinSesion: completo,
      } : completo),
    });
    // El agente a veces devuelve "[c1]", "C1" o "1" en lugar de "c1": se comparan solo letras y números.
    const clave = (id) => String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^c(?=\d)/, '');
    const respuestas = r.respuestas || [];
    for (const c of pendientes) {
      let respuesta = respuestas.find((x) => clave(x.id) === clave(c.id));
      if (!respuesta && pendientes.length === 1 && respuestas.length === 1) respuesta = respuestas[0];
      c.estado = respuesta ? respuesta.accion : 'no_aplicado';
      c.respuesta = respuesta ? respuesta.respuesta : 'El agente no respondió este comentario.';
      c.cambios = respuesta && Array.isArray(respuesta.cambios) ? respuesta.cambios.filter(Boolean) : [];
      c.ronda = ronda;
    }
    // Lo que verás distinto y por qué, en palabras sencillas: va en la conversación y en el aviso.
    if (r.resumen) t.resumenesAjuste[ronda] = { texto: String(r.resumen).trim(), fecha: ahora() };
    await quitarArchivosNuevos(t, ctx, r.eliminar, 'comentarios');
    tareas.guardar(t);
    await crearCommit(t, ctx)(mensajeCommit(t, `atender revisión (ronda ${ronda})`), 'comentarios');
  });

  await cicloCalidad(t, ctx, senal, crearCommit(t, ctx), ref);
  await cierre(t, ctx, senal);
}

module.exports = { faseComentarios };
