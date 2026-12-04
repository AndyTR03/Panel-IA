// Qué pantallas abrir en el navegador según lo que cambió la rama (proyectos Laravel), sin tokens:
// - un controlador → las rutas GET de los métodos que cambiaron (o las pantallas de ese controlador);
// - una vista Blade → los controladores que la devuelven (subiendo por @include/@extends si es un parcial);
// - un componente Vue → las vistas Blade que lo usan (subiendo por los componentes que lo importan).
// Así también se prueban las otras pantallas que usan lo mismo, no solo la del issue.
const fs = require('fs');
const path = require('path');
const { ejecutar } = require('./util');

const { RUTAS_LARAVEL } = require('./herramientas');
const IGNORAR = new Set(['node_modules', 'vendor', '.git', 'storage', 'public', 'bootstrap', 'tests', '.idea', '.vscode', 'dist']);

function listar(dir, filtro, acumulado = [], profundidad = 10) {
  if (profundidad < 0) return acumulado;
  let entradas = [];
  try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acumulado; }
  for (const e of entradas) {
    if (e.name.startsWith('.')) continue;
    const completo = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!IGNORAR.has(e.name.toLowerCase())) listar(completo, filtro, acumulado, profundidad - 1);
    } else if (filtro(e.name)) {
      acumulado.push(completo);
    }
  }
  return acumulado;
}

const rel = (raiz, archivo) => path.relative(raiz, archivo).replace(/\\/g, '/');
const leer = (archivo) => { try { return fs.readFileSync(archivo, 'utf8'); } catch { return ''; } };

async function rutasDelProyecto(cwd, phpExe, env) {
  const r = await ejecutar(phpExe, [RUTAS_LARAVEL, cwd], { cwd, env, timeoutMs: 60000 });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}

// Clase (con namespace) y métodos con su línea de inicio.
function clasePhp(contenido) {
  const ns = (contenido.match(/^\s*namespace\s+([\w\\]+)\s*;/m) || [])[1];
  const clase = (contenido.match(/^\s*(?:final\s+|abstract\s+)?class\s+(\w+)/m) || [])[1];
  const metodos = [];
  contenido.split(/\r?\n/).forEach((linea, i) => {
    const m = linea.match(/function\s+(\w+)\s*\(/);
    if (m) metodos.push({ nombre: m[1], linea: i + 1 });
  });
  return { fqcn: clase ? (ns ? `${ns}\\${clase}` : clase) : null, metodos };
}

const metodoEnLinea = (metodos, linea) => {
  let actual = null;
  for (const m of metodos) if (m.linea <= linea) actual = m;
  return actual ? actual.nombre : null;
};

// resources/views/a/b.blade.php → a.b ; modules/Mod/Resources/views/a.blade.php → mod::a
function nombreVista(ruta) {
  let m = ruta.match(/^resources\/views\/(.+)\.blade\.php$/i);
  if (m) return [m[1].replace(/\//g, '.')];
  m = ruta.match(/^modules\/([^/]+)\/Resources\/views\/(.+)\.blade\.php$/i);
  if (m) return [`${m[1].toLowerCase()}::${m[2].replace(/\//g, '.')}`, `${m[1]}::${m[2].replace(/\//g, '.')}`];
  return [];
}

function crearIndice(cwd) {
  const php = [
    ...listar(path.join(cwd, 'app'), (n) => n.endsWith('.php')),
    ...listar(path.join(cwd, 'modules'), (n) => n.endsWith('.php') && !n.endsWith('.blade.php')),
    ...listar(path.join(cwd, 'Modules'), (n) => n.endsWith('.php') && !n.endsWith('.blade.php')),
  ].filter((f) => /Controller/i.test(f));
  const blades = [
    ...listar(path.join(cwd, 'resources', 'views'), (n) => n.endsWith('.blade.php')),
    ...listar(path.join(cwd, 'modules'), (n) => n.endsWith('.blade.php')),
  ];
  const js = [
    ...listar(path.join(cwd, 'resources'), (n) => /\.(vue|js|ts)$/.test(n)),
    ...listar(path.join(cwd, 'modules'), (n) => /\.(vue|js|ts)$/.test(n)),
  ];
  return { php, blades, js, contenido: new Map() };
}

function contenidoDe(indice, archivo) {
  if (!indice.contenido.has(archivo)) indice.contenido.set(archivo, leer(archivo));
  return indice.contenido.get(archivo);
}

// Componentes registrados por nombre (Vue.component('x', ...) o 'x': () => import('...vue')) e importaciones entre .vue.
function grafoVue(cwd, indice) {
  const registro = new Map(); // archivo .vue → [etiquetas]
  const importadoPor = new Map(); // archivo .vue → [archivos que lo importan]
  const reRegistro = /['"]([a-z][\w-]*-[\w-]+)['"]\s*(?::|,)\s*(?:\(\)\s*=>\s*import\(|require\(|import\()\s*['"]([^'"]+\.vue)['"]/g;
  const reVue = /['"]((?:\.{1,2}\/|@\/)[^'"\n]+\.vue)['"]/g;
  for (const archivo of indice.js) {
    const texto = contenidoDe(indice, archivo);
    if (!texto.includes('.vue')) continue;
    const dir = path.dirname(archivo);
    for (const m of texto.matchAll(reRegistro)) {
      const destino = path.resolve(dir, m[2]);
      registro.set(destino, [...(registro.get(destino) || []), m[1]]);
    }
    for (const m of texto.matchAll(reVue)) {
      if (m[1].startsWith('@/')) continue;
      const destino = path.resolve(dir, m[1]);
      importadoPor.set(destino, [...(importadoPor.get(destino) || []), archivo]);
    }
  }
  return { registro, importadoPor };
}

// Etiquetas de los componentes registrados que usan (directa o indirectamente) este .vue.
function etiquetasDeVue(archivo, grafo) {
  const etiquetas = new Set();
  const vistos = new Set();
  let nivel = [archivo];
  for (let profundidad = 0; profundidad < 5 && nivel.length; profundidad++) {
    const siguiente = [];
    for (const f of nivel) {
      const clave = path.resolve(f);
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      for (const e of grafo.registro.get(clave) || []) etiquetas.add(e);
      siguiente.push(...(grafo.importadoPor.get(clave) || []).filter((x) => x.endsWith('.vue')));
    }
    nivel = siguiente;
  }
  return [...etiquetas];
}

// Controladores (clase@método) que devuelven alguna de estas vistas.
function accionesDeVistas(cwd, indice, vistas) {
  const acciones = new Set();
  if (!vistas.length) return acciones;
  const patrones = vistas.map((v) => new RegExp(`['"]${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`));
  for (const archivo of indice.php) {
    const texto = contenidoDe(indice, archivo);
    if (!patrones.some((p) => p.test(texto))) continue;
    const { fqcn, metodos } = clasePhp(texto);
    if (!fqcn) continue;
    texto.split(/\r?\n/).forEach((linea, i) => {
      if (patrones.some((p) => p.test(linea))) {
        const metodo = metodoEnLinea(metodos, i + 1);
        if (metodo) acciones.add(`${fqcn}@${metodo}`);
      }
    });
  }
  return acciones;
}

// Vistas que incluyen o extienden a esta (para subir desde un parcial hasta la pantalla).
function vistasQueUsan(cwd, indice, vistas) {
  const padres = new Set();
  const patrones = vistas.map((v) => new RegExp(`@(?:include|includeIf|includeWhen|extends|component|each)\\(\\s*['"]${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`));
  for (const archivo of indice.blades) {
    if (patrones.some((p) => p.test(contenidoDe(indice, archivo)))) for (const n of nombreVista(rel(cwd, archivo))) padres.add(n);
  }
  return [...padres];
}

// Vistas Blade donde aparece alguna de estas etiquetas de componente.
function vistasConEtiquetas(cwd, indice, etiquetas) {
  const vistas = new Set();
  if (!etiquetas.length) return vistas;
  const patrones = etiquetas.map((e) => new RegExp(`<${e}[\\s>/]`));
  for (const archivo of indice.blades) {
    if (patrones.some((p) => p.test(contenidoDe(indice, archivo)))) for (const n of nombreVista(rel(cwd, archivo))) vistas.add(n);
  }
  return vistas;
}

/**
 * @param {object} op
 * @param {string} op.cwd
 * @param {string} op.phpExe
 * @param {{ruta: string, estado: string}[]} op.cambiados
 * @param {(ruta: string) => Promise<Set<number>>} op.lineas  Líneas cambiadas de un archivo
 * @param {string[]} op.sugeridas  Rutas que pidió el plan o que ya se probaron en esta tarea
 * @param {string} [op.host]  Host de la empresa de prueba (las rutas de otro dominio no se abren)
 * @param {number} [op.maximo]
 * @returns {Promise<{ruta: string, motivo: string}[]>}
 */
async function elegir({ cwd, phpExe, env, cambiados, lineas, sugeridas = [], host, maximo = 6 }) {
  const elegidas = [];
  const agregar = (ruta, motivo) => {
    const limpia = `/${String(ruta || '').replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, '')}`.replace(/\/+$/, '') || '/';
    if (limpia.includes('{') || elegidas.some((e) => e.ruta === limpia)) return;
    elegidas.push({ ruta: limpia, motivo });
  };
  for (const s of sugeridas) agregar(s.ruta || s, s.motivo || 'la pidió el plan');

  const rutas = await rutasDelProyecto(cwd, phpExe, env);
  if (!rutas) return elegidas.slice(0, maximo);
  const abribles = rutas.filter((r) => r.metodos.includes('GET') && !r.uri.includes('{') && !/^api(\/|$)/.test(r.uri)
    && (!r.dominio || r.dominio === host) && !(r.middleware || []).includes('api'));
  const porAccion = new Map();
  for (const r of abribles) if (r.accion) porAccion.set(r.accion, [...(porAccion.get(r.accion) || []), r]);
  const indice = crearIndice(cwd);
  const deAccion = (accion, motivo) => {
    for (const r of porAccion.get(accion) || []) agregar(r.uri, motivo);
  };
  // Pantallas de un controlador: sus rutas GET sin parámetros que devuelven una vista.
  const pantallasDeControlador = (archivo, fqcn, metodos, motivo) => {
    const texto = contenidoDe(indice, archivo);
    const lineasTexto = texto.split(/\r?\n/);
    for (const m of metodos) {
      const fin = (metodos.find((x) => x.linea > m.linea) || { linea: lineasTexto.length + 1 }).linea;
      if (/\bview\(/.test(lineasTexto.slice(m.linea - 1, fin - 1).join('\n'))) deAccion(`${fqcn}@${m.nombre}`, motivo);
    }
  };

  const vistasCambiadas = [];
  const etiquetas = new Set();
  let grafo = null;
  for (const f of cambiados.filter((x) => x.estado !== 'D')) {
    const completo = path.join(cwd, f.ruta);
    if (/\.blade\.php$/i.test(f.ruta)) {
      vistasCambiadas.push(...nombreVista(f.ruta));
    } else if (/\.php$/i.test(f.ruta) && /Controller/i.test(f.ruta)) {
      const { fqcn, metodos } = clasePhp(contenidoDe(indice, completo));
      if (!fqcn) continue;
      const tocadas = f.estado === 'A' ? null : await lineas(f.ruta);
      const cambiadosMetodos = new Set(tocadas ? [...tocadas].map((l) => metodoEnLinea(metodos, l)).filter(Boolean) : metodos.map((m) => m.nombre));
      const antes = elegidas.length;
      for (const m of cambiadosMetodos) deAccion(`${fqcn}@${m}`, `cambió ${path.basename(f.ruta)} (${m})`);
      // Un endpoint sin pantalla propia (records, store…): se prueban las pantallas del mismo controlador.
      if (elegidas.length === antes) pantallasDeControlador(completo, fqcn, metodos, `pantalla de ${path.basename(f.ruta)}, que cambió`);
    } else if (/\.vue$/i.test(f.ruta)) {
      grafo = grafo || grafoVue(cwd, indice);
      for (const e of etiquetasDeVue(completo, grafo)) etiquetas.add(e);
    }
  }
  // Vue → vistas que usan sus componentes; parciales Blade → vistas que los incluyen.
  const vistas = new Set([...vistasCambiadas, ...vistasConEtiquetas(cwd, indice, [...etiquetas])]);
  const TOPE_VISTAS = 40; // un layout lo usan cientos de vistas: con unas pocas basta para encontrar pantallas
  let nivel = [...vistas];
  for (let profundidad = 0; profundidad < 2 && nivel.length; profundidad++) {
    const padres = vistasQueUsan(cwd, indice, nivel).filter((v) => !vistas.has(v)).slice(0, Math.max(0, TOPE_VISTAS - vistas.size));
    padres.forEach((v) => vistas.add(v));
    nivel = padres;
  }
  for (const accion of accionesDeVistas(cwd, indice, [...vistas].slice(0, TOPE_VISTAS))) deAccion(accion, `usa una vista o componente que cambió (${accion.split('\\').pop()})`);
  return elegidas.slice(0, maximo);
}

module.exports = { elegir, rutasDelProyecto, nombreVista };
