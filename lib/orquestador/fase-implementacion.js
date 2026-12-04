// Fase 2: implementar el plan (paso a paso o de corrido), con el ciclo de calidad y el cierre.
const { config } = require('../config');
const git = require('../git');
const tareas = require('../tareas');
const criterios = require('../criterios');
const reposExtra = require('../repos-extra');
const { ErrorTarea } = require('./errores');
const { referencia, mensajeCommit } = require('./formato-commit');
const { ESQUEMAS } = require('./esquemas');
const { planMarkdown, investigacionMarkdown } = require('./markdown');
const { avisar, etapa, ejecutarDeTarea } = require('./comun');
const { sesionEnEstaCarpeta, sesionLarga, milesDeTokens, agente } = require('./agente');
const { limpiarCompilados, entrarEnRama, crearCommit, entrarApi } = require('./ramas');
const { quitarArchivosNuevos, cicloCalidad } = require('./calidad');
const { cierre } = require('./cierre');

async function faseImplementacion(t, ctx, senal) {
  const cwd = ctx.cwd;
  const ref = referencia(t);

  await etapa(t, 'preparar', async () => {
    // Al continuar una tarea, la rama ya existe: se retoma sin repetir lo que ya estaba hecho.
    if (t.ramaCreada && await git.existeRama(cwd, t.rama)) {
      await entrarEnRama(t, ctx);
      const hechos = t.pasos.filter((p) => p && p.estado === 'ok').length;
      tareas.registrar(t.id, 'preparar', 'info',
        `Se retoma la rama ${t.rama}: ${t.commits.length} commit(s) y ${hechos} de ${t.plan.pasos.length} paso(s) ya hechos. No se repite nada de eso.`);
      return;
    }
    if (t.ramaCreada) {
      // Alguien borró la rama: lo hecho se perdió y hay que empezar la implementación de nuevo.
      t.ramaCreada = false;
      t.commits = [];
      t.pasos = t.plan.pasos.map(() => ({ estado: 'pendiente' }));
      avisar(t, `La rama ${t.rama} ya no existe; se vuelve a crear desde ${t.ramaBase}.`);
    }
    await limpiarCompilados(t, ctx);
    const { cambios, sinSeguimiento } = await git.estado(cwd);
    if (cambios.length) {
      throw new ErrorTarea(`${ctx.copia ? `La copia de trabajo (${cwd})` : 'El proyecto'} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 5).join(', ')}${cambios.length > 5 ? '…' : ''}). Haz commit o stash y vuelve a intentar.`);
    }
    const actual = await git.ramaActual(cwd);
    if (actual === 'HEAD' && !ctx.copia) throw new ErrorTarea('El proyecto está en un commit suelto (detached HEAD). Cambia a una rama y vuelve a intentar.');
    tareas.guardarPrevios(t.id, sinSeguimiento);
    t.ramaOriginal = ctx.copia ? null : actual;
    let nombre = t.rama;
    for (let n = 2; await git.existeRama(cwd, nombre); n++) nombre = `${t.rama}-${n}`;
    await git.crearRama(cwd, nombre, t.ramaBase);
    t.rama = nombre;
    t.ramaCreada = true;
    ctx.enRama = true;
    tareas.registrar(t.id, 'preparar', 'info', `Rama ${nombre} creada desde ${t.ramaBase}. ${ctx.copia ? `La IA trabaja en la copia ${cwd}: tu carpeta no se toca.` : `Tu rama era ${actual}.`}`);
    await entrarApi(t, ctx, 'preparar');

    // Si las pruebas ya fallan antes de tocar nada, no tiene sentido pedirle a la IA que las arregle.
    if (ctx.cfg.pruebas) {
      tareas.registrar(t.id, 'preparar', 'herramienta', `$ ${ctx.cfg.pruebas} (estado inicial)`);
      const r = await ejecutarDeTarea(ctx.senal, ctx.cfg.pruebas, [], { cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
      if (r.codigo !== 0) {
        t.pruebasDesactivadas = true;
        avisar(t, `Las pruebas ("${ctx.cfg.pruebas}") ya fallaban en ${t.ramaBase} antes de empezar; no se usarán en esta tarea.`);
      }
    }
    // Lo mismo con los comandos de los criterios que arrancan la aplicación.
    for (const x of await criterios.comprobarEntorno(t.plan.criterios, ctx)) {
      const c = t.plan.criterios[x.indice];
      c.tipo = 'manual';
      c.accion = 'ninguna';
      c.degradado = `El comando no funciona en tu entorno: ${x.salida}`;
      avisar(t, `La verificación de "${c.descripcion}" (\`${c.comando}\`) falla en tu entorno antes de tocar el código; ese criterio se revisará a mano.`);
    }
  });

  const commit = crearCommit(t, ctx);
  await etapa(t, 'implementar', async () => {
    const pasos = t.plan.pasos;
    if (config.implementacion === 'un_agente') {
      await implementarDeCorrido(t, ctx, senal, commit);
      return;
    }
    for (let i = 0; i < pasos.length; i++) {
      const paso = pasos[i];
      if (t.pasos[i] && t.pasos[i].estado === 'ok') {
        tareas.registrar(t.id, 'implementar', 'info', `Paso ${i + 1} de ${pasos.length} ya estaba hecho${t.pasos[i].sha ? ` (${t.pasos[i].sha})` : ''}: se omite.`);
        continue;
      }
      const retomado = Boolean(t.pasos[i] && t.pasos[i].estado === 'en_curso');
      t.pasos[i] = { estado: 'en_curso' };
      tareas.guardar(t);
      tareas.registrar(t.id, 'implementar', 'info', `Paso ${i + 1} de ${pasos.length}: ${paso.titulo}${retomado ? ' (se retoma)' : ''}`);
      const hechos = pasos.slice(0, i)
        .map((p, j) => `${j + 1}. ${p.titulo}: ${t.pasos[j].resumen || ''}${t.pasos[j].notas ? ` (notas: ${t.pasos[j].notas})` : ''}`)
        .join('\n') || 'Ninguno; eres el primero.';
      const r = await agente(t, ctx, 'implementar', {
        plantillaNombre: 'implementar',
        modo: 'escritura',
        esquema: ESQUEMAS.implementar,
        senal,
        valores: {
          total: pasos.length, numero: i + 1, titulo: paso.titulo, descripcion: paso.descripcion,
          archivos: paso.archivos.join(', ') || '(no indicados)', plan: planMarkdown(t.plan), hechos,
          nota_reanudacion: retomado
            ? '**Este paso se cortó antes de terminar.** Puede haber trabajo parcial en la rama (mira `git log` y el último commit "trabajo sin terminar"). Revísalo y complétalo en lugar de empezar de cero.'
            : '',
        },
      });
      await quitarArchivosNuevos(t, ctx, r.eliminar, 'implementar');
      const sha = await commit(mensajeCommit(t, `paso ${i + 1}/${pasos.length}: ${paso.titulo}`), 'implementar');
      t.pasos[i] = { estado: 'ok', resumen: r.resumen, notas: r.notas || '', sha };
      tareas.guardar(t);
    }
  });
  if (!t.commits.length && !reposExtra.tieneCambios(t)) throw new ErrorTarea('Los agentes no hicieron ningún cambio en el código.');

  await cicloCalidad(t, ctx, senal, commit, ref);
  await cierre(t, ctx, senal);
}

// Modo rápido: un solo agente implementa todos los pasos pendientes en una sesión (lee el código una vez,
// como cuando trabajas en VS Code), en vez de un agente nuevo por paso que vuelve a leer todo.
async function implementarDeCorrido(t, ctx, senal, commit) {
  const pasos = t.plan.pasos;
  const pendientes = pasos.map((_, i) => i).filter((i) => !(t.pasos[i] && t.pasos[i].estado === 'ok'));
  if (!pendientes.length) {
    tareas.registrar(t.id, 'implementar', 'info', 'Todos los pasos ya estaban hechos: se omite.');
    return;
  }
  const retomado = pendientes.some((i) => t.pasos[i] && t.pasos[i].estado === 'en_curso');
  for (const i of pendientes) t.pasos[i] = { estado: 'en_curso' };
  tareas.guardar(t);
  tareas.registrar(t.id, 'implementar', 'info', `Un agente implementa ${pendientes.length} paso(s) de corrido${retomado ? ' (se retoma)' : ''}.`);
  const hechos = pasos.map((p, i) => (t.pasos[i] && t.pasos[i].estado === 'ok' ? `${i + 1}. ${p.titulo}` : null)).filter(Boolean).join('\n') || 'Ninguno.';
  // Si es la primera implementación y el análisis dejó su conversación, se continúa desde ahí (si no es muy larga).
  const enCarpeta = config.continuarSesion && sesionEnEstaCarpeta(t, t.sesionAnalisis, ctx);
  const continuar = enCarpeta && !sesionLarga(t, t.sesionAnalisis, ctx) ? t.sesionAnalisis : null;
  if (continuar) tareas.registrar(t.id, 'implementar', 'info', 'Continúa la conversación del análisis: no vuelve a leer lo que ya leyó.');
  else if (enCarpeta) tareas.registrar(t.id, 'implementar', 'info', `La conversación del análisis ya va en ${milesDeTokens(t, t.sesionAnalisis)} mil tokens: la implementación empieza una nueva con el plan y lo que encontró el análisis.`);
  const valores = (continua) => ({
    plan: planMarkdown(t.plan),
    // Sin la conversación del análisis, lo que encontró (qué existe y dónde) evita volver a buscarlo.
    investigacion: !continua && t.investigacion ? `## Lo que encontró el análisis\n${investigacionMarkdown(t.investigacion)}` : '',
    pasos: pendientes.map((i) => `${i + 1}. ${pasos[i].titulo}`).join('\n'),
    hechos,
    nota_reanudacion: [
      retomado ? '**El trabajo se cortó antes de terminar.** Puede haber cambios parciales en la rama (mira `git log` y el último commit "trabajo sin terminar"). Revísalos y complétalos en lugar de empezar de cero.' : '',
      continua && retomado ? 'Es la misma conversación: ya conoces el plan y el código que leíste; los archivos pudieron cambiar, vuelve a leer los que vayas a editar.' : '',
      continua && !retomado ? '**Esta es la misma conversación en la que analizaste el issue y escribiste el plan.** Ya leíste el código relevante: úsalo y no vuelvas a explorar lo mismo; lee de nuevo solo lo que vayas a editar si no lo tienes presente.' : '',
      !continua && !retomado ? 'El análisis ya ubicó el código: lee los archivos del plan y lo que vayas a editar, sin volver a explorar el sistema.' : '',
    ].filter(Boolean).join(' '),
  });
  const r = await agente(t, ctx, 'implementar', {
    plantillaNombre: 'implementar_todo',
    modo: 'escritura',
    esquema: ESQUEMAS.implementarTodo,
    senal,
    continuar,
    // La conversación (análisis + implementación) se guarda: el primer ajuste la continúa.
    guardarSesion: 'sesionAjustes',
    seguir: Boolean(continuar),
    valores: valores(Boolean(continuar)),
    sinSesion: { plantillaNombre: 'implementar_todo', valores: valores(false) },
  });
  // La conversación del análisis ya siguió en la implementación (ahora es t.sesionAjustes).
  t.sesionAnalisis = null;
  await quitarArchivosNuevos(t, ctx, r.eliminar, 'implementar');
  const sha = await commit(mensajeCommit(t, `implementar plan (${pendientes.length} paso${pendientes.length === 1 ? '' : 's'})`), 'implementar');
  for (const i of pendientes) {
    const informe = (r.pasos || []).find((p) => Number(p.numero) === i + 1);
    if (informe && informe.hecho === false) {
      t.pasos[i] = { estado: 'pendiente', resumen: informe.resumen };
      avisar(t, `El agente no completó el paso ${i + 1} (${pasos[i].titulo}): ${informe.resumen}`);
    } else {
      t.pasos[i] = { estado: 'ok', resumen: informe ? informe.resumen : r.resumen, sha };
    }
  }
  tareas.guardar(t);
}

module.exports = { faseImplementacion };
