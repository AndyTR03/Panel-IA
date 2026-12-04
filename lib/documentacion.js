// Documentación funcional del sistema (por ejemplo, el manual de usuario en Docusaurus de docu-mi-sistema): qué
// hace cada módulo, cómo lo usa el cliente y sus reglas. El panel arma un índice por módulo sin gastar tokens; los
// agentes que analizan lo reciben y eligen las páginas del módulo que toca el pedido, que reciben los demás.
// Sale de un repo de "Repos que puede editar" o "Repos que solo puede leer" con nombre de documentación, o de
// "documentacion" en config/proyectos.json (carpeta relativa a www).
const fs = require('fs');
const path = require('path');
const { config, configProyecto } = require('./config');

const IGNORAR = new Set(['node_modules', 'build', 'static', 'src', 'i18n', 'blog', '.git', '.docusaurus']);
const ES_PAGINA = /\.mdx?$/i;
const PARECE_DOCUMENTACION = /doc|manual|wiki|ayuda/i;
const VIGENCIA_MS = 60 * 1000;
const cache = new Map(); // carpeta -> { fecha, indice }

function contarPaginas(dir, profundidad = 0) {
  let total = 0;
  let entradas;
  try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entradas) {
    if (e.isDirectory() && !IGNORAR.has(e.name) && profundidad < 3) total += contarPaginas(path.join(dir, e.name), profundidad + 1);
    else if (e.isFile() && ES_PAGINA.test(e.name) && !/^readme\.md$/i.test(e.name)) total++;
    if (total >= 3) return total;
  }
  return total;
}

// Carpeta de la documentación del proyecto, o null si no tiene.
function carpeta(nombre) {
  const cfg = configProyecto(nombre);
  if (cfg.documentacion) {
    const dir = path.resolve(config.www, cfg.documentacion);
    return fs.existsSync(dir) ? dir : null;
  }
  const repos = [...new Set([...(cfg.editables || []), ...(cfg.relacionados || [])])].filter((r) => PARECE_DOCUMENTACION.test(r));
  for (const repo of repos) {
    for (const sub of ['docs', '.']) {
      const dir = path.join(config.www, repo, sub);
      if (contarPaginas(dir) >= 3) return path.resolve(dir);
    }
  }
  return null;
}

const quitarComillas = (s) => String(s || '').trim().replace(/^(['"])(.*)\1$/, '$2');

// Título, posición y resumen de una página (frontmatter de Docusaurus, primer título y primer párrafo).
function leerPagina(archivo) {
  let texto;
  try { texto = fs.readFileSync(archivo, 'utf8'); } catch { return null; }
  const meta = {};
  const fm = texto.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    for (const linea of fm[1].split(/\r?\n/)) {
      const m = linea.match(/^(title|sidebar_label|sidebar_position|description):\s*(.+)$/);
      if (m) meta[m[1]] = quitarComillas(m[2]);
    }
    texto = texto.slice(fm[0].length);
  }
  const titulo = meta.title || (texto.match(/^#\s+(.+)$/m) || [])[1] || path.basename(archivo).replace(ES_PAGINA, '');
  const parrafo = texto.split(/\r?\n/).map((l) => l.trim())
    .find((l) => l && !/^(#|:::|import |export |<|!\[|\||-{3}|```)/.test(l));
  const resumen = meta.description || String(parrafo || '').replace(/\*\*|\[([^\]]*)\]\([^)]*\)/g, '$1');
  return { titulo: titulo.trim(), posicion: Number(meta.sidebar_position) || 999, resumen: resumen.length > 160 ? `${resumen.slice(0, 160)}…` : resumen };
}

function leerCategoria(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, '_category_.json'), 'utf8'));
    return { etiqueta: c.label || null, posicion: Number(c.position) || 999, descripcion: (c.link && c.link.description) || c.description || '' };
  } catch {
    return { etiqueta: null, posicion: 999, descripcion: '' };
  }
}

// Páginas de una carpeta y sus subcarpetas, con la ruta relativa a la raíz de la documentación.
function recorrer(raiz, dir, lista) {
  let entradas;
  try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entradas) {
    const completa = path.join(dir, e.name);
    if (e.isDirectory() && !IGNORAR.has(e.name)) recorrer(raiz, completa, lista);
    else if (e.isFile() && ES_PAGINA.test(e.name) && !/^readme\.md$/i.test(e.name)) {
      const p = leerPagina(completa);
      if (p) lista.push({ ruta: path.relative(raiz, completa).replace(/\\/g, '/'), ...p });
    }
  }
}

// { dir, nombre, total, generales: [páginas sueltas de la raíz], modulos: [{ carpeta, etiqueta, descripcion, paginas }] }
function indice(nombre) {
  const dir = carpeta(nombre);
  if (!dir) return null;
  const guardado = cache.get(dir);
  if (guardado && Date.now() - guardado.fecha < VIGENCIA_MS) return guardado.indice;
  const generales = [];
  const modulos = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const completa = path.join(dir, e.name);
    if (e.isFile() && ES_PAGINA.test(e.name) && !/^readme\.md$/i.test(e.name)) {
      const p = leerPagina(completa);
      if (p) generales.push({ ruta: e.name, ...p });
    } else if (e.isDirectory() && !IGNORAR.has(e.name)) {
      const paginas = [];
      recorrer(dir, completa, paginas);
      if (!paginas.length) continue;
      const cat = leerCategoria(completa);
      paginas.sort((a, b) => a.ruta.split('/').length - b.ruta.split('/').length || a.posicion - b.posicion || a.ruta.localeCompare(b.ruta));
      modulos.push({ carpeta: e.name, etiqueta: cat.etiqueta || e.name, descripcion: cat.descripcion, posicion: cat.posicion, paginas });
    }
  }
  generales.sort((a, b) => a.posicion - b.posicion);
  modulos.sort((a, b) => a.posicion - b.posicion || a.carpeta.localeCompare(b.carpeta));
  const resultado = {
    dir,
    nombre: path.relative(config.www, dir).replace(/\\/g, '/') || path.basename(dir),
    total: generales.length + modulos.reduce((s, m) => s + m.paginas.length, 0),
    generales,
    modulos,
  };
  cache.set(dir, { fecha: Date.now(), indice: resultado });
  return resultado;
}

// Índice para los agentes que analizan: cada módulo con su descripción y los títulos de sus páginas.
function textoIndice(idx) {
  const lineas = [
    `Carpeta: ${idx.dir} (${idx.total} páginas). Para leer una página usa Read con la carpeta delante; para buscar una palabra en todo el manual, Grep en esa carpeta.`,
  ];
  if (idx.generales.length) lineas.push(`Generales: ${idx.generales.map((p) => `${p.titulo} (\`${p.ruta}\`)`).join(' · ')}`);
  for (const m of idx.modulos) {
    lineas.push('', `### ${m.etiqueta} (\`${m.carpeta}/\`)${m.descripcion ? `: ${m.descripcion}` : ''}`);
    lineas.push(m.paginas.map((p) => `${p.titulo} (\`${p.ruta.slice(m.carpeta.length + 1)}\`)`).join(' · '));
  }
  return lineas.join('\n');
}

// Ruta de una página dentro de la documentación ("ventas/nuevo.md" o con la carpeta completa); null si no existe ahí.
function normalizarRuta(idx, ruta) {
  const limpia = String(ruta || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!limpia) return null;
  const completa = path.isAbsolute(limpia) ? path.resolve(limpia) : path.resolve(idx.dir, limpia);
  const relativa = path.relative(idx.dir, completa).replace(/\\/g, '/');
  if (relativa.startsWith('..') || !ES_PAGINA.test(relativa) || !fs.existsSync(completa)) {
    // A veces la nombran con el repo delante (docu-mi-sistema/docs/ventas/nuevo.md).
    const desdeWww = path.resolve(config.www, limpia);
    const otra = path.relative(idx.dir, desdeWww).replace(/\\/g, '/');
    return !otra.startsWith('..') && ES_PAGINA.test(otra) && fs.existsSync(desdeWww) ? otra : null;
  }
  return relativa;
}

// Contenido de las páginas elegidas, sin el frontmatter, recortado para no llenar el contexto.
function contenidoPaginas(idx, rutas, { porPagina = 6000, total = 16000 } = {}) {
  const bloques = [];
  let usado = 0;
  for (const ruta of rutas) {
    if (usado >= total) break;
    let texto;
    try { texto = fs.readFileSync(path.join(idx.dir, ruta), 'utf8'); } catch { continue; }
    texto = texto.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^(import|export) .*$/gm, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '(captura: $1)').replace(/\n{3,}/g, '\n\n').trim();
    const max = Math.min(porPagina, total - usado);
    if (texto.length > max) texto = `${texto.slice(0, max)}\n[…recortada: el resto está en ${path.join(idx.dir, ruta)}]`;
    usado += texto.length;
    bloques.push(`### ${ruta}\n${texto}`);
  }
  return bloques.join('\n\n');
}

module.exports = { carpeta, indice, textoIndice, normalizarRuta, contenidoPaginas };
