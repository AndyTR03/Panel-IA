// Mapa del sistema: índice de lo que ya existe en el proyecto (pantallas del menú → ruta → controlador),
// generado leyendo archivos, sin arrancar la aplicación ni gastar tokens. Sirve para que la IA sepa qué
// hay antes de decidir crear algo nuevo, y con los mismos nombres que ve el cliente en el menú.
const fs = require('fs');
const path = require('path');
const { config } = require('./config');

const IGNORAR = new Set(['node_modules', 'vendor', '.git', 'storage', 'public', 'bootstrap', 'tests', '.idea', '.vscode']);
const LIMITE_ARCHIVOS = 4000;

// Lista archivos bajo `dir` (hasta `profundidad` niveles) que cumplen `filtro`.
function buscar(dir, filtro, profundidad = 6, acumulado = []) {
  if (profundidad < 0 || acumulado.length >= LIMITE_ARCHIVOS) return acumulado;
  let entradas = [];
  try { entradas = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acumulado; }
  for (const e of entradas) {
    if (e.name.startsWith('.') && e.name !== '.') continue;
    const completo = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!IGNORAR.has(e.name.toLowerCase())) buscar(completo, filtro, profundidad - 1, acumulado);
    } else if (filtro(completo, e.name)) {
      acumulado.push(completo);
    }
  }
  return acumulado;
}

const relativa = (raiz, archivo) => path.relative(raiz, archivo).replace(/\\/g, '/');

// Texto visible de un enlace del menú: sin etiquetas HTML, comentarios ni ecos de Blade.
function textoVisible(html) {
  return html
    .replace(/\{\{--[\s\S]*?--\}\}/g, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<span[^>]*badge[\s\S]*?<\/span>/gi, ' ')
    .replace(/\{\{[\s\S]*?\}\}|\{!![\s\S]*?!!\}/g, ' ')
    .replace(/@\w+(\([^)]*\))?/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- Laravel: rutas con nombre y menú en Blade ----------

function rutasLaravel(raiz) {
  const archivos = [
    ...buscar(path.join(raiz, 'routes'), (f) => f.endsWith('.php'), 2),
    ...['modules', 'Modules'].flatMap((m) => buscar(path.join(raiz, m), (f) => /[\\/]Routes[\\/][^\\/]+\.php$/i.test(f), 3)),
  ];
  const rutas = new Map();
  const patron = /Route::(get|post|put|patch|delete|any|match|resource|apiResource)\s*\(\s*(?:\[[^\]]*\]\s*,\s*)?['"]([^'"]*)['"]\s*,\s*(?:['"]([^'"]+)['"]|\[\s*([\w\\]+)::class\s*,\s*['"](\w+)['"]\s*\]|function)[\s\S]*?->name\(\s*['"]([^'"]+)['"]\s*\)/;
  for (const archivo of [...new Set(archivos)]) {
    let lineas;
    try { lineas = fs.readFileSync(archivo, 'utf8').split(/\r?\n/); } catch { continue; }
    lineas.forEach((linea, i) => {
      if (!linea.includes('->name(')) return;
      const m = linea.match(patron);
      if (!m) return;
      const accion = m[3] || (m[4] ? `${m[4].split('\\').pop()}@${m[5]}` : 'closure');
      rutas.set(m[6], { nombre: m[6], metodo: m[1].toUpperCase(), uri: m[2], accion, archivo: `${relativa(raiz, archivo)}:${i + 1}` });
    });
  }
  return rutas;
}

function menuLaravel(raiz) {
  const archivos = [
    ...buscar(path.join(raiz, 'resources', 'views'), (f, n) => n.endsWith('.blade.php') && /sidebar|menu|nav/i.test(n), 6),
    ...['modules', 'Modules'].flatMap((m) => buscar(path.join(raiz, m), (f, n) => n.endsWith('.blade.php') && /sidebar|menu/i.test(n), 6)),
  ];
  const pantallas = [];
  for (const archivo of archivos) {
    let html;
    try { html = fs.readFileSync(archivo, 'utf8'); } catch { continue; }
    // Lo comentado no aparece en el menú real: se quita antes de leerlo.
    html = html.replace(/\{\{--[\s\S]*?--\}\}/g, '').replace(/<!--[\s\S]*?-->/g, '');
    // Recorre en orden: cabeceras de sección (href="#" + <span>) y enlaces a rutas con nombre.
    const patron = /href="#"[^>]*>([\s\S]{0,2500}?)<\/a>|href="\{\{\s*route\(\s*['"]([^'"]+)['"][^}]*\}\}"[^>]*>([\s\S]*?)<\/a>/g;
    let seccion = '';
    let m;
    while ((m = patron.exec(html))) {
      if (m[1] !== undefined) {
        // Texto visible de la cabecera, sin íconos ni insignias como "Nuevo".
        const texto = textoVisible(m[1]);
        if (texto && texto.length <= 60) seccion = texto;
      } else {
        const etiqueta = textoVisible(m[3]);
        if (etiqueta) pantallas.push({ seccion, etiqueta, ruta: m[2], menu: relativa(raiz, archivo) });
      }
    }
  }
  return pantallas;
}

// ---------- Odoo: <menuitem> en XML ----------

function menuOdoo(raiz) {
  const archivos = buscar(raiz, (f, n) => n.endsWith('.xml') && /[\\/]views?[\\/]|menu/i.test(f), 5);
  const pantallas = [];
  for (const archivo of archivos) {
    let xml;
    try { xml = fs.readFileSync(archivo, 'utf8'); } catch { continue; }
    for (const m of xml.matchAll(/<menuitem\b([^>]*)\/?>/g)) {
      const atributo = (a) => { const x = m[1].match(new RegExp(`\\b${a}="([^"]*)"`)); return x ? x[1] : ''; };
      if (!atributo('name')) continue;
      pantallas.push({ seccion: atributo('parent'), etiqueta: atributo('name'), ruta: atributo('action') || atributo('id'), menu: relativa(raiz, archivo) });
    }
  }
  return pantallas;
}

// ---------- Generación y archivos ----------

function carpetaMapa(proyecto) {
  return path.join(config.datos, 'mapas', String(proyecto).replace(/[^\w.-]/g, '_'));
}

/**
 * Genera el mapa y lo guarda en datos/mapas/<proyecto>/ (mapa.md y rutas.txt).
 * @returns {{ dir: string, resumen: string, pantallas: object[], totalRutas: number }}
 */
function generar(proyecto) {
  const raiz = proyecto.dir;
  const odoo = proyecto.tipos.includes('odoo');
  const rutas = odoo ? new Map() : rutasLaravel(raiz);
  const pantallas = odoo ? menuOdoo(raiz) : menuLaravel(raiz);
  for (const p of pantallas) {
    const r = rutas.get(p.ruta);
    if (r) {
      p.accion = r.accion;
      p.definida = r.archivo;
    }
  }
  const dir = carpetaMapa(proyecto.nombre);
  fs.mkdirSync(dir, { recursive: true });

  const lineasPantallas = pantallas.map((p) =>
    `- ${p.seccion ? `${p.seccion} › ` : ''}${p.etiqueta} — ${p.ruta}${p.accion ? ` — ${p.accion}` : ''}${p.definida ? ` (${p.definida})` : ''}`);
  const mapa = [
    `# Mapa de pantallas de ${proyecto.nombre}`,
    `Generado automáticamente el ${new Date().toLocaleString('es')} a partir del menú${odoo ? ' (menuitem de Odoo)' : ' y de los archivos de rutas'}.`,
    '',
    ...lineasPantallas,
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'mapa.md'), mapa);
  fs.writeFileSync(path.join(dir, 'rutas.txt'), [...rutas.values()]
    .map((r) => `${r.nombre} | ${r.metodo} ${r.uri} | ${r.accion} | ${r.archivo}`).join('\n'));

  // Resumen para el prompt, con tope de tamaño; lo demás se consulta con Grep en los archivos.
  let resumen = '';
  if (pantallas.length) {
    const tope = 24000;
    let cuerpo = '';
    for (const linea of lineasPantallas) {
      if (cuerpo.length + linea.length > tope) { cuerpo += `\n- … (${pantallas.length} pantallas en total; el resto está en mapa.md)`; break; }
      cuerpo += `${cuerpo ? '\n' : ''}${linea}`;
    }
    resumen = [
      `Pantallas del menú (sección › etiqueta — nombre de ruta — controlador): ${pantallas.length} en total.`,
      cuerpo,
    ].join('\n');
  }
  return { dir, resumen, pantallas, totalRutas: rutas.size };
}

function leer(proyecto) {
  const dir = carpetaMapa(proyecto);
  try {
    return { dir, mapa: fs.readFileSync(path.join(dir, 'mapa.md'), 'utf8') };
  } catch {
    return null;
  }
}

module.exports = { generar, leer };
