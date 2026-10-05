const { ejecutar } = require('./util');

async function git(cwd, args, { permitirFallo = false, timeoutMs = 60000 } = {}) {
  const r = await ejecutar('git', ['-c', 'core.quotepath=off', ...args], { cwd, timeoutMs });
  if (r.codigo !== 0 && !permitirFallo) {
    throw new Error(`git ${args.join(' ')} falló: ${(r.stderr || r.stdout).trim()}`);
  }
  return r;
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

async function cambiar(cwd, rama) {
  await git(cwd, ['checkout', '-q', rama]);
}

async function eliminarRama(cwd, rama) {
  await git(cwd, ['branch', '-D', rama]);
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
  await git(cwd, ['commit', '-q', '-m', mensaje], { timeoutMs: 180000 });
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
    const args = ['commit', '-q', '-m', asunto];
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
// que después se vuelve a generar) se resuelven con la versión de `base`. Si queda otro conflicto, se
// aborta y la rama queda como estaba.
async function rebasar(cwd, base, tomarDeBase = () => false) {
  const continuar = () => git(cwd, ['-c', 'core.editor=true', 'rebase', '--continue'], { permitirFallo: true, timeoutMs: 300000 });
  let r = await git(cwd, ['rebase', base], { permitirFallo: true, timeoutMs: 300000 });
  const resueltos = [];
  for (let vuelta = 0; r.codigo !== 0 && vuelta < 20; vuelta++) {
    const conflictos = (await git(cwd, ['diff', '--name-only', '--diff-filter=U'], { permitirFallo: true })).stdout
      .split('\n').map((s) => s.trim()).filter(Boolean);
    const otros = conflictos.filter((f) => !tomarDeBase(f));
    if (!conflictos.length || otros.length) {
      await git(cwd, ['rebase', '--abort'], { permitirFallo: true });
      return { ok: false, conflictos: otros.length ? otros : [(r.stderr || r.stdout).trim().split('\n')[0]] };
    }
    // En un rebase, "ours" es la rama sobre la que se rebasa (base).
    await git(cwd, ['checkout', '--ours', '--', ...conflictos]);
    await git(cwd, ['add', '--', ...conflictos]);
    resueltos.push(...conflictos);
    r = await continuar();
  }
  if (r.codigo !== 0) {
    await git(cwd, ['rebase', '--abort'], { permitirFallo: true });
    return { ok: false, conflictos: ['el rebase no terminó'] };
  }
  return { ok: true, resueltos };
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
  await git(cwd, ['commit', '-q', '--amend', '--no-edit'], { timeoutMs: 180000 });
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
    await git(cwd, ['checkout', '-q', '--', ...rutas.slice(i, i + 100)]);
  }
}

// Contenido de un archivo en una rama o commit; null si no existe ahí.
async function contenidoEn(cwd, ref, ruta) {
  const r = await git(cwd, ['show', `${ref}:${ruta}`], { permitirFallo: true });
  return r.codigo === 0 ? r.stdout : null;
}

async function diff(cwd, base, rama) {
  const stat = (await git(cwd, ['diff', '--stat', `${base}...${rama}`], { permitirFallo: true })).stdout;
  const completo = (await git(cwd, ['diff', `${base}...${rama}`], { permitirFallo: true })).stdout;
  return { stat, diff: completo };
}

module.exports = {
  ramaActual, shaActual, estado, existeRama, ramasLocales, ramasIa, crearRama, cambiar,
  eliminarRama, confirmar, contarCommits, archivosCambiados, commits, diff, contenidoEn, unificar, descartar,
  sha, baseComun, esAncestro, rebasar, moverRama, avanzarRapido, enmendar, estaEnRemoto, tieneDescripcion,
};
