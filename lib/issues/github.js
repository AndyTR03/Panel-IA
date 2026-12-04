// Issues de GitHub (github.com) con la API REST. Token: GITHUB_TOKEN en .env (uno "fine-grained" con permiso de
// solo lectura sobre Issues basta) o, si no hay, la sesión de GitHub CLI (`gh auth token`). Los repositorios
// públicos se leen incluso sin token (GitHub permite 60 consultas por hora así).
const { spawnSync } = require('child_process');
const { config } = require('../config');
const { ErrorHttp } = require('../util');

const NOMBRE = 'GitHub';
const API = 'https://api.github.com';
const COMPLETO = 'application/vnd.github.full+json'; // trae además body_html, con las imágenes privadas firmadas
const MAX_IMAGEN = 25 * 1024 * 1024;
// Dónde guarda GitHub las imágenes de los issues: solo de ahí se descarga (y el token solo va a github.com).
const HOSTS_IMAGEN = ['github.com', 'private-user-images.githubusercontent.com', 'user-images.githubusercontent.com', 'objects.githubusercontent.com'];

// La sesión de GitHub CLI se consulta una sola vez por arranque del panel.
let tokenDeGh;
function tokenGh() {
  if (tokenDeGh === undefined) {
    const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    const valor = r.status === 0 ? String(r.stdout || '').trim() : '';
    tokenDeGh = /^[\w-]{20,}$/.test(valor) ? valor : '';
  }
  return tokenDeGh;
}
const token = () => config.githubToken || tokenGh();
const tieneToken = () => Boolean(token());
// De dónde sale el token, para mostrarlo en Configuración: 'env', 'gh' o null.
const origenToken = () => (config.githubToken ? 'env' : tokenGh() ? 'gh' : null);

// owner/repo, cada parte codificada.
function repo(remoto) {
  const partes = String((remoto && remoto.ruta) || '').split('/').filter(Boolean);
  if (partes.length !== 2) throw new ErrorHttp(400, `"${remoto && remoto.ruta}" no es un repositorio de GitHub (dueño/repositorio).`);
  return partes.map(encodeURIComponent).join('/');
}

const hora = (segundos) => new Date(segundos * 1000).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

async function peticion(ruta, { accept = 'application/vnd.github+json' } = {}) {
  const tk = token();
  const headers = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'panel-ia' };
  if (tk) headers.Authorization = `Bearer ${tk}`;
  let r;
  try {
    r = await fetch(`${API}${ruta}`, { headers, signal: AbortSignal.timeout(20000) });
  } catch (e) {
    throw new ErrorHttp(502, `No se pudo conectar con GitHub: ${e.message}`);
  }
  const sinToken = tk ? '' : ' Agrega un token de GitHub en Configuración.';
  if (r.status === 401) throw new ErrorHttp(502, 'GitHub rechazó el token (401). Revisa el token en Configuración; puede que haya vencido.');
  if (r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) {
    const reinicio = Number(r.headers.get('x-ratelimit-reset'));
    throw new ErrorHttp(502, `GitHub limitó las consultas${tk ? '' : ' (sin token son 60 por hora)'}; se puede de nuevo ${reinicio ? `a las ${hora(reinicio)}` : 'en un rato'}.${sinToken}`);
  }
  if (r.status === 403) throw new ErrorHttp(502, 'El token no tiene permiso para leer los issues de este repositorio (403).');
  if (r.status === 404) {
    throw new ErrorHttp(502, tk ? 'GitHub no encontró el repositorio o el issue (404). ¿El token tiene acceso a ese repositorio?'
      : `GitHub no encontró el repositorio (404): si es privado, hace falta un token.${sinToken}`);
  }
  if (r.status === 422) throw new ErrorHttp(502, 'GitHub no aceptó la búsqueda (422). Prueba con otras palabras o quita algún filtro.');
  if (!r.ok) throw new ErrorHttp(502, `GitHub respondió ${r.status}.`);
  return { datos: await r.json(), cabeceras: r.headers };
}

// Cuántas páginas hay, según la cabecera Link de GitHub.
function paginasDe(link, pagina) {
  const ultima = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link || '');
  if (ultima) return Number(ultima[1]);
  return /rel="next"/.test(link || '') ? pagina + 1 : pagina;
}

let usuarioCache = null;
async function usuarioActual() {
  const tk = token();
  if (!tk) throw new ErrorHttp(400, 'Para ver los issues asignados a ti hace falta un token de GitHub (Configuración).');
  if (!usuarioCache || usuarioCache.tk !== tk) usuarioCache = { tk, login: (await peticion('/user')).datos.login };
  return usuarioCache.login;
}

const deIssue = (i) => ({
  iid: i.number,
  titulo: i.title,
  descripcion: i.body || '',
  etiquetas: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)),
  autor: i.user ? i.user.login : '',
  autorUsuario: i.user ? i.user.login : '',
  asignados: (i.assignees || []).map((a) => a.login),
  url: i.html_url,
  actualizado: i.updated_at,
  creado: i.created_at,
});

const comillas = (texto) => `"${String(texto).replace(/"/g, '')}"`;

// Una página de issues abiertos, con los mismos filtros que GitLab (ver lib/issues/gitlab.js). La lista simple de
// GitHub no sabe buscar texto, excluir etiquetas ni filtrar "sin etiqueta": para eso se usa su buscador.
async function listarIssues(remoto, { buscar, pagina = 1, etiqueta = '', orden = 'updated_at', direccion = 'desc', asignado = '', excluir = [], autor = '' } = {}) {
  const ruta = repo(remoto);
  const sinEtiquetas = (Array.isArray(excluir) ? excluir : String(excluir || '').split(',')).map((e) => e.trim()).filter(Boolean);
  const sort = orden === 'created_at' ? 'created' : 'updated';
  const sentido = direccion === 'asc' ? 'asc' : 'desc';
  if (buscar || sinEtiquetas.length || etiqueta === 'None') {
    const q = [`repo:${decodeURIComponent(ruta)}`, 'is:issue', 'is:open'];
    if (buscar) q.push(String(buscar).trim());
    if (etiqueta === 'None') q.push('no:label');
    else if (etiqueta) q.push(`label:${comillas(etiqueta)}`);
    for (const e of sinEtiquetas) q.push(`-label:${comillas(e)}`);
    if (asignado === 'yo') q.push(`assignee:${await usuarioActual()}`);
    if (autor) q.push(`author:${autor}`);
    const params = new URLSearchParams({ q: q.join(' '), sort, order: sentido, per_page: '100', page: String(pagina) });
    const { datos } = await peticion(`/search/issues?${params}`);
    const total = Number(datos.total_count) || 0;
    return { total, pagina, paginas: Math.max(1, Math.ceil(Math.min(total, 1000) / 100)), issues: datos.items.filter((i) => !i.pull_request).map(deIssue) };
  }
  const params = new URLSearchParams({ state: 'open', per_page: '100', page: String(pagina), sort, direction: sentido });
  if (etiqueta) params.set('labels', etiqueta);
  if (asignado === 'yo') params.set('assignee', await usuarioActual());
  if (autor) params.set('creator', autor);
  const { datos, cabeceras } = await peticion(`/repos/${ruta}/issues?${params}`);
  // La lista de GitHub mezcla los pull requests con los issues.
  return { total: null, pagina, paginas: paginasDe(cabeceras.get('link'), pagina), issues: datos.filter((i) => !i.pull_request).map(deIssue) };
}

// Texto blanco o negro según lo claro que sea el color de la etiqueta.
function colorTexto(hex) {
  const n = parseInt(String(hex || 'ededed').replace('#', ''), 16) || 0;
  const luz = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return luz > 150 ? '#1f2328' : '#ffffff';
}

// Etiquetas del repositorio con su color (GitHub no dice cuántos issues tiene cada una).
async function listarEtiquetas(remoto) {
  const ruta = repo(remoto);
  const etiquetas = [];
  for (let pagina = 1; pagina <= 10; pagina++) {
    const { datos, cabeceras } = await peticion(`/repos/${ruta}/labels?per_page=100&page=${pagina}`);
    etiquetas.push(...datos.map((e) => ({ nombre: e.name, color: `#${e.color}`, texto: colorTexto(e.color), abiertos: null })));
    if (!/rel="next"/.test(cabeceras.get('link') || '')) break;
  }
  return etiquetas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

// Quienes pueden tener issues asignados en el repositorio: los posibles autores.
async function listarMiembros(remoto) {
  const ruta = repo(remoto);
  const miembros = new Map();
  for (let pagina = 1; pagina <= 20; pagina++) {
    const { datos, cabeceras } = await peticion(`/repos/${ruta}/assignees?per_page=100&page=${pagina}`);
    for (const m of datos) miembros.set(m.login, { usuario: m.login, nombre: m.login });
    if (!/rel="next"/.test(cabeceras.get('link') || '')) break;
  }
  return [...miembros.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

async function obtenerIssue(remoto, iid) {
  const base = `/repos/${repo(remoto)}/issues/${Number(iid)}`;
  const { datos: i } = await peticion(base);
  if (i.pull_request) throw new ErrorHttp(400, `#${i.number} es un pull request, no un issue.`);
  let comentarios = [];
  try {
    const { datos } = await peticion(`${base}/comments?per_page=100`);
    comentarios = datos.map((c) => ({ autor: c.user ? c.user.login : '', fecha: c.created_at, texto: c.body || '' }));
  } catch { /* los comentarios son opcionales */ }
  return { iid: i.number, titulo: i.title, descripcion: i.body || '', etiquetas: deIssue(i).etiquetas, url: i.html_url, comentarios };
}

// Imágenes de un texto en Markdown (![alt](url) o <img src>) y del mismo texto ya convertido a HTML por GitHub.
const RE_MD = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)|<img\b[^>]*>/gi;
const atributo = (etiqueta, nombre) => {
  const m = new RegExp(`\\b${nombre}=["']([^"']*)["']`, 'i').exec(etiqueta);
  return m ? m[1].replace(/&amp;/g, '&') : '';
};
function imagenesMarkdown(texto) {
  const lista = [];
  for (const m of String(texto || '').matchAll(RE_MD)) {
    if (m[2]) lista.push({ alt: m[1], url: m[2] });
    else if (atributo(m[0], 'src')) lista.push({ alt: atributo(m[0], 'alt'), url: atributo(m[0], 'src') });
  }
  return lista;
}
function imagenesHtml(html) {
  const lista = [];
  for (const m of String(html || '').matchAll(/<img\b[^>]*>/gi)) {
    if (/\bclass=["'][^"']*\bemoji\b/i.test(m[0])) continue;
    lista.push({ alt: atributo(m[0], 'alt'), url: atributo(m[0], 'src') });
  }
  return lista;
}
const hostDe = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
// Las que GitHub guarda (no las de otros sitios, que vienen por su proxy camo).
const esDeGithub = (url) => /^https:\/\//i.test(url) && HOSTS_IMAGEN.includes(hostDe(url));

// Empareja cada imagen del Markdown con su dirección descargable del HTML (en los repositorios privados, una firmada
// que vence en minutos). Van en el mismo orden; si no cuadran, se usan las del HTML con su propia dirección.
function emparejar(markdown, html) {
  const delTexto = imagenesMarkdown(markdown).filter((i) => esDeGithub(i.url));
  const descargables = imagenesHtml(html).filter((i) => esDeGithub(i.url));
  if (delTexto.length === descargables.length) {
    return delTexto.map((i, n) => ({ nombre: i.alt, url: i.url, descarga: descargables[n].url }));
  }
  return descargables.map((i) => ({ nombre: i.alt, url: i.url.split('?')[0], descarga: i.url }));
}

async function descargar(url) {
  if (!esDeGithub(url)) throw new Error('dirección de imagen no permitida');
  const tk = token();
  const headers = { 'User-Agent': 'panel-ia' };
  // El token solo va a github.com (si GitHub redirige a otro sitio, fetch no lo reenvía).
  if (tk && hostDe(url) === 'github.com') headers.Authorization = `Bearer ${tk}`;
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`GitHub respondió ${r.status}`);
  if (Number(r.headers.get('content-length')) > MAX_IMAGEN) throw new Error('la imagen pesa demasiado');
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_IMAGEN) throw new Error('la imagen pesa demasiado');
  return buf;
}

// Imágenes de la descripción y los comentarios. Se piden en el momento de descargarlas porque en los repositorios
// privados GitHub solo las entrega con direcciones firmadas que vencen en pocos minutos.
async function imagenesDelIssue(remoto, issue) {
  const base = `/repos/${repo(remoto)}/issues/${Number(issue.iid)}`;
  const { datos: i } = await peticion(base, { accept: COMPLETO });
  const partes = [{ md: i.body, html: i.body_html }];
  try {
    const { datos } = await peticion(`${base}/comments?per_page=100`, { accept: COMPLETO });
    for (const c of datos) partes.push({ md: c.body, html: c.body_html });
  } catch { /* los comentarios son opcionales */ }
  const vistas = new Map();
  for (const p of partes) for (const img of emparejar(p.md, p.html)) if (!vistas.has(img.url)) vistas.set(img.url, img);
  return [...vistas.values()].map((img, n) => ({ nombre: img.nombre || `imagen ${n + 1}`, url: img.url, descargar: () => descargar(img.descarga) }));
}

// Comprueba el token: { ok, usuario } o { ok: false, error }.
async function probarToken() {
  if (!token()) return { ok: false, error: 'falta el token' };
  try {
    const { datos } = await peticion('/user');
    return { ok: true, usuario: datos.login };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = {
  NOMBRE, tieneToken, origenToken, listarIssues, listarEtiquetas, listarMiembros, obtenerIssue, imagenesDelIssue, probarToken,
  emparejar, // para las pruebas
};
