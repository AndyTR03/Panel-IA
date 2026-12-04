// Memoria de Claude Code del proyecto: lo que el desarrollador le fue enseñando en el chat (decisiones, convenciones,
// arquitectura, errores ya resueltos). Claude Code la guarda en ~/.claude/projects/<carpeta>/memory y solo la carga
// en esa carpeta; los agentes trabajan en la copia y sin tu configuración personal, así que no la verían.
// Como con el manual, los que analizan reciben el índice y eligen las notas que aplican; los demás reciben esas notas.
const fs = require('fs');
const os = require('os');
const path = require('path');

const raizClaude = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// "C:\laragon\www\pro3" -> "c--laragon-www-pro3" (la unidad sale en mayúscula o minúscula según desde dónde se abrió).
const clave = (dir) => path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

// { carpetas: [carpetas memory], texto: MEMORY.md de cada una } o null si el proyecto no tiene memoria.
function indice(dirProyecto) {
  const base = path.join(raizClaude(), 'projects');
  let entradas;
  try { entradas = fs.readdirSync(base, { withFileTypes: true }); } catch { return null; }
  const buscada = clave(dirProyecto);
  const carpetas = [];
  const partes = [];
  for (const e of entradas) {
    if (!e.isDirectory() || e.name.toLowerCase() !== buscada) continue;
    const dir = path.join(base, e.name, 'memory');
    let texto;
    try { texto = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8').trim(); } catch { continue; }
    if (!texto) continue;
    carpetas.push(dir);
    partes.push(`Carpeta: ${dir}\n${texto}`);
  }
  return carpetas.length ? { carpetas, texto: partes.join('\n\n') } : null;
}

// Ruta completa de una nota ("permisos.md", con la carpeta o con "memory/" delante); null si no existe.
function normalizar(mem, archivo) {
  const nombre = path.basename(String(archivo || '').trim().replace(/\\/g, '/'));
  if (!/\.md$/i.test(nombre) || /^MEMORY\.md$/i.test(nombre)) return null;
  const dir = mem.carpetas.find((d) => fs.existsSync(path.join(d, nombre)));
  return dir ? path.join(dir, nombre) : null;
}

// Contenido de las notas elegidas, sin el frontmatter, recortado para no llenar el contexto.
function contenido(rutas, { porNota = 5000, total = 16000 } = {}) {
  const bloques = [];
  let usado = 0;
  for (const ruta of rutas) {
    if (usado >= total) break;
    let texto;
    try { texto = fs.readFileSync(ruta, 'utf8'); } catch { continue; }
    texto = texto.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/\n{3,}/g, '\n\n').trim();
    const max = Math.min(porNota, total - usado);
    if (texto.length > max) texto = `${texto.slice(0, max)}\n[…recortada: el resto está en ${ruta}]`;
    usado += texto.length;
    bloques.push(`### ${path.basename(ruta, '.md')}\n${texto}`);
  }
  return bloques.join('\n\n');
}

// Tokens que relee el último turno de una conversación guardada de Claude Code (las de antes, que el panel no medía).
function contextoConversacion(dir, id) {
  const base = path.join(raizClaude(), 'projects');
  let carpetas;
  try { carpetas = fs.readdirSync(base).filter((n) => n.toLowerCase() === clave(dir)); } catch { return 0; }
  for (const carpeta of carpetas) {
    let lineas;
    try { lineas = fs.readFileSync(path.join(base, carpeta, `${id}.jsonl`), 'utf8').split('\n'); } catch { continue; }
    for (let i = lineas.length - 1; i >= 0; i--) {
      if (!lineas[i].includes('"usage"')) continue;
      try {
        const u = JSON.parse(lineas[i]).message.usage;
        const leidos = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (leidos) return leidos + (u.output_tokens || 0);
      } catch { /* otra clase de línea */ }
    }
  }
  return 0;
}

module.exports = { indice, normalizar, contenido, contextoConversacion };
