// Lo que el panel comprueba sin la IA: compilar el front, sintaxis, PHPStan, pruebas del proyecto y la prueba en el
// navegador con el usuario de prueba (solo los errores nuevos respecto a la rama base).
const fs = require('fs');
const path = require('path');
const { config } = require('../config');
const { ejecutar, recortar } = require('../util');
const git = require('../git');
const tareas = require('../tareas');
const adjuntos = require('../adjuntos');
const estatico = require('../estatico');
const navegador = require('../navegador');
const pantallas = require('../pantallas');
const front = require('../front');
const { ES_FUENTE_FRONT, ES_ESTILO, ERROR_ENTORNO_COMPILAR, firmaFuentes, erroresDeCompilacion } = require('../front');
const { ErrorTarea, Cancelado } = require('./errores');
const { ahora, avisar, ejecutarDeTarea } = require('./comun');
const { configQa } = require('./contexto');

const esSalida = (ctx, ruta) => front.esSalida(ctx.cfg, ruta);

// Fuentes del front que cambió la rama (lo que obliga a recompilar).
const fuentesFront = (ctx, cambiados) => cambiados.filter((f) => ES_FUENTE_FRONT.test(f.ruta) && !esSalida(ctx, f.ruta)).map((f) => f.ruta);

// Corre el comando de compilación del proyecto. El CSS compilado cambia entre máquinas aunque nadie toque
// estilos: solo se conserva si entre las fuentes hay estilos.
async function ejecutarCompilacion(ctx, fuentes) {
  const inicio = Date.now();
  const r = await ejecutarDeTarea(ctx.senal, ctx.cfg.compilar, [], { cwd: ctx.cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
  const salida = `${r.stdout}\n${r.stderr}`;
  if (r.codigo === 0 && !fuentes.some((f) => ES_ESTILO.test(f))) {
    const { cambios } = await git.estado(ctx.cwd);
    const estilos = cambios.filter((f) => esSalida(ctx, f) && /(^|\/)css\//i.test(f));
    if (estilos.length) await git.descartar(ctx.cwd, estilos);
  }
  return { ok: r.codigo === 0, salida, segundos: Math.round((Date.now() - inicio) / 1000), deEntorno: r.codigo !== 0 && ERROR_ENTORNO_COMPILAR.test(salida) };
}

// Compila solo si la IA tocó archivos del front desde la última compilación. Si funciona, el resultado
// (lo que el proyecto versiona, como public/js/app.js) queda listo para el commit.
async function compilarFront(t, ctx, cambiados, fallos) {
  if (!ctx.cfg.compilar || t.compilacionDesactivada) return;
  const fuentes = fuentesFront(ctx, cambiados);
  if (!fuentes.length) return;
  const firma = firmaFuentes(ctx.cwd, fuentes);
  if (firma === t.firmaCompilada) return;
  tareas.registrar(t.id, 'probar', 'herramienta', `$ ${ctx.cfg.compilar}`);
  const r = await ejecutarCompilacion(ctx, fuentes);
  t.tiempoEtapas.compilar = (t.tiempoEtapas.compilar || 0) + r.segundos;
  if (r.ok) {
    t.firmaCompilada = firma;
    ctx.compiladoPendiente = true;
    tareas.registrar(t.id, 'probar', 'info', `Front compilado en ${r.segundos} s.`);
    return;
  }
  if (r.deEntorno) {
    t.compilacionDesactivada = true;
    avisar(t, `No se pudo compilar el front en tu entorno ("${ctx.cfg.compilar}"): ${erroresDeCompilacion(r.salida).slice(0, 300)}. Compílalo tú antes de probar.`);
    return;
  }
  fallos.push(`La compilación del front ("${ctx.cfg.compilar}") falló:\n${erroresDeCompilacion(r.salida)}`);
}

// compilar: false cuando la compilación del front corre aparte, a la vez que la revisión con IA.
async function verificacionesAutomaticas(t, ctx, { compilar = true } = {}) {
  const cwd = ctx.cwd;
  const fallos = [];
  const cambiados = await git.archivosCambiados(cwd, t.ramaBase, 'HEAD');
  const phpExe = ctx.php ? ctx.php.exe : 'php';
  let phpDisponible = true;
  for (const f of cambiados) {
    if (f.estado === 'D') continue;
    if (f.ruta.endsWith('.php') && phpDisponible) {
      const r = await ejecutar(phpExe, ['-l', f.ruta], { cwd, timeoutMs: 30000 });
      if (r.codigo === -1) {
        avisar(t, `No se pudo ejecutar PHP para revisar la sintaxis (${r.stderr.trim()}).`);
        phpDisponible = false;
      } else if (r.codigo !== 0) {
        fallos.push(`php -l ${f.ruta}\n${(r.stdout + r.stderr).trim()}`);
      }
    } else if (f.ruta.endsWith('.json')) {
      // Solo si el archivo era JSON válido antes (algunos .json admiten comentarios).
      const antes = f.estado === 'A' ? '{}' : await git.contenidoEn(cwd, t.ramaBase, f.ruta);
      const esJson = (s) => { try { JSON.parse(String(s).replace(/^﻿/, '')); return true; } catch { return false; } };
      if (antes !== null && esJson(antes)) {
        try {
          JSON.parse(fs.readFileSync(path.join(cwd, f.ruta), 'utf8').replace(/^﻿/, ''));
        } catch (e) {
          fallos.push(`JSON inválido en ${f.ruta}: ${e.message}`);
        }
      }
    }
  }
  // Blade y PHPStan: solo errores nuevos de la rama (en sus líneas), sin tokens. Si la herramienta no corre, no bloquea.
  if (config.analisisEstatico && phpDisponible) {
    try {
      const inicio = Date.now();
      fallos.push(...await estatico.revisarBlade(cwd, phpExe, t.ramaBase, cambiados));
      fallos.push(...await estatico.revisarPhpstan(cwd, phpExe, t.ramaBase, cambiados, ctx.env));
      t.tiempoEtapas.analisis = (t.tiempoEtapas.analisis || 0) + Math.round((Date.now() - inicio) / 1000);
    } catch (e) {
      avisar(t, `No se pudo hacer el análisis estático (Blade y PHPStan): ${e.message}`);
    }
  }
  if (compilar) await compilarFront(t, ctx, cambiados, fallos);
  if (ctx.cfg.pruebas && !t.pruebasDesactivadas) {
    tareas.registrar(t.id, 'probar', 'herramienta', `$ ${ctx.cfg.pruebas}`);
    const r = await ejecutarDeTarea(ctx.senal, ctx.cfg.pruebas, [], { cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
    if (r.codigo !== 0) {
      fallos.push(`El comando de pruebas "${ctx.cfg.pruebas}" falló (código ${r.codigo}):\n${recortar(`${r.stdout}\n${r.stderr}`, 6000)}`);
    }
  }
  return fallos;
}

// La pantalla falla porque la migración nueva de la rama no se ejecutó: eso lo haces tú, no la corrección.
const ERROR_FALTA_MIGRACION = /SQLSTATE\[42S(?:02|22)\]|Base table or view not found|Unknown column|Undefined column|doesn't exist/i;
const ES_MIGRACION = /(^|\/)(database\/migrations|Database\/Migrations)\//;
// Lo que la corrección puede arreglar. Un redireccionamiento al login (permisos), un 403 o una carga que se cortó
// dependen del usuario de prueba o del entorno: solo se informan.
const corregible = (e) => ['php', 'js', 'log', 'vue', 'consola'].includes(e.tipo) || (e.tipo === 'http' && /^(5\d\d|404|405) /.test(e.texto));

// Errores de esas pantallas en la rama base (el commit desde el que salió la rama), para no cargarle a la tarea lo
// que ya fallaba. Se guardan por commit: en la ronda siguiente no se vuelve a abrir la base.
async function erroresDeBase(t, ctx, qa, phpExe, lista) {
  const cwd = ctx.cwd;
  const sha = await git.baseComun(cwd, t.ramaBase, 'HEAD');
  if (!t.navegadorBase || t.navegadorBase.sha !== sha) t.navegadorBase = { sha, pantallas: {} };
  const faltan = lista.filter((p) => !t.navegadorBase.pantallas[p.ruta]);
  if (!faltan.length) return t.navegadorBase.pantallas;
  if (!(await git.limpio(cwd))) return null;
  const actual = await git.ramaActual(cwd);
  const volver = actual === 'HEAD' ? await git.shaActual(cwd) : actual;
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'panel-nav-base-'));
  let r;
  try {
    await git.soltar(cwd, sha);
    r = await navegador.recorrer({ dir: cwd, phpExe, env: ctx.env, qa, pantallas: faltan.map((p) => ({ ruta: p.ruta })), carpeta: tmp, prefijo: 'base', movil: false });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      await git.cambiar(cwd, volver);
    } catch (e) {
      throw new ErrorTarea(`Después de probar la rama base en el navegador no se pudo volver a ${volver}: ${e.message}`);
    }
  }
  t.tiempoEtapas.navegador = (t.tiempoEtapas.navegador || 0) + (r.segundos || 0);
  if (!r.ok) return null;
  for (const p of r.pantallas) t.navegadorBase.pantallas[p.ruta] = p.errores.map(navegador.firma);
  return t.navegadorBase.pantallas;
}

// Abre las pantallas que tocó la rama con el usuario de prueba y devuelve lo que la corrección debe arreglar:
// { problemas: texto o '', imagenes: capturas de las pantallas con error }. null si no se probó nada.
async function probarEnNavegador(t, ctx, etiqueta) {
  const qa = configQa(ctx);
  if (!qa) return null;
  const cwd = ctx.cwd;
  const phpExe = ctx.php ? ctx.php.exe : 'php';
  const cambiados = await git.archivosCambiados(cwd, t.ramaBase, 'HEAD');
  const elegidas = await pantallas.elegir({
    cwd, phpExe, env: ctx.env, cambiados,
    lineas: (ruta) => git.lineasCambiadas(cwd, t.ramaBase, ruta),
    sugeridas: [...((t.plan && t.plan.pantallas) || []), ...t.navegadorPantallas],
    host: qa.host,
    maximo: config.navegadorPantallas,
  });
  if (!elegidas.length) return null;
  tareas.registrar(t.id, 'probar', 'herramienta', `Navegador (${qa.usuario}): ${elegidas.map((p) => p.ruta).join(', ')}`);
  const r = await navegador.recorrer({
    dir: cwd, phpExe, env: ctx.env, qa, pantallas: elegidas,
    carpeta: adjuntos.dirTarea(t.id), prefijo: `nav${t.navegador.length + 1}`, movil: config.navegadorMovil,
  });
  t.tiempoEtapas.navegador = (t.tiempoEtapas.navegador || 0) + (r.segundos || 0);
  if (!r.ok) {
    avisar(t, `No se pudo hacer la prueba en el navegador: ${r.error}`);
    return null;
  }
  t.navegadorPantallas = [...new Set([...t.navegadorPantallas, ...elegidas.map((p) => p.ruta)])].slice(-12);

  const conErrores = r.pantallas.filter((p) => p.errores.length);
  const base = conErrores.length ? await erroresDeBase(t, ctx, qa, phpExe, conErrores) : {};
  const migraciones = cambiados.some((f) => f.estado === 'A' && ES_MIGRACION.test(f.ruta));
  const resultado = r.pantallas.map((p) => {
    const previos = new Set(base ? base[p.ruta] || [] : p.errores.map(navegador.firma));
    const nuevos = p.errores.filter((e) => !previos.has(navegador.firma(e)));
    const faltaMigrar = migraciones ? nuevos.filter((e) => ERROR_FALTA_MIGRACION.test(e.texto)) : [];
    const resto = nuevos.filter((e) => !faltaMigrar.includes(e));
    return {
      ruta: p.ruta, motivo: p.motivo, url: p.url, estado: p.estado, segundos: p.segundos,
      captura: p.captura, capturaMovil: p.capturaMovil, bloqueadas: p.bloqueadas,
      errores: resto.filter(corregible),
      informativos: resto.filter((e) => !corregible(e)),
      faltaMigrar,
      preexistentes: base ? p.errores.length - nuevos.length : 0,
      sinComparar: base ? [] : p.errores,
    };
  });
  t.navegador.push({ etiqueta, fecha: ahora(), segundos: r.segundos, comparado: Boolean(base), pantallas: resultado });
  tareas.guardar(t);

  const conFallas = resultado.filter((p) => p.errores.length);
  const resumen = resultado.map((p) => `${p.ruta}: ${p.errores.length ? `${p.errores.length} error(es) nuevo(s)` : p.preexistentes ? 'sin errores nuevos' : 'bien'}${p.preexistentes ? ` (${p.preexistentes} que ya estaban en la rama base)` : ''}`);
  tareas.registrar(t.id, 'probar', conFallas.length ? 'aviso' : 'info', `Prueba en el navegador (${r.segundos} s): ${resumen.join('; ')}.`);
  for (const p of resultado.filter((x) => x.faltaMigrar.length)) {
    avisar(t, `${p.ruta} falla porque falta ejecutar la migración nueva de la rama (${recortar(p.faltaMigrar[0].texto, 200)}). Ejecútala antes de probar.`);
  }
  if (!base && conErrores.length) {
    avisar(t, `La prueba en el navegador encontró errores en ${conErrores.map((p) => p.ruta).join(', ')}, pero no se pudo abrir la rama base para saber si ya existían: no se corrigen solos, revísalos en "Prueba en el navegador".`);
  }
  if (!conFallas.length) return { problemas: '', imagenes: [] };
  const problemas = conFallas.map((p) => [
    `- [navegador] ${p.ruta} (${p.motivo || 'pantalla de la rama'}), respuesta ${p.estado || 'sin respuesta'}:`,
    ...p.errores.map((e) => `  - [${e.tipo}] ${e.texto}`),
  ].join('\n')).join('\n');
  const imagenes = conFallas.filter((p) => p.captura).map((p) => ({ archivo: p.captura, etiqueta: `captura de ${p.ruta} en esta rama (prueba en el navegador)` }));
  return { problemas, imagenes };
}

async function qaNavegador(t, ctx, etiqueta) {
  try {
    return await probarEnNavegador(t, ctx, etiqueta);
  } catch (e) {
    if (e instanceof ErrorTarea || e instanceof Cancelado) throw e;
    avisar(t, `La prueba en el navegador no se pudo completar: ${e.message}`);
    return null;
  }
}

// Para el revisor: lo que encontró el navegador en esta ronda y, si la rama cambia pantallas, sus capturas.
function navegadorParaRevisar(t, etiqueta, cambiaPantallas) {
  const ultimo = [...t.navegador].reverse().find((n) => n.etiqueta === etiqueta);
  if (!ultimo) return { texto: '(no se probó en el navegador)', imagenes: [] };
  const texto = ultimo.pantallas.map((p) => {
    const errores = [...p.errores, ...p.informativos];
    const corto = (x) => (x.length > 240 ? `${x.slice(0, 240)}…` : x);
    return `- ${p.ruta}: respuesta ${p.estado || 'sin respuesta'}${errores.length ? `, ${errores.map((e) => `[${e.tipo}] ${corto(e.texto)}`).join('; ')}` : ', sin errores nuevos'}${p.preexistentes ? ` (${p.preexistentes} error(es) que ya estaban en la rama base: no son de esta tarea)` : ''}`;
  }).join('\n');
  const imagenes = [];
  if (cambiaPantallas) {
    // Solo las que cargaron: la página de un error 500 no dice nada del diseño y el error ya va en el texto.
    const cargaron = ultimo.pantallas.filter((p) => p.estado && p.estado < 400);
    for (const p of cargaron.slice(0, 4)) {
      if (p.captura) imagenes.push({ archivo: p.captura, etiqueta: `captura de ${p.ruta} en esta rama, escritorio` });
    }
    for (const p of cargaron.slice(0, 2)) {
      if (p.capturaMovil) imagenes.push({ archivo: p.capturaMovil, etiqueta: `captura de ${p.ruta} en esta rama, celular` });
    }
  }
  return {
    texto: `El panel abrió estas pantallas de la rama con un usuario de prueba (los errores que ya estaban en la rama base no se listan como nuevos; los nuevos ya pasaron por una corrección):\n${texto}${imagenes.length ? '\n\nLas capturas van al final del mensaje.' : ''}`,
    imagenes,
  };
}

module.exports = { esSalida, fuentesFront, ejecutarCompilacion, compilarFront, verificacionesAutomaticas, qaNavegador, navegadorParaRevisar };
