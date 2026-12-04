// Poner al día una rama con su base, fusionarla, deshacer la fusión y resolver conflictos con la IA.
// Todo con el lugar apartado (conProyectoReservado) para que ninguna tarea arranque en medio.
const fs = require('fs');
const path = require('path');
const { config } = require('../config');
const { ejecutar, recortar, ErrorHttp } = require('../util');
const proyectos = require('../proyectos');
const git = require('../git');
const tareas = require('../tareas');
const reposExtra = require('../repos-extra');
const modulos = require('../modulos');
const { firmaFuentes, erroresDeCompilacion } = require('../front');
const { Cancelado, LimiteUso } = require('./errores');
const { asuntoIssue, asuntoOtros, mensajeOtros } = require('./formato-commit');
const { ESQUEMAS } = require('./esquemas');
const { planMarkdown } = require('./markdown');
const {
  activos, claveCarpeta, clavePuesto, clavesPuestos, tareasActivas, fusionEnCurso, dirCopia, usaCopia, puestoLibre,
} = require('./puestos');
const { horaLocal, ahora, avisar, obtenerTarea } = require('./comun');
const { prepararContexto, contextoLigero } = require('./contexto');
const { asegurarCopia } = require('./copias');
const { agente } = require('./agente');
const { esSalida, fuentesFront, ejecutarCompilacion } = require('./verificaciones');
const { limpiarCompilados } = require('./ramas');
const { cuerpoCommit } = require('./cierre');

// Lo que la fusión necesita de la cola de tareas (lib/pipeline.js), que a su vez usa este módulo: pipeline.js lo
// conecta al cargarse. Así no hay require circular.
const cola = { programar: () => {}, pedirAjuste: () => { throw new Error('La cola de tareas no está conectada.'); } };
const conectar = (funciones) => Object.assign(cola, funciones);

// Aparta el proyecto mientras el panel mueve ramas, para que ninguna tarea arranque en medio. Con `soloCarpeta`
// y copia de trabajo aparta solo tu carpeta: la IA sigue con las demás tareas en la copia, que no tiene abierta
// tu rama base (descansa sin rama). Si la base es una rama ia/, la copia podría estar en ella: se aparta todo.
// Con `puesto` aparta solo esa copia: las demás tareas siguen en las suyas.
async function conProyectoReservado(t, fn, { soloCarpeta = false, puesto = null } = {}) {
  const carpeta = claveCarpeta(t.proyecto);
  const claves = puesto ? [clavePuesto(t.proyecto, puesto)]
    : soloCarpeta && usaCopia(t.proyecto) && !String(t.ramaBase || '').startsWith('ia/') ? [carpeta] : [...clavesPuestos(t.proyecto), carpeta];
  if (claves.length === 1 && activos.has(carpeta)) {
    throw new ErrorHttp(409, fusionEnCurso(t.proyecto) ? 'Hay otra fusión en curso en tu carpeta. Espera a que termine.' : 'La IA está ajustando una rama en tu carpeta. Espera a que termine.');
  }
  if (claves.some((k) => activos.has(k))) throw new ErrorHttp(409, puesto ? 'La IA está usando todas las copias de trabajo de este proyecto. Espera a que termine una.' : 'La IA está trabajando en este proyecto. Espera a que termine.');
  const reserva = { id: t.id, controlador: new AbortController(), motivo: null, reserva: true };
  for (const k of claves) activos.set(k, reserva);
  try {
    return await fn(reserva);
  } finally {
    for (const k of claves) activos.delete(k);
    setImmediate(() => cola.programar());
  }
}

const MARCA_CONFLICTO = /^(<{7}|>{7}|\|{7})( |$)/m;
function esBinario(ruta) {
  try {
    const fd = fs.openSync(ruta, 'r');
    try {
      const buf = Buffer.alloc(8000);
      const leidos = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, leidos).includes(0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false; // no existe: una de las ramas lo borró
  }
}

// Lo que impide terminar la fusión: marcas de conflicto que quedaron, PHP con errores de sintaxis o JSON roto.
async function verificarUnion(ctx, archivos) {
  const fallos = [];
  const phpExe = ctx.php ? ctx.php.exe : 'php';
  for (const ruta of archivos) {
    const completa = path.join(ctx.cwd, ruta);
    if (!fs.existsSync(completa)) continue;
    const contenido = fs.readFileSync(completa, 'utf8');
    if (MARCA_CONFLICTO.test(contenido)) {
      fallos.push(`Quedan marcas de conflicto (<<<<<<< o >>>>>>>) en ${ruta}.`);
      continue;
    }
    if (ruta.endsWith('.php')) {
      const r = await ejecutar(phpExe, ['-l', ruta], { cwd: ctx.cwd, timeoutMs: 30000 });
      if (r.codigo > 0) fallos.push(`php -l ${ruta}: ${(r.stdout + r.stderr).trim().slice(0, 600)}`);
    } else if (ruta.endsWith('.json')) {
      try { JSON.parse(contenido.replace(/^﻿/, '')); } catch (e) { fallos.push(`JSON inválido en ${ruta}: ${e.message}`); }
    }
  }
  return fallos;
}

// Tu rama y la de la IA cambiaron las mismas líneas: un agente une los dos cambios mientras el proyecto está a
// mitad del rebase. Devuelve el informe si todo quedó unido y verificado, o null si no se pudo (la fusión se
// cancela sin tocar nada). Si la verificación falla, el agente tiene un segundo intento con los errores.
async function resolverConflictos(t, { archivos, base, baseSha, inicio, commitIa, cwd }, senal) {
  const binarios = archivos.filter((ruta) => esBinario(path.join(cwd, ruta)));
  if (binarios.length) {
    tareas.registrar(t.id, 'finalizar', 'aviso', `Hay archivos binarios en conflicto (${binarios.join(', ')}): la IA no los puede unir.`);
    return null;
  }
  tareas.registrar(t.id, 'finalizar', 'info', `${base} cambió lo mismo que esta rama en ${archivos.join(', ')}: la IA une los dos cambios…`);
  // En la carpeta donde se está haciendo el rebase (tu carpeta al fusionar, la copia al poner al día); no toca otros repos.
  const ctx = { ...prepararContexto(t), cwd, copia: cwd !== proyectos.obtener(t.proyecto).dir, api: null, permitidasExtra: [] };
  const commitsBase = await git.commitsQueTocan(ctx.cwd, inicio, baseSha, archivos);
  let problemas = '';
  for (let intento = 1; intento <= 2; intento++) {
    let r;
    try {
      r = await agente(t, ctx, 'finalizar', {
        plantillaNombre: 'conflictos',
        modo: 'escritura',
        esquema: ESQUEMAS.conflictos,
        senal,
        valores: {
          plan: t.plan ? planMarkdown(t.plan) : '(sin plan)',
          archivos: archivos.map((a) => `- ${a}`).join('\n'),
          commits_base: commitsBase.map((c) => `- ${c.sha} ${c.mensaje} (${c.autor})`).join('\n') || '(no se encontraron commits: mira el diff)',
          base,
          base_sha: baseSha,
          inicio,
          commit_ia: commitIa,
          problemas,
        },
      });
    } catch (e) {
      if (e instanceof LimiteUso) throw new ErrorHttp(409, `Se alcanzó el límite de uso de Claude mientras la IA unía los cambios${e.hasta ? `; vuelve a intentar ${horaLocal(e.hasta)}` : ''}. No se fusionó nada.`);
      if (e instanceof Cancelado) throw new ErrorHttp(409, 'Se canceló la fusión. No se fusionó nada.');
      tareas.registrar(t.id, 'finalizar', 'aviso', `La IA no pudo unir los cambios: ${e.message}`);
      return null;
    }
    const informe = (r.archivos || []).map((a) => ({ ...a, ruta: String(a.ruta || '').replace(/\\/g, '/').replace(/^\.\//, '') }));
    const dudosos = informe.filter((a) => a.resuelto === false);
    if (dudosos.length) {
      tareas.registrar(t.id, 'finalizar', 'aviso', `La IA no unió ${dudosos.map((a) => `${a.ruta} (${a.como})`).join('; ')}: es mejor que lo decidas tú.`);
      return null;
    }
    for (const a of informe.filter((x) => x.borrar && archivos.includes(x.ruta))) {
      try { fs.unlinkSync(path.join(ctx.cwd, a.ruta)); } catch { /* ya no estaba */ }
    }
    const fallos = await verificarUnion(ctx, archivos);
    if (!fallos.length) {
      for (const a of informe) tareas.registrar(t.id, 'finalizar', 'info', `Unido ${a.ruta}: ${a.como}`);
      return { resumen: r.resumen, archivos: informe.map(({ ruta, como }) => ({ ruta, como })), dudas: r.dudas || [], fecha: ahora() };
    }
    tareas.registrar(t.id, 'finalizar', 'aviso', `La unión de la IA no pasó la verificación (intento ${intento} de 2): ${fallos.join(' ')}`);
    problemas = ['## Lo que falló al verificar tu intento anterior (corrígelo)', ...fallos.map((f) => `- ${f}`)].join('\n');
  }
  return null;
}

// Pasos comunes de "Fusionar" y "Poner al día", con ctx.cwd ya en la rama de la tarea: un solo commit con tu
// formato, encima de lo nuevo de la base (si las dos cambiaron las mismas líneas, la IA une los cambios) y con
// lo compilado del front de esas fuentes. acc: { nada, boton, tolerarCompilacion } para los mensajes.
async function actualizarRama(t, ctx, reserva, anterior, acc) {
  const { cwd } = ctx;
  const base = t.ramaBase;

  // 1. Un solo commit con tu formato.
  const asunto = asuntoIssue(t);
  const actuales = await git.commits(cwd, base, t.rama);
  // También se rehace si el commit trae descripción (versiones anteriores del panel la agregaban).
  if (actuales.length > 1 || actuales[0].mensaje !== asunto || await git.tieneDescripcion(cwd, t.rama)) {
    await git.unificar(cwd, base, asunto, cuerpoCommit(t));
    tareas.registrar(t.id, 'finalizar', 'commit', `${await git.shaActual(cwd)} ${asunto}${actuales.length > 1 ? ` (une ${actuales.length} commits)` : ''}`);
  }

  // 2. Si tu rama avanzó desde que empezó la tarea, el commit se pone encima de lo nuevo. Si las dos
  //    cambiaron las mismas líneas, la IA une los dos cambios (FUSION_IA=si).
  let recompilar = false;
  let union = null;
  const inicio = await git.baseComun(cwd, base, 'HEAD');
  if (inicio !== anterior) {
    const commitIa = await git.sha(cwd, 'HEAD');
    const resolver = config.fusionIa
      ? async (archivos) => {
        union = await resolverConflictos(t, { archivos, base, baseSha: anterior, inicio, commitIa, cwd }, reserva.controlador.signal);
        return Boolean(union);
      }
      : null;
    const BLOQUEADO = `Windows tenía un archivo tomado mientras git lo reescribía (suele ser el antivirus o VS Code leyendo lo compilado, como public/js/app.js) y no se soltó después de varios intentos. ${acc.nada} y ${t.rama} quedó como estaba: vuelve a pulsar ${acc.boton} (si se repite, cierra en VS Code los archivos compilados).`;
    let r;
    try {
      r = await git.rebasar(cwd, base, (f) => esSalida(ctx, f), resolver);
    } catch (e) {
      if (git.esBloqueoPasajero(e.message)) throw new ErrorHttp(409, BLOQUEADO);
      throw e;
    }
    if (!r.ok && r.bloqueo) throw new ErrorHttp(409, BLOQUEADO);
    if (!r.ok) {
      throw new ErrorHttp(409, config.fusionIa
        ? `${base} tiene cambios nuevos en las mismas líneas que esta rama (${r.conflictos.join(', ')}) y la IA no pudo unirlos con seguridad (el motivo está en la actividad de la tarea). ${acc.nada}: resuélvelo a mano (en ${t.rama}: git rebase ${base}) o pide un ajuste, y vuelve a pulsar ${acc.boton}.`
        : `${base} tiene cambios nuevos que chocan con esta rama en: ${r.conflictos.join(', ')}. ${acc.nada}: resuélvelo a mano (en ${t.rama}: git rebase ${base}) y vuelve a pulsar ${acc.boton}.`);
    }
    recompilar = true; // las fuentes del front ahora incluyen lo nuevo de la base
    tareas.registrar(t.id, 'finalizar', 'info', `La rama se puso al día con ${base}${r.resueltos.length ? ` (lo compilado se vuelve a generar: ${r.resueltos.join(', ')})` : ''}${r.resueltosIa.length ? `; la IA unió los cambios de ${r.resueltosIa.join(', ')}` : ''}.`);
  }

  // 3. Lo compilado del front tiene que corresponder exactamente a las fuentes de la rama.
  if (ctx.cfg.compilar && !t.compilacionDesactivada) {
    const fuentes = fuentesFront(ctx, await git.archivosCambiados(cwd, base, 'HEAD'));
    if (fuentes.length && (recompilar || firmaFuentes(cwd, fuentes) !== t.firmaCompilada)) {
      tareas.registrar(t.id, 'finalizar', 'herramienta', `$ ${ctx.cfg.compilar}`);
      const c = await ejecutarCompilacion(ctx, fuentes);
      const { cambios: generados } = await git.estado(cwd);
      const salidas = generados.filter((f) => esSalida(ctx, f));
      if (!c.ok) {
        if (salidas.length) await git.descartar(cwd, salidas);
        const error = `el front no compila (${ctx.cfg.compilar}). ${erroresDeCompilacion(c.salida).slice(0, 500)}`;
        if (!acc.tolerarCompilacion) throw new ErrorHttp(500, `${acc.nada}: ${error}`);
        avisar(t, `La rama quedó al día, pero ${error}`);
      } else {
        t.firmaCompilada = firmaFuentes(cwd, fuentes);
        if (salidas.length && await git.enmendar(cwd, salidas)) {
          tareas.registrar(t.id, 'finalizar', 'info', `Front compilado en ${c.segundos} s e incluido en el commit.`);
        }
      }
    }
  }
  return { union };
}

// Pone la rama de la tarea encima de lo nuevo de su rama base sin fusionarla, para probarla antes de fusionar.
// Con copia de trabajo se hace en la copia y tu carpeta no se toca. Si la base cambió de versión de framework
// desde que se hizo la tarea, pide además un ajuste que adapte el cambio a la versión nueva.
async function ponerAlDia(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'completada') throw new ErrorHttp(400, 'Solo se puede poner al día una tarea terminada ("Lista para probar").');
  if (!t.ramaCreada) throw new ErrorHttp(400, 'Esta tarea ya no tiene rama: usa "Repetir" para hacerla de nuevo.');
  const puesto = usaCopia(t.proyecto) ? puestoLibre(t) || t.puesto || 1 : null;
  const r = await conProyectoReservado(t, async (reserva) => {
    const proyecto = proyectos.obtener(t.proyecto);
    const enCopia = usaCopia(t.proyecto);
    if (enCopia) {
      t.puesto = puesto;
      await asegurarCopia(t, proyecto);
    }
    const ctx = { ...contextoLigero(t), cwd: enCopia ? dirCopia(proyecto.nombre, puesto) : proyecto.dir };
    const { cwd } = ctx;
    const base = t.ramaBase;
    if (!(await git.existeRama(cwd, t.rama))) throw new ErrorHttp(400, `La rama ${t.rama} ya no existe.`);
    if (!(await git.existeRama(cwd, base))) throw new ErrorHttp(400, `La rama ${base} ya no existe.`);
    if (enCopia && (await git.ramaActual(proyecto.dir)) === t.rama) {
      throw new ErrorHttp(409, `Tu carpeta tiene abierta ${t.rama}: cámbiate a ${base} y vuelve a pulsar "Poner al día".`);
    }
    await limpiarCompilados(t, ctx);
    const { cambios } = await git.estado(cwd);
    if (cambios.length) {
      throw new ErrorHttp(409, `${enCopia ? `La copia de trabajo (${cwd})` : t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 3).join(', ')}${cambios.length > 3 ? '…' : ''}). Haz commit o stash primero.`);
    }
    const anterior = await git.sha(cwd, base);
    const inicio = await git.baseComun(cwd, base, t.rama);
    if (inicio === anterior) return { alDia: false, mensaje: `La rama ya estaba al día con ${base}.` };
    const antes = modulos.frameworkDe(await git.contenidoEn(cwd, inicio, 'composer.lock'), await git.contenidoEn(cwd, inicio, 'composer.json'));
    const volverA = await git.ramaActual(cwd);
    const volverSha = await git.sha(cwd, 'HEAD');
    tareas.registrar(t.id, 'finalizar', 'info', `Poniendo ${t.rama} al día con ${base}${enCopia ? ' en la copia de trabajo' : ''}…`);
    await git.cambiar(cwd, t.rama);
    let union;
    let despues;
    try {
      ({ union } = await actualizarRama(t, ctx, reserva, anterior, { nada: 'No se cambió nada', boton: 'Poner al día', tolerarCompilacion: true }));
      despues = modulos.framework(cwd);
    } finally {
      // La rama queda libre para "Probar en local": la copia descansa sin rama y tu carpeta vuelve a donde estaba.
      if (enCopia || volverA === 'HEAD') await git.soltar(cwd, enCopia ? undefined : volverSha);
      else await git.cambiar(cwd, volverA);
    }
    const corto = (await git.sha(cwd, t.rama)).slice(0, 9);
    t.commitsTrabajo = t.commitsTrabajo || [];
    t.commitsTrabajo.push(...t.commits.filter((c) => !t.commitsTrabajo.some((x) => x.sha === c.sha)));
    t.commits = [{ sha: corto, mensaje: asuntoIssue(t), etapa: 'al_dia', fecha: ahora() }];
    const cambioVersion = modulos.otraVersion(antes, despues);
    t.alDia = { base, desde: inicio, hasta: anterior, antes, despues, union, fecha: ahora() };
    tareas.registrar(t.id, 'finalizar', 'fin', `${t.rama} quedó al día con ${base} (${corto})${cambioVersion ? `; la tarea se hizo con ${antes} y ${base} ahora está en ${despues}` : ''}. No se fusionó nada.`);
    if (union) avisar(t, `Al ponerla al día, la IA unió cambios nuevos de ${base} con los de esta rama en ${union.archivos.map((a) => a.ruta).join(', ')}. Revísalo al probar.`);
    tareas.guardar(t);
    return { alDia: true, cambioVersion, antes, despues, union };
  }, { puesto });
  // El ajuste se pide al soltar el proyecto: mientras está apartado, la tarea figura como ocupada.
  if (r.cambioVersion) {
    cola.pedirAjuste(id, `Esta rama se hizo cuando ${t.ramaBase} estaba en ${r.antes} y se acaba de poner al día con ${t.ramaBase}, que ahora está en ${r.despues} (la versión de PHP está en el contexto). Revisa todo el cambio de esta tarea (git diff ${t.ramaBase}...HEAD, sin lo compilado) contra el código actual y adáptalo: funciones, clases, helpers o configuraciones de ${r.antes} o de la versión anterior de PHP que ya no existen o cambiaron, y código de ${t.ramaBase} que cambió desde entonces y que esta tarea usa (modelos, servicios, rutas, vistas, menús). Que siga haciendo exactamente lo que pedía el issue y lo que se ajustó después; no agregues nada nuevo. Si no hace falta cambiar nada, dilo y explica qué revisaste.`);
    r.mensaje = `La rama quedó al día y la IA la está adaptando de ${r.antes} a ${r.despues}. Cuando termine, pruébala en local.`;
  } else if (r.alDia) {
    r.mensaje = 'La rama quedó al día. Ya puedes probarla en local.';
  }
  return r;
}

// Lleva la rama a tu rama base como un solo commit "Issue | #123 | explicación breve", igual que si lo
// hubieras hecho tú: la une, la pone al día si tu rama avanzó (si las dos cambiaron las mismas líneas, la IA
// une los dos cambios), recompila el front si hace falta y avanza tu rama hasta ese commit (fast-forward).
// No sube nada: eso lo haces con git push.
async function fusionar(id) {
  const t = obtenerTarea(id);
  if (t.estado === 'fusionada') throw new ErrorHttp(400, `Ya está fusionada en ${t.fusion.base}.`);
  if (t.estado !== 'completada') throw new ErrorHttp(400, 'Solo se puede fusionar una tarea terminada ("Lista para probar").');
  if (!t.ramaCreada) throw new ErrorHttp(400, 'Esta tarea ya no tiene rama.');
  return conProyectoReservado(t, async (reserva) => {
    const ctx = contextoLigero(t);
    const { cwd } = ctx;
    const base = t.ramaBase;
    if (!(await git.existeRama(cwd, t.rama))) throw new ErrorHttp(400, `La rama ${t.rama} ya no existe.`);
    if (!(await git.existeRama(cwd, base))) throw new ErrorHttp(400, `La rama ${base} ya no existe.`);
    await limpiarCompilados(t, ctx);
    const enProyecto = (await git.contarCommits(cwd, base, t.rama)) > 0;
    const { cambios } = await git.estado(cwd);
    if (enProyecto && cambios.length) {
      throw new ErrorHttp(409, `No se puede fusionar: ${t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 3).join(', ')}${cambios.length > 3 ? '…' : ''}). Haz commit o stash primero.`);
    }
    // Los otros repos (API, documentación…) se dejan listos primero: si alguno no se puede fusionar, no se fusiona nada.
    // Si tenías abierta su rama en su carpeta (probándola), el panel la pasa a su rama base, como en el proyecto.
    const asuntoOtrosRepos = asuntoOtros(t);
    let otros;
    try {
      otros = await reposExtra.prepararFusion(t, asuntoOtrosRepos, mensajeOtros(t, 'cambios hechos a mano'));
    } catch (e) {
      throw new ErrorHttp(409, `No se fusionó nada: ${e.message}.`);
    }
    for (const x of otros) {
      if (x.aMano.length) tareas.registrar(t.id, 'finalizar', 'commit', `${x.repo.nombre}: lo que cambiaste a mano en ${x.aMano.join(', ')} se commiteó en ${x.repo.rama} y entra en la fusión.`);
      if (x.devuelta) tareas.registrar(t.id, 'finalizar', 'info', `Tu carpeta de ${x.repo.nombre} tenía abierta ${x.repo.rama}: pasó a ${x.repo.base} para fusionar.`);
    }
    if (!enProyecto && !otros.length) throw new ErrorHttp(400, `La rama no tiene nada que no esté ya en ${base}.`);
    const asunto = asuntoIssue(t);
    let enBase = null;
    let union = null;
    if (enProyecto) {
      const anterior = await git.sha(cwd, base);
      const volverA = await git.ramaActual(cwd);
      const volverSha = await git.sha(cwd, 'HEAD');
      tareas.registrar(t.id, 'finalizar', 'info', `Fusionando ${t.rama} en ${base}…`);
      let commit;
      try {
        await git.cambiar(cwd, t.rama);
        ({ union } = await actualizarRama(t, ctx, reserva, anterior, { nada: 'No se fusionó nada', boton: 'Fusionar' }));
        // 4. Tu rama avanza hasta ese commit (de una vez: si otro la movió, falla y no cambia nada).
        commit = await git.sha(cwd, 'HEAD');
        await git.moverRama(cwd, base, commit, anterior);
      } catch (e) {
        await reposExtra.cancelarFusion(otros);
        // No se fusionó nada: tu carpeta vuelve a la rama (o al commit) donde estaba.
        try {
          if ((await git.ramaActual(cwd)) !== volverA) {
            if (volverA === 'HEAD') await git.soltar(cwd, volverSha); else await git.cambiar(cwd, volverA);
          }
        } catch (e2) {
          avisar(t, `No se fusionó y tu carpeta no pudo volver a ${volverA === 'HEAD' ? volverSha.slice(0, 9) : volverA}: ${recortar(e2.message, 200)}. Cámbiate a mano.`);
        }
        throw e;
      }
      // El proyecto queda en tu rama, con el cambio incluido.
      await git.cambiar(cwd, base);
      enBase = { commit, anterior, corto: await git.shaActual(cwd) };
    } else if ((await git.ramaActual(cwd)) === t.rama) {
      // La rama del proyecto quedó vacía (la tarea solo cambió otros repos): tu carpeta vuelve a tu rama.
      await git.cambiar(cwd, base);
    }
    tareas.recordarRamaAntesDeProbar(t.proyecto, null);
    // La rama de la IA ya está entera en tu rama: se borra para no acumular ramas ia/ ("Deshacer" la vuelve a crear).
    await git.eliminarRama(cwd, t.rama).catch(() => {});
    t.ramaCreada = false;
    const r = await reposExtra.completarFusion(t, otros, asuntoOtrosRepos);
    // union: lo que la IA unió al fusionar, para que lo revises antes de subir.
    t.fusion = {
      base, commit: enBase ? enBase.commit : null, corto: enBase ? enBase.corto : null, anterior: enBase ? enBase.anterior : null,
      asunto, fecha: ahora(), subida: !enBase, union, otros: r.hechos,
    };
    if (enBase) {
      t.commitsTrabajo.push(...t.commits.filter((c) => !t.commitsTrabajo.some((x) => x.sha === c.sha)));
      t.commits = [{ sha: enBase.corto, mensaje: asunto, etapa: 'fusionar', fecha: ahora() }];
      tareas.registrar(t.id, 'finalizar', 'fin', `Fusionada en ${base}: ${enBase.corto} ${asunto}. La rama ${t.rama} se borró porque ya está en ${base}. Para subirla: git push origin ${base}`);
    }
    for (const f of r.hechos) {
      tareas.registrar(t.id, 'finalizar', 'fin', `${f.nombre}: fusionada en ${f.base}: ${f.corto} ${f.asunto}. La rama ${f.rama} se borró. Para subirla: git -C "${f.dir}" push origin ${f.base}`);
    }
    if (r.fallos.length) {
      avisar(t, `No se pudo llevar a su rama base: ${r.fallos.join('; ')}. Su rama de la tarea quedó lista como un solo commit: fusiónala a mano.`);
    }
    t.estado = 'fusionada';
    const comandos = [...(enBase ? [`git push origin ${base}`] : []), ...r.hechos.map((f) => `git -C "${f.dir}" push origin ${f.base}`)];
    if (t.entrega) t.entrega.comandos = comandos.join('\n');
    if (union) {
      avisar(t, `Al fusionar, la IA unió tus cambios nuevos de ${base} con los de esta rama en ${union.archivos.map((a) => a.ruta).join(', ')}. Pruébalo antes de subir (git show ${enBase.corto}); si algo quedó mal, usa "Deshacer fusión".`);
    }
    tareas.guardar(t);
    const quedo = [...(enBase ? [`${asunto} quedó en ${base}`] : []), ...r.hechos.map((f) => `${f.nombre}: ${f.asunto} quedó en ${f.base}`)];
    return {
      base, commit: enBase ? enBase.corto : null, asunto, comando: comandos.join('; '), union, fallos: r.fallos,
      mensaje: `Listo: ${quedo.join('; ')}.${r.fallos.length ? ` No se pudo en: ${r.fallos.join('; ')}.` : ''}`,
    };
  }, { soloCarpeta: true });
}

// Devuelve el commit a la rama de la IA y tu rama a donde estaba (solo si todavía no lo subiste).
async function deshacerFusion(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'fusionada' || !t.fusion) throw new ErrorHttp(400, 'Esta tarea no está fusionada.');
  return conProyectoReservado(t, async () => {
    const ctx = contextoLigero(t);
    const { cwd } = ctx;
    const { base, commit, anterior } = t.fusion;
    const otros = t.fusion.otros || [];
    // commit: lo que se fusionó en el proyecto (null si la tarea solo cambió otros repos).
    if (commit) {
      if ((await git.sha(cwd, base)) !== commit) {
        throw new ErrorHttp(409, `${base} ya tiene otros commits después de la fusión; deshazla a mano si hace falta.`);
      }
      if (await git.estaEnRemoto(cwd, commit)) {
        t.fusion.subida = true;
        tareas.guardar(t);
        throw new ErrorHttp(409, 'Ese commit ya se subió: deshacerlo desde aquí dejaría tu rama distinta de la del remoto.');
      }
      // Si la IA está trabajando en la copia sobre una rama que ya trae este commit, al fusionarla volvería a entrar.
      for (const otra of tareasActivas(t.proyecto).map((id) => tareas.obtener(id))) {
        if (otra && otra.id !== t.id && otra.ramaBase === base
          && (!otra.ramaCreada || await git.esAncestro(cwd, commit, otra.rama))) {
          throw new ErrorHttp(409, `La IA está trabajando en la copia sobre ${base} con este commit incluido. Espera a que termine para deshacer la fusión.`);
        }
      }
      await limpiarCompilados(t, ctx);
      const { cambios } = await git.estado(cwd);
      if (cambios.length) throw new ErrorHttp(409, `No se puede deshacer: ${t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear.`);
    }
    try {
      await reposExtra.comprobarDeshacer(otros);
    } catch (e) {
      throw new ErrorHttp(409, `No se deshizo nada: ${e.message}.`);
    }
    if (commit) {
      // El proyecto pasa a la rama de la IA (mismo contenido, no cambia ningún archivo) y tu rama vuelve atrás.
      if ((await git.sha(cwd, t.rama)) === commit) {
        await git.cambiar(cwd, t.rama);
      } else {
        // La rama de la IA ya no está en ese commit (la borraste o cambió): se crea otra ahí.
        let nombre = t.rama;
        for (let n = 2; await git.existeRama(cwd, nombre); n++) nombre = `${t.rama}-${n}`;
        await git.crearRama(cwd, nombre, commit);
        t.rama = nombre;
      }
      await git.moverRama(cwd, base, anterior, commit);
      tareas.recordarRamaAntesDeProbar(t.proyecto, base);
    } else if (!(await git.existeRama(cwd, t.rama))) {
      // La tarea solo cambió otros repos: su rama del proyecto (vacía) vuelve a existir para pedir ajustes.
      await git.ramaEn(cwd, t.rama, base);
    }
    await reposExtra.deshacerFusion(t, otros);
    t.ramaCreada = true;
    t.estado = 'completada';
    t.fusion = null;
    const enOtros = otros.length ? ` En ${otros.map((f) => f.nombre).join(', ')} también volvió ${otros.map((f) => f.base).filter((b, i, a) => a.indexOf(b) === i).join('/')} a como estaba.` : '';
    tareas.registrar(t.id, 'finalizar', 'info', `Fusión deshecha: ${base} volvió a como estaba y el proyecto quedó en ${t.rama} para seguir ajustándola.${enOtros}`);
    tareas.guardar(t);
    return { rama: t.rama, base };
  }, { soloCarpeta: true });
}

// Descarta lo que la tarea hizo en otros repos (API, su copia, documentación…): borra su rama en cada uno (tu rama
// base no se tocó) o, en las tareas de antes, devuelve los archivos a como estaban. No toca lo que cambiaste después.
async function quitarCambiosApi(id) {
  const t = obtenerTarea(id);
  if (!reposExtra.tieneCambios(t)) throw new ErrorHttp(400, 'Esta tarea no dejó cambios en otros repos.');
  return conProyectoReservado(t, async () => {
    let r;
    try {
      r = await reposExtra.quitar(t);
    } catch (e) {
      throw new ErrorHttp(409, e.message);
    }
    if (r.revertidos.length) tareas.registrar(t.id, 'finalizar', 'info', `Se quitaron los cambios de: ${r.revertidos.join(', ')}`);
    if (r.omitidos.length) tareas.registrar(t.id, 'finalizar', 'aviso', `No se tocaron: ${r.omitidos.join(', ')}`);
    tareas.guardar(t);
    return r;
  });
}

module.exports = { conProyectoReservado, ponerAlDia, fusionar, deshacerFusion, quitarCambiosApi, conectar };
