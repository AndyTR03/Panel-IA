// Copias de trabajo: se crean con git worktree, reciben los archivos sin versionar que el proyecto necesita (.env,
// vendor…) y sus propios node_modules.
const fs = require('fs');
const path = require('path');
const { configProyecto } = require('../config');
const { entornoConRuta, recortar } = require('../util');
const git = require('../git');
const tareas = require('../tareas');
const { dirNodeLaragon } = require('../php');
const crypto = require('crypto');
const { dirCopia } = require('./puestos');
const { avisar, ejecutarDeTarea } = require('./comun');

// Lo que git no versiona pero el proyecto necesita (.env, vendor, node_modules…): las carpetas se enlazan
// (junction, no ocupan espacio) y los archivos chicos se copian, de nuevo si cambian en tu carpeta.
const MAX_ARCHIVO_COPIA = 2 * 1024 * 1024;
const existe = (ruta) => { try { fs.lstatSync(ruta); return true; } catch { return false; } };

async function asegurarCopia(t, proyecto, senal = null) {
  const dir = dirCopia(proyecto.nombre, t.puesto || 1);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    tareas.registrar(t.id, t.etapaActual || 'investigar', 'info', `Creando la copia de trabajo en ${dir} (solo la primera vez; tarda un poco).`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await git.crearCopia(proyecto.dir, dir, t.ramaBase);
  }
  for (const entrada of await git.ignoradosRaiz(proyecto.dir)) {
    const nombre = entrada.replace(/\/$/, '');
    if (nombre === 'node_modules') continue;
    const origen = path.join(proyecto.dir, nombre);
    const destino = path.join(dir, nombre);
    let info;
    try { info = fs.statSync(origen); } catch { continue; }
    if (info.isDirectory()) {
      if (!existe(destino)) fs.symlinkSync(origen, destino, 'junction');
    } else if (info.size <= MAX_ARCHIVO_COPIA) {
      const actual = existe(destino) ? fs.statSync(destino) : null;
      if (!actual || actual.mtimeMs < info.mtimeMs) fs.copyFileSync(origen, destino);
    }
  }
  await instalarPaquetes(t, proyecto, dir, senal);
}

// La copia tiene su propio node_modules: así puedes cambiar de Node o reinstalar paquetes en tu carpeta
// sin romper la compilación de las tareas. Se reinstala cuando cambia el package-lock.json.
async function instalarPaquetes(t, proyecto, dir, senal = null) {
  const lock = path.join(dir, 'package-lock.json');
  if (!fs.existsSync(lock)) return;
  const destino = path.join(dir, 'node_modules');
  if (existe(destino) && fs.lstatSync(destino).isSymbolicLink()) fs.unlinkSync(destino); // enlace viejo a tu carpeta
  const marca = path.join(destino, '.panel-lock');
  const firma = crypto.createHash('sha1').update(fs.readFileSync(lock)).digest('hex');
  if (existe(marca) && fs.readFileSync(marca, 'utf8') === firma) return;
  tareas.registrar(t.id, t.etapaActual || 'investigar', 'info', 'Instalando los paquetes de npm en la copia de trabajo (npm ci, tarda unos minutos)…');
  const env = entornoConRuta(process.env, dirNodeLaragon(configProyecto(proyecto.nombre).node));
  const r = await ejecutarDeTarea(senal, 'npm ci', [], { cwd: dir, shell: true, env, timeoutMs: 30 * 60000 });
  if (r.codigo !== 0) {
    avisar(t, `No se pudieron instalar los paquetes de npm en la copia de trabajo (npm ci): ${recortar(`${r.stdout}\n${r.stderr}`.trim(), 400)}`);
    return;
  }
  fs.writeFileSync(marca, firma);
}

module.exports = { asegurarCopia };
