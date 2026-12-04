const fs = require('fs');
const path = require('path');
const { ejecutar } = require('./util');
const { config, proyectosConfig } = require('./config');

async function git(cwd, args, { permitirFallo = false, timeoutMs = 60000 } = {}) {
  const r = await ejecutar('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeoutMs });
  if (r.codigo !== 0 && !permitirFallo) {
    throw new Error(`git ${args.join(' ')} falló: ${(r.stderr || r.stdout).trim()}`);
  }
  return r;
}

// "sinHooks": true en config/proyectos.json: los commits del panel en ese proyecto (y en su copia aparte, que
// comparte el .git) no ejecutan los hooks de git, por ejemplo un commitlint que rechaza el formato "Issue | ...".
async function sinHooks(cwd) {
  const marcados = Object.entries(proyectosConfig().proyectos).filter(([, c]) => c && c.sinHooks).map(([n]) => n);
  if (!marcados.length) return [];
  const r = await git(cwd, ['rev-parse', '--git-common-dir'], { permitirFallo: true });
  if (r.codigo !== 0) return [];
  const comun = path.resolve(cwd, r.stdout.trim()).toLowerCase();
  return marcados.some((n) => path.resolve(config.www, n, '.git').toLowerCase() === comun) ? ['--no-verify'] : [];
}

// Windows a veces tiene un archivo tomado un momento (el antivirus o VS Code leyendo un app.js de 50 MB recién
// escrito) y git falla con "unable to unlink" o "Invalid argument". Esos comandos se reintentan unas veces.
const BLOQUEO_PASAJERO = /unable to unlink|Invalid argument|Permission denied|Device or resource busy|unable to create file|Unlink of file|index\.lock/i;
const esBloqueoPasajero = (texto) => BLOQUEO_PASAJERO.test(String(texto || ''));
const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ESPERAS_BLOQUEO = [2000, 4000, 8000, 15000];

// Solo para comandos que se pueden repetir sin cambiar el resultado (checkout de una rama o de archivos, add).
async function gitReintentando(cwd, args, opciones = {}) {
  for (let intento = 0; ; intento++) {
    const r = await git(cwd, args, { ...opciones, permitirFallo: true });
    if (r.codigo === 0 || intento >= ESPERAS_BLOQUEO.length || !esBloqueoPasajero(`${r.stderr}\n${r.stdout}`)) {
      if (r.codigo !== 0 && !opciones.permitirFallo) throw new Error(`git ${args.join(' ')} falló: ${(r.stderr || r.stdout).trim()}`);
      return r;
    }
    await esperar(ESPERAS_BLOQUEO[intento]);
  }
}

async function ramaActual(cwd) {
  return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
}

async function shaActual(cwd) {
  return (await git(cwd, ['rev-parse', '--short', 'HEAD'])).stdout.trim();
}

// cambios: archivos versionados modificados/borrados/agregados. sinSeguimiento: archivos nuevos no ignorados.
async function estado(cwd) {
  const { stdout } = await git(cwd, ['status', '--porcelain=v1', '-z', '-uall']);
  const partes = stdout.split('\0');
  const cambios = [];
  const sinSeguimiento = [];
  for (let i = 0; i < partes.length; i++) {
    const entrada = partes[i];
    if (!entrada) continue;
    const xy = entrada.slice(0, 2);
    const ruta = entrada.slice(3);
    if (xy === '??') sinSeguimiento.push(ruta);
    else cambios.push(ruta);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // la ruta original viene en la siguiente entrada
  }
  return { cambios, sinSeguimiento };
}

async function existeRama(cwd, rama) {
  return (await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${rama}`], { permitirFallo: true })).codigo === 0;
}

async function ramasLocales(cwd) {
  const { stdout } = await git(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads']);
  return stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

async function ramasIa(cwd) {
  const { stdout } = await git(cwd, ['for-each-ref', '--sort=-committerdate',
    '--format=%(refname:short)%1f%(objectname:short)%1f%(committerdate:iso8601)%1f%(subject)', 'refs/heads/ia/']);
  return stdout.split('\n').filter(Boolean).map((linea) => {
    const [rama, sha, fecha, asunto] = linea.split('\x1f');
    return { rama, sha, fecha, asunto };
  });
}

async function crearRama(cwd, rama, base) {
  await git(cwd, ['checkout', '-q', '-b', rama, base]);
}

// Crea la rama en ese commit sin cambiar la carpeta de rama.
async function ramaEn(cwd, rama, ref) {
  await git(cwd, ['branch', rama, ref]);
}

// Sin cambios en archivos versionados (lo que un checkout o un rebase podría pisar).
async function limpio(cwd) {
  const r = await git(cwd, ['status', '--porcelain', '--untracked-files=no'], { permitirFallo: true });
  return r.codigo === 0 && !r.stdout.trim();
}

// Deja la carpeta exactamente en `rama` (o sin rama si es 'HEAD') y en `commit`, después de que git se cortara a
// mitad de escribir archivos. Solo se usa si estaba limpia: lo único que se deshace es lo que escribió git. Si el
// archivo sigue tomado, insiste hasta un minuto y, si no, dice qué ejecutar.
async function volverA(cwd, rama, commit) {
  for (let intento = 0; ; intento++) {
    if ((await sha(cwd, 'HEAD')) === commit && (await ramaActual(cwd)) === rama && await limpio(cwd)) return;
    if (intento >= 12) {
      throw new Error(`No se pudo dejar ${cwd} como estaba porque Windows sigue teniendo tomado un archivo. Cierra lo que lo esté usando (VS Code, el antivirus) y ejecuta en esa carpeta: git checkout -f ${rama === 'HEAD' ? commit.slice(0, 10) : rama} && git reset --hard ${commit.slice(0, 10)}`);
    }
    if (intento) await esperar(5000);
    if (rama !== 'HEAD') await git(cwd, ['checkout', '-q', '-f', rama], { permitirFallo: true });
    await git(cwd, ['reset', '-q', '--hard', commit], { permitirFallo: true });
  }
}

// Si un archivo está tomado, git puede cortarse a mitad del checkout y dejar archivos de las dos ramas. Si la
// carpeta estaba limpia, se reintenta forzando (lo que quedó a medias lo escribió git, no tú); si no se puede,
// vuelve a como estaba. Con cambios tuyos sin commitear nunca se fuerza nada.
async function cambiar(cwd, rama) {
  const estabaLimpio = await limpio(cwd);
  const ramaAntes = estabaLimpio ? await ramaActual(cwd) : null;
  const commitAntes = estabaLimpio ? await sha(cwd, 'HEAD') : null;
  for (let intento = 0; ; intento++) {
    const forzar = intento > 0 && estabaLimpio ? ['-f'] : [];
    const r = await git(cwd, ['checkout', '-q', ...forzar, rama], { permitirFallo: true });
    if (r.codigo === 0) return;
    const bloqueo = esBloqueoPasajero(`${r.stderr}\n${r.stdout}`);
    if (!bloqueo || intento >= ESPERAS_BLOQUEO.length) {
      if (bloqueo && estabaLimpio) await volverA(cwd, ramaAntes, commitAntes);
      throw new Error(`git checkout ${rama} falló: ${(r.stderr || r.stdout).trim()}`);
    }
    await esperar(ESPERAS_BLOQUEO[intento]);
  }
}

async function eliminarRama(cwd, rama) {
  await git(cwd, ['branch', '-D', rama]);
}

// Deja la carpeta en el commit de `ref` (o en el actual) sin rama: así esa rama queda libre para otra carpeta.
async function soltar(cwd, ref) {
  await git(cwd, ['checkout', '-q', '--detach', ...(ref ? [ref] : [])]);
}

// Copia de trabajo (git worktree): otra carpeta con el mismo repositorio, por eso comparte las ramas.
async function crearCopia(cwd, dir, ref) {
  await git(cwd, ['worktree', 'prune']); // por si borraste a mano una copia anterior
  await git(cwd, ['worktree', 'add', '-q', '--detach', dir, ref], { timeoutMs: 600000 });
}

// Lo que git ignora en la raíz del proyecto (.env, vendor/, node_modules/…). Las carpetas terminan en "/".
async function ignoradosRaiz(cwd) {
  const { stdout } = await git(cwd, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']);
  return stdout.split('\0').filter((r) => r && !r.replace(/\/$/, '').includes('/'));
}

// Hace commit de todo lo que cambió, sin incluir los archivos que ya estaban sin seguimiento antes de empezar.
async function confirmar(cwd, mensaje, excluir = []) {
  const previos = new Set(excluir);
  const { cambios, sinSeguimiento } = await estado(cwd);
  const archivos = [...cambios, ...sinSeguimiento.filter((f) => !previos.has(f))];
  if (!archivos.length) return null;
  for (let i = 0; i < archivos.length; i += 100) {
    await git(cwd, ['add', '-A', '--', ...archivos.slice(i, i + 100)]);
  }
  const sinCambios = (await git(cwd, ['diff', '--cached', '--quiet'], { permitirFallo: true })).codigo === 0;
  if (sinCambios) return null;
  await git(cwd, ['commit', '-q', ...(await sinHooks(cwd)), '-m', mensaje], { timeoutMs: 180000 });
  return shaActual(cwd);
}

// Hace commit solo de esas rutas (lo demás que tengas preparado o cambiado queda como estaba).
async function confirmarRutas(cwd, mensaje, rutas) {
  if (!rutas.length) return null;
  await git(cwd, ['add', '-A', '--', ...rutas]);
  await git(cwd, ['commit', '-q', ...(await sinHooks(cwd)), '-m', mensaje, '--', ...rutas], { timeoutMs: 180000 });
  return shaActual(cwd);
}

async function contarCommits(cwd, base, rama) {
  const r = await git(cwd, ['rev-list', '--count', `${base}..${rama}`], { permitirFallo: true });
  return r.codigo === 0 ? Number(r.stdout.trim()) : null;
}

async function archivosCambiados(cwd, base, rama = 'HEAD') {
  const { stdout } = await git(cwd, ['diff', '--name-status', `${base}...${rama}`]);
  return stdout.split('\n').filter(Boolean).map((linea) => {
    const [estadoArchivo, ...rutas] = linea.split('\t');
    return { estado: estadoArchivo[0], ruta: rutas[rutas.length - 1] };
  });
}

async function commits(cwd, base, rama) {
  const { stdout } = await git(cwd, ['log', '--format=%h%x1f%s%x1f%ci', `${base}..${rama}`], { permitirFallo: true });
  return stdout.split('\n').filter(Boolean).map((linea) => {
    const [sha, mensaje, fecha] = linea.split('\x1f');
    return { sha, mensaje, fecha };
  });
}

// ¿El último commit de la rama tiene descripción además del asunto?
async function tieneDescripcion(cwd, ref) {
  const r = await git(cwd, ['log', '-1', '--format=%b', ref], { permitirFallo: true });
  return r.codigo === 0 && Boolean(r.stdout.trim());
}

// Junta todos los commits de la rama (desde donde se separó de `base`) en uno solo con el mensaje dado.
// Si el commit falla (por ejemplo, un hook), deja la rama como estaba.
async function unificar(cwd, base, asunto, cuerpo) {
  const inicio = (await git(cwd, ['merge-base', base, 'HEAD'])).stdout.trim();
  const antes = (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
  await git(cwd, ['reset', '-q', '--soft', inicio]);
  try {
    const args = ['commit', '-q', ...(await sinHooks(cwd)), '-m', asunto];
    if (cuerpo) args.push('-m', cuerpo);
    await git(cwd, args, { timeoutMs: 180000 });
  } catch (e) {
    await git(cwd, ['reset', '-q', '--soft', antes]);
    throw e;
  }
  return shaActual(cwd);
}

// SHA completo de una rama o commit; null si no existe.
async function sha(cwd, ref) {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { permitirFallo: true });
  return r.codigo === 0 ? r.stdout.trim() : null;
}

async function baseComun(cwd, a, b) {
  return (await git(cwd, ['merge-base', a, b])).stdout.trim();
}

async function esAncestro(cwd, ancestro, descendiente) {
  return (await git(cwd, ['merge-base', '--is-ancestor', ancestro, descendiente], { permitirFallo: true })).codigo === 0;
}

// Rebasa la rama actual sobre `base`. Los conflictos en archivos que cumplen `tomarDeBase` (lo compilado,
// que después se vuelve a generar) se resuelven con la versión de `base`. Los demás los resuelve
// `resolver(archivos)` (la IA) si se indica: debe dejarlos sin marcas de conflicto y devolver true. Si no se
// pueden resolver, se aborta y la rama queda como estaba.
async function rebasar(cwd, base, tomarDeBase = () => false, resolver = null) {
  const dirRebase = path.resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', 'rebase-merge'])).stdout.trim());
  const enCurso = () => fs.existsSync(dirRebase);
  const ramaOriginal = await ramaActual(cwd);
  const shaOriginal = await sha(cwd, 'HEAD');
  const estabaLimpio = await limpio(cwd);
  // Si git se cortó a mitad de escribir archivos (uno estaba tomado), la carpeta vuelve exactamente a como estaba.
  // Solo si estaba limpia: así lo único que se deshace es lo que escribió git.
  const restaurar = async () => {
    if (!enCurso() && estabaLimpio) await volverA(cwd, ramaOriginal, shaOriginal);
  };
  const abortar = async () => {
    await gitReintentando(cwd, ['rebase', '--abort'], { permitirFallo: true });
    await restaurar();
  };
  const fallo = (r) => ({ ok: false, conflictos: [(r.stderr || r.stdout).trim().split('\n')[0]], bloqueo: esBloqueoPasajero(`${r.stderr}\n${r.stdout}`) });
  // --continue solo se repite si el archivo estaba tomado y el rebase sigue donde estaba.
  const continuar = async () => {
    for (let intento = 0; ; intento++) {
      const r = await git(cwd, ['-c', 'core.editor=true', 'rebase', '--continue'], { permitirFallo: true, timeoutMs: 300000 });
      if (r.codigo === 0 || intento >= ESPERAS_BLOQUEO.length || !esBloqueoPasajero(`${r.stderr}\n${r.stdout}`) || !enCurso()) return r;
      await esperar(ESPERAS_BLOQUEO[intento]);
    }
  };
  const resueltos = [];
  const resueltosIa = [];
  // Si no pudo ni empezar porque un archivo estaba tomado, se deja todo como estaba y se reintenta.
  let r;
  for (let intento = 0; ; intento++) {
    r = await git(cwd, ['rebase', base], { permitirFallo: true, timeoutMs: 300000 });
    if (r.codigo === 0 || enCurso() || intento >= ESPERAS_BLOQUEO.length || !esBloqueoPasajero(`${r.stderr}\n${r.stdout}`)) break;
    await restaurar();
    await esperar(ESPERAS_BLOQUEO[intento]);
  }
  try {
    for (let vuelta = 0; r.codigo !== 0 && vuelta < 20; vuelta++) {
      if (!enCurso()) {
        await restaurar();
        return fallo(r);
      }
      const conflictos = (await git(cwd, ['diff', '--name-only', '--diff-filter=U'], { permitirFallo: true })).stdout
        .split('\n').map((s) => s.trim()).filter(Boolean);
      if (!conflictos.length) {
        // Se detuvo sin conflictos (por ejemplo, un archivo tomado al escribir): se intenta seguir una vez más.
        r = await continuar();
        if (r.codigo === 0) break;
        await abortar();
        return fallo(r);
      }
      const deBase = conflictos.filter((f) => tomarDeBase(f));
      const otros = conflictos.filter((f) => !tomarDeBase(f));
      if (deBase.length) {
        // En un rebase, "ours" es la rama sobre la que se rebasa (base).
        await gitReintentando(cwd, ['checkout', '--ours', '--', ...deBase]);
        await gitReintentando(cwd, ['add', '--', ...deBase]);
        resueltos.push(...deBase);
      }
      if (otros.length) {
        const ok = resolver ? await resolver(otros) : false;
        if (!ok) {
          await abortar();
          return { ok: false, conflictos: otros };
        }
        // -A: si la IA decidió que un archivo no debe existir (lo borró una de las ramas), queda borrado.
        await gitReintentando(cwd, ['add', '-A', '--', ...otros]);
        resueltosIa.push(...otros);
      }
      r = await continuar();
    }
  } catch (e) {
    // Nunca dejar el proyecto a mitad de un rebase: vuelve a la rama como estaba.
    if (enCurso()) await abortar();
    else await restaurar();
    throw e;
  }
  if (r.codigo !== 0) {
    if (enCurso()) await abortar();
    else await restaurar();
    return { ok: false, conflictos: ['el rebase no terminó'], bloqueo: esBloqueoPasajero(`${r.stderr}\n${r.stdout}`) };
  }
  return { ok: true, resueltos, resueltosIa };
}

// Commits de `desde..hasta` que tocaron esos archivos (lo nuevo de tu rama que chocó con la de la IA).
async function commitsQueTocan(cwd, desde, hasta, rutas) {
  const { stdout } = await git(cwd, ['log', '--format=%h%x1f%s%x1f%an', `${desde}..${hasta}`, '--', ...rutas], { permitirFallo: true });
  return stdout.split('\n').filter(Boolean).map((linea) => {
    const [sha, mensaje, autor] = linea.split('\x1f');
    return { sha, mensaje, autor };
  });
}

// Mueve una rama que no está en uso a otro commit, solo si sigue donde se esperaba.
async function moverRama(cwd, rama, nuevo, esperado) {
  await git(cwd, ['update-ref', `refs/heads/${rama}`, nuevo, esperado]);
}

async function avanzarRapido(cwd, rama) {
  await git(cwd, ['merge', '--ff-only', '-q', rama]);
}

// Agrega esos archivos al último commit (sin cambiar su mensaje). false si no había nada que agregar.
async function enmendar(cwd, rutas) {
  await git(cwd, ['add', '-A', '--', ...rutas]);
  const sinCambios = (await git(cwd, ['diff', '--cached', '--quiet'], { permitirFallo: true })).codigo === 0;
  if (sinCambios) return false;
  await git(cwd, ['commit', '-q', '--amend', '--no-edit', ...(await sinHooks(cwd))], { timeoutMs: 180000 });
  return true;
}

// ¿Algún remoto ya tiene ese commit? Lo sabe git desde tu último push o fetch: no se conecta a nada.
async function estaEnRemoto(cwd, commit) {
  const r = await git(cwd, ['branch', '-r', '--contains', commit], { permitirFallo: true });
  return r.codigo === 0 && Boolean(r.stdout.trim());
}

// Deshace los cambios sin commitear de esos archivos versionados.
async function descartar(cwd, rutas) {
  for (let i = 0; i < rutas.length; i += 100) {
    await gitReintentando(cwd, ['checkout', '-q', '--', ...rutas.slice(i, i + 100)]);
  }
}

// Contenido de un archivo en una rama o commit; null si no existe ahí.
async function contenidoEn(cwd, ref, ruta) {
  const r = await git(cwd, ['show', `${ref}:${ruta}`], { permitirFallo: true });
  return r.codigo === 0 ? r.stdout : null;
}

// Números de línea (en la versión de la rama) que la rama agregó o modificó en `ruta` respecto de `base`.
async function lineasCambiadas(cwd, base, ruta, rama = 'HEAD') {
  const r = await git(cwd, ['diff', '-U0', '--no-color', `${base}...${rama}`, '--', ruta], { permitirFallo: true });
  const lineas = new Set();
  for (const m of r.stdout.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const desde = Number(m[1]);
    const cuantas = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < cuantas; i++) lineas.add(desde + i);
  }
  return lineas;
}

async function diff(cwd, base, rama) {
  const stat = (await git(cwd, ['diff', '--stat', `${base}...${rama}`], { permitirFallo: true })).stdout;
  const completo = (await git(cwd, ['diff', `${base}...${rama}`], { permitirFallo: true })).stdout;
  return { stat, diff: completo };
}

module.exports = {
  ramaActual, shaActual, estado, existeRama, ramasLocales, ramasIa, crearRama, ramaEn, cambiar, limpio,
  eliminarRama, soltar, crearCopia, ignoradosRaiz, confirmar, confirmarRutas, contarCommits, archivosCambiados, commits, diff, contenidoEn, unificar, descartar,
  lineasCambiadas,
  sha, baseComun, esAncestro, rebasar, commitsQueTocan, moverRama, avanzarRapido, enmendar, estaEnRemoto, tieneDescripcion,
  esBloqueoPasajero,
};
