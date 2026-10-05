// Imágenes de cada tarea: las del issue de GitLab (se descargan) y las que adjuntas al pedir un ajuste.
// Se guardan en datos/adjuntos/<tarea>/ y viajan a los agentes junto con el prompt.
const fs = require('fs');
const path = require('path');
const { config } = require('./config');
const { ErrorHttp } = require('./util');

const DIR = path.join(config.datos, 'adjuntos');
// La API de Claude acepta hasta 5 MB por imagen; se deja margen.
const MAX_BYTES = Math.floor(3.7 * 1024 * 1024);
const EXTENSION = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const TIPO_POR_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
// Archivos subidos a GitLab dentro de la descripción o los comentarios: ![nombre](/uploads/<secreto>/<archivo>)
const RE_SUBIDA = /\/uploads\/([0-9a-f]{32})\/([^\s)"'<>\]]+)/gi;

// Tipo real según los primeros bytes: no se confía en el nombre del archivo.
function tipoImagen(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 6 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function dirTarea(id) {
  if (!/^[a-z0-9]+$/.test(String(id))) throw new Error('Id de tarea inválido');
  return path.join(DIR, id);
}

function rutaArchivo(id, archivo) {
  if (!/^[\w.-]+$/.test(String(archivo)) || String(archivo).includes('..')) throw new ErrorHttp(400, 'Nombre de archivo inválido.');
  return path.join(dirTarea(id), archivo);
}

// Guarda la imagen como <base>.<extensión real> y devuelve el nombre del archivo.
function guardar(id, base, buf) {
  const tipo = tipoImagen(buf);
  if (!tipo) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  const archivo = `${base}.${EXTENSION[tipo]}`;
  fs.mkdirSync(dirTarea(id), { recursive: true });
  fs.writeFileSync(path.join(dirTarea(id), archivo), buf);
  return archivo;
}

// "data:image/png;base64,AAAA..." (lo que manda la página) -> Buffer
function desdeDataUrl(texto) {
  const m = String(texto || '').match(/^data:[\w/+.-]+;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) throw new ErrorHttp(400, 'Una de las imágenes no se pudo leer.');
  return Buffer.from(m[1], 'base64');
}

function leer(id, archivo) {
  const ruta = rutaArchivo(id, archivo);
  if (!fs.existsSync(ruta)) throw new ErrorHttp(404, 'La imagen no existe.');
  const contenido = fs.readFileSync(ruta);
  return { contenido, tipo: tipoImagen(contenido) || TIPO_POR_EXTENSION[path.extname(archivo).slice(1).toLowerCase()] || 'application/octet-stream' };
}

// Imágenes listas para enviar a un agente: [{ ruta, tipo, etiqueta }]. Omite las que faltan o pesan de más.
function paraAgente(id, lista) {
  const salida = [];
  const omitidas = [];
  for (const item of lista) {
    let ruta;
    try { ruta = rutaArchivo(id, item.archivo); } catch { continue; }
    let tamano;
    try { tamano = fs.statSync(ruta).size; } catch { continue; }
    if (tamano > MAX_BYTES) {
      omitidas.push(`${item.etiqueta} (${(tamano / 1048576).toFixed(1)} MB)`);
      continue;
    }
    const tipo = tipoImagen(fs.readFileSync(ruta).subarray(0, 16));
    if (tipo) salida.push({ ruta, tipo, etiqueta: item.etiqueta });
  }
  return { imagenes: salida, omitidas };
}

function decodificar(nombre) {
  try { return decodeURIComponent(nombre); } catch { return nombre; }
}

// Imágenes subidas en la descripción y los comentarios del issue (sin repetir).
function subidasDelIssue(issue) {
  const textos = [issue.descripcion || '', ...(issue.comentarios || []).map((c) => c.texto || '')];
  const vistas = new Map();
  for (const texto of textos) {
    for (const m of texto.matchAll(RE_SUBIDA)) {
      const nombre = m[2];
      const extension = path.extname(decodificar(nombre)).slice(1).toLowerCase();
      if (!TIPO_POR_EXTENSION[extension]) continue; // PDF, Excel...: no son imágenes
      const clave = `${m[1]}/${nombre}`;
      if (!vistas.has(clave)) vistas.set(clave, { secreto: m[1], nombre, url: `/uploads/${m[1]}/${nombre}` });
    }
  }
  return [...vistas.values()];
}

function eliminarDeTarea(id) {
  try { fs.rmSync(dirTarea(id), { recursive: true, force: true }); } catch { /* no había */ }
}

module.exports = { guardar, desdeDataUrl, leer, paraAgente, subidasDelIssue, decodificar, eliminarDeTarea, tipoImagen, MAX_BYTES };
