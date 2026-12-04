// Ciclo de calidad después de implementar o ajustar: verificaciones automáticas, prueba en el navegador, criterios
// y revisión, con rondas de corrección hasta que todo pase.
const fs = require('fs');
const path = require('path');
const { config } = require('../config');
const git = require('../git');
const tareas = require('../tareas');
const criterios = require('../criterios');
const reposExtra = require('../repos-extra');
const { ErrorTarea } = require('./errores');
const { mensajeCommit, mensajeOtros } = require('./formato-commit');
const { ESQUEMAS } = require('./esquemas');
const { describirVerificacion, criteriosMarkdown, planMarkdown } = require('./markdown');
const { ahora, avisar, etapa } = require('./comun');
const { configQa } = require('./contexto');
const { agente } = require('./agente');
const {
  esSalida, compilarFront, verificacionesAutomaticas, qaNavegador, navegadorParaRevisar,
} = require('./verificaciones');
const revisionIndependiente = require('./revision-independiente');

// Los agentes no pueden borrar archivos. Cuando piden quitar uno, el panel lo hace solo si la IA lo
// agregó en esta rama (nuevo respecto de la rama base, o creado ahora y sin seguimiento): nunca uno tuyo.
// Los de los otros repos (API…) se quitan de su copia de trabajo y se commitean en su rama.
async function quitarArchivosNuevos(t, ctx, rutas, idEtapa) {
  if (!rutas || !rutas.length) return;
  const agregados = new Set((await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD')).filter((f) => f.estado === 'A').map((f) => f.ruta));
  const previos = new Set(tareas.leerPrevios(t.id));
  const { sinSeguimiento } = await git.estado(ctx.cwd);
  const creadosAhora = new Set(sinSeguimiento.filter((f) => !previos.has(f)));
  const deOtros = [];
  for (const pedida of rutas) {
    const ruta = String(pedida).replace(/\\/g, '/').replace(/^\.\//, '');
    const completa = path.resolve(ctx.cwd, ruta);
    const relativa = path.relative(ctx.cwd, completa).replace(/\\/g, '/');
    if (!relativa || relativa.startsWith('..') || !(agregados.has(relativa) || creadosAhora.has(relativa))) {
      deOtros.push(ruta);
      continue;
    }
    try {
      fs.unlinkSync(completa);
      tareas.registrar(t.id, idEtapa, 'info', `Se quitó ${relativa} (archivo agregado por error).`);
    } catch (e) {
      tareas.registrar(t.id, idEtapa, 'aviso', `No se pudo quitar ${relativa}: ${e.message}`);
    }
  }
  if (!deOtros.length) return;
  const r = await reposExtra.quitarNuevos(t, ctx, deOtros, mensajeOtros(t, 'quitar archivos agregados'));
  for (const ruta of r.quitadas) tareas.registrar(t.id, idEtapa, 'info', `Se quitó ${ruta} (archivo agregado por error).`);
  for (const x of r.commits) tareas.registrar(t.id, idEtapa, 'commit', `${x.nombre}: ${x.sha} en ${t.rama}`);
  for (const x of [...r.rechazadas, ...r.ajenas.map((ruta) => ({ ruta, motivo: 'solo se pueden quitar archivos que la IA agregó en esta rama' }))]) {
    tareas.registrar(t.id, idEtapa, 'aviso', `No se quitó ${x.ruta}: ${x.motivo}.`);
  }
  tareas.guardar(t);
}

async function corregir(t, ctx, senal, origen, problemas, idEtapa, imagenesExtra = []) {
  tareas.registrar(t.id, idEtapa, 'info', `Corrigiendo problemas de ${origen}…`);
  const r = await agente(t, ctx, idEtapa, {
    plantillaNombre: 'corregir',
    modo: 'escritura',
    esquema: ESQUEMAS.corregir,
    senal,
    valores: { plan: planMarkdown(t.plan), origen, problemas },
    imagenesExtra,
  });
  for (const nc of r.no_corregidos || []) {
    tareas.registrar(t.id, idEtapa, 'aviso', `No corregido: ${nc.problema}. Motivo: ${nc.motivo}`);
  }
  await quitarArchivosNuevos(t, ctx, r.eliminar, idEtapa);
  return r;
}

// QA de criterios: el panel ejecuta las verificaciones automáticas y un agente revisa solo las manuales.
async function verificarCriterios(t, ctx, senal, etiqueta) {
  const listaCriterios = t.plan.criterios;
  const resultados = await criterios.verificar(listaCriterios, ctx);
  for (const r of resultados.filter((x) => x.invalido)) {
    const c = listaCriterios[r.indice];
    c.tipo = 'manual';
    c.accion = 'ninguna';
    c.degradado = r.salida;
    avisar(t, `El criterio "${c.descripcion}" tenía una verificación automática inválida (${r.salida}); se revisará a mano.`);
  }
  const automaticos = resultados.filter((x) => !x.invalido);
  for (const a of automaticos) tareas.registrar(t.id, 'verificar', a.ok ? 'info' : 'aviso', `${a.ok ? '✔' : '✘'} ${a.descripcion}`);

  const manuales = listaCriterios.filter((c) => c.tipo !== 'automatica');
  let revisionManual = { resumen: '', criterios: [] };
  // Con QA_IA=no los criterios manuales no los revisa un agente: van a la guía para tu prueba
  // (la revisión de código ya controla que no falte nada de lo pedido).
  if (manuales.length && config.qaIa) {
    revisionManual = await agente(t, ctx, 'verificar', {
      plantillaNombre: 'verificar',
      esquema: ESQUEMAS.verificar,
      senal,
      valores: {
        criterios: criteriosMarkdown(manuales),
        automaticos: automaticos.map((a) => `- ${a.ok ? 'Cumple' : 'NO cumple'}: ${a.descripcion}`).join('\n') || '(ninguno)',
      },
    });
  }
  const cumplidos = automaticos.filter((a) => a.ok).length;
  const partesResumen = [];
  if (automaticos.length) partesResumen.push(`${cumplidos} de ${automaticos.length} criterios automáticos se cumplen.`);
  if (manuales.length && !config.qaIa) partesResumen.push(`${manuales.length} criterio(s) quedan para tu prueba manual (están en la guía).`);
  const registro = {
    etiqueta,
    automaticos: automaticos.map((a) => ({ indice: a.indice, descripcion: a.descripcion, ok: a.ok, salida: a.salida })),
    resumen: revisionManual.resumen || partesResumen.join(' '),
    criterios: revisionManual.criterios,
  };
  t.verificaciones.push(registro);
  tareas.guardar(t);
  return registro;
}

// Lo que la revisión y el QA de una ronda dejaron pendiente, como lista para el agente de corrección.
function pendientesDeRonda(t, revision, qa) {
  const problemas = (revision.problemas || []).filter((p) => p.gravedad !== 'baja');
  const autoFallidos = (qa.automaticos || []).filter((a) => !a.ok);
  const manualesFallidos = (qa.criterios || []).filter((c) => !c.cumple);
  const texto = [
    ...problemas.map((p) => `- [revisión, gravedad ${p.gravedad}] ${p.archivo}${p.linea ? `:${p.linea}` : ''}: ${p.descripcion}${p.sugerencia ? ` Sugerencia: ${p.sugerencia}` : ''}`),
    ...autoFallidos.map((a) => {
      const c = t.plan.criterios[a.indice];
      return `- [criterio automático no cumplido] ${c ? c.descripcion : a.descripcion}. ${c ? `Verificación ${describirVerificacion(c)}. ` : ''}Resultado: ${String(a.salida).replace(/\s+/g, ' ').slice(0, 600)}`;
    }),
    ...manualesFallidos.map((c) => `- [criterio no cumplido] ${c.descripcion}. Evidencia: ${c.evidencia}`),
  ].join('\n');
  return { problemas, autoFallidos, manualesFallidos, texto };
}

// Si el plan toca dinero, impuestos o stock, una pasada más de revisión: la corrección de la primera puede dejar
// otro caso descuadrado y sin otra revisión nadie lo ve.
const TEMA_DINERO = /total|impuest|\biva\b|descuent|redonde|precio|saldo|pago|caja|stock|inventario|n[oó]mina|retenci|propina|asiento|cartera/i;
function rondasDeRevision(t) {
  const plan = t.plan || {};
  const tocaDinero = (plan.criterios || []).some((c) => c.accion === 'casos')
    || ((plan.negocio && plan.negocio.reglas) || []).some((r) => TEMA_DINERO.test(r));
  return tocaDinero ? Math.max(config.maxRondasRevision, config.rondasRevisionDinero) : config.maxRondasRevision;
}

// Ciclo de calidad: probar → revisar → QA de criterios → corregir, hasta que pase o se acaben las rondas.
async function cicloCalidad(t, ctx, senal, commit, ref) {
  let prefijo = 'Ronda';
  if (t.fase === 'comentarios') prefijo = `Ajuste ${t.rondasComentarios}, ronda`;
  else if (t.reanudaciones) prefijo = `Continuación ${t.reanudaciones}, ronda`;

  // Al continuar una tarea que se cortó corrigiendo, primero se termina esa corrección (sin volver a revisar).
  if (t.correccionPendiente) {
    const { etiqueta, pendientes } = t.correccionPendiente;
    await etapa(t, 'revisar', async () => {
      await corregir(t, ctx, senal, `revisión y QA de "${etiqueta}" (se retoma una corrección que quedó a medias; mira lo que ya está hecho con git log)`, pendientes, 'revisar');
      await commit(mensajeCommit(t, `corregir observaciones (${etiqueta.toLowerCase()}, continuación)`), 'revisar');
    });
    t.correccionPendiente = null;
    tareas.guardar(t);
  }

  for (let ronda = 1; ; ronda++) {
    const etiqueta = `${prefijo} ${ronda}`;
    // Revisión con IA solo en las primeras rondas y, en un ajuste, solo si REVISAR_AJUSTES=si (el revisor
    // del ajuste eres tú, que acabas de probar). Cuando hay revisión, el front se compila a la vez.
    const conRevision = ronda <= rondasDeRevision(t) && (t.fase !== 'comentarios' || config.revisarAjustes);
    // Con la prueba en el navegador el front se compila antes (las pantallas usan lo compilado), no junto a la revisión.
    const conNavegador = Boolean(configQa(ctx));
    // La revisión independiente (/code-review) solo lee el código: corre mientras se prueba la rama.
    const independiente = conRevision && ronda === 1 ? revisionIndependiente.iniciar(t, ctx, senal) : null;
    const cortarIndependiente = (e) => {
      if (independiente) independiente.cancelar();
      throw e;
    };
    await etapa(t, 'probar', async () => {
      for (let intento = 1; ; intento++) {
        const fallos = await verificacionesAutomaticas(t, ctx, { compilar: !conRevision || conNavegador });
        t.pruebas.push({ etiqueta, intento, ok: !fallos.length, fallos, fecha: ahora() });
        tareas.guardar(t);
        if (fallos.length) {
          tareas.registrar(t.id, 'probar', 'aviso', `Fallaron ${fallos.length} verificación(es).`);
          if (intento > config.maxReintentosPruebas) {
            throw new ErrorTarea(`Las verificaciones siguen fallando después de ${config.maxReintentosPruebas} intento(s) de corrección. La rama ${t.rama} queda con el trabajo para que la revises.`);
          }
          await corregir(t, ctx, senal, 'pruebas automáticas', fallos.map((f) => `- ${f}`).join('\n'), 'probar');
          await commit(mensajeCommit(t, 'corregir pruebas'), 'probar');
          ctx.compiladoPendiente = false; // si había algo compilado, entró en este commit
          continue;
        }
        // Lo compilado (public/js/app.js...) va en su propio commit, como hace el equipo en cada issue.
        if (ctx.compiladoPendiente) {
          await commit(mensajeCommit(t, 'compilar front'), 'probar');
          ctx.compiladoPendiente = false;
        }
        tareas.registrar(t.id, 'probar', 'info', 'Verificaciones automáticas correctas.');
        const nav = conNavegador ? await qaNavegador(t, ctx, etiqueta) : null;
        if (!nav || !nav.problemas) return;
        // Un error en pantalla no detiene la tarea: si sigue después de las correcciones, queda para que lo veas.
        if (intento > config.maxReintentosPruebas) {
          avisar(t, `La prueba en el navegador sigue mostrando errores después de ${config.maxReintentosPruebas} corrección(es): revísalos en "Prueba en el navegador".`);
          return;
        }
        await corregir(t, ctx, senal, 'prueba en el navegador', nav.problemas, 'probar', nav.imagenes);
        await commit(mensajeCommit(t, 'corregir errores en pantalla'), 'probar');
      }
    }).catch(cortarIndependiente);

    // Tras la última corrección (o en un ajuste) solo se repiten las verificaciones automáticas.
    if (!conRevision) {
      if (t.fase === 'comentarios' && ronda === 1) {
        for (const id of ['revisar', 'verificar']) t.etapas[id] = { estado: 'omitida' };
        tareas.registrar(t.id, 'probar', 'info', 'Ajuste listo: sin revisión con IA (la haces tú al probar). Se activa con REVISAR_AJUSTES=si.');
        tareas.guardar(t);
      }
      return;
    }

    // El front se compila mientras la IA revisa el código: ninguna de las dos necesita a la otra.
    const fallosCompilacion = [];
    const compilacion = (async () => {
      const cambiados = await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD');
      await compilarFront(t, ctx, cambiados, fallosCompilacion);
    })();
    let revision;
    try {
      revision = await etapa(t, 'revisar', async () => {
        const previstos = new Set((t.plan.archivosNuevos || []).map((a) => a.ruta));
        const agregados = (await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD')).filter((f) => f.estado === 'A').map((f) => f.ruta);
        const archivosNuevos = agregados.map((a) => `- ${a}${previstos.has(a) ? '' : ' (NO previsto en el plan)'}`).join('\n') || '(ninguno)';
        const cambiaPantallas = (await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD')).some((f) => f.estado !== 'D' && /\.(vue|blade\.php|s?css|less)$/i.test(f.ruta));
        const nav = navegadorParaRevisar(t, etiqueta, cambiaPantallas);
        const indep = independiente ? await independiente.resultado() : null;
        const r = await agente(t, ctx, 'revisar', {
          plantillaNombre: 'revisar', esquema: ESQUEMAS.revisar, senal,
          valores: {
            plan: planMarkdown(t.plan), archivos_nuevos: archivosNuevos, cambios_api: await reposExtra.textoCambios(t), navegador: nav.texto,
            independiente: revisionIndependiente.textoParaRevisor(indep),
          },
          imagenesExtra: nav.imagenes,
        });
        if (indep) r.independiente = revisionIndependiente.registrarDecisiones(t, indep, r);
        // Lo compilado lo genera y commitea el panel (a veces mientras se revisa): no es trabajo de corrección.
        const sobreCompilado = (r.problemas || []).filter((p) => ctx.cfg.compilar && esSalida(ctx, String(p.archivo || '').replace(/\\/g, '/').replace(/^\.\//, '')));
        if (sobreCompilado.length) {
          r.problemas = r.problemas.filter((p) => !sobreCompilado.includes(p));
          tareas.registrar(t.id, 'revisar', 'info', `Se ignoraron ${sobreCompilado.length} observación(es) sobre archivos compilados: los genera el panel.`);
        }
        t.revisiones.push({ etiqueta, ...r });
        return r;
      });
    } finally {
      if (independiente) independiente.cancelar(); // si la revisión falló antes de esperarla
      await compilacion.catch(() => {}); // nunca dejar una compilación corriendo sola
    }
    await compilacion;
    // Lo compilado (public/js/app.js...) va en su propio commit, como hace el equipo en cada issue.
    if (ctx.compiladoPendiente) {
      await commit(mensajeCommit(t, 'compilar front'), 'probar');
      ctx.compiladoPendiente = false;
    }
    const qa = await etapa(t, 'verificar', () => verificarCriterios(t, ctx, senal, etiqueta));

    const deRonda = pendientesDeRonda(t, revision, qa);
    const { problemas, autoFallidos, manualesFallidos } = deRonda;
    const pendientes = [deRonda.texto, ...fallosCompilacion.map((f) => `- [compilación del front] ${f}`)].filter(Boolean).join('\n');
    tareas.registrar(t.id, 'verificar', 'info',
      `${etiqueta}: ${problemas.length} problema(s) de revisión, ${autoFallidos.length} criterio(s) automáticos y ${manualesFallidos.length} manual(es) sin cumplir${fallosCompilacion.length ? '; el front no compila' : ''}.`);
    if (!pendientes) return;
    // Se guarda antes de corregir: si algo corta la corrección, "Continuar" la retoma sin volver a revisar.
    t.correccionPendiente = { etiqueta, pendientes };
    tareas.guardar(t);
    await etapa(t, 'revisar', async () => {
      await corregir(t, ctx, senal, 'revisión y QA', pendientes, 'revisar');
      await commit(mensajeCommit(t, `corregir observaciones (${etiqueta.toLowerCase()})`), 'revisar');
    });
    t.correccionPendiente = null;
    tareas.guardar(t);
  }
}

module.exports = { quitarArchivosNuevos, pendientesDeRonda, cicloCalidad };
