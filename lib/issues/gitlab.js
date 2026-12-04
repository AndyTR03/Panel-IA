// Issues de GitLab (gitlab.com o el de tu empresa) con la API v4 y un token con permiso read_api.
const path = require('path');
const { config } = require('../config');
const { ErrorHttp } = require('../util');
const adjuntos = require('../adjuntos');

const NOMBRE = 'GitLab';
const tieneToken = () => Boolean(config.gitlabToken);

// Algunos remotos usan otro nombre del mismo GitLab (GITLAB_ALIAS en .env).
const hostApi = (remoto) => config.gitlabAlias[remoto.host.toLowerCase()] || remoto.host;

async function peticion(remoto, ruta) {
  if (!config.gitlabToken) throw new ErrorHttp(400, 'Falta el token de GitLab: agrégalo en Configuración.');
  if (!remoto || remoto.tipo !== 'gitlab') throw new ErrorHttp(400, 'Este proyecto no tiene un remoto de GitLab. Usa una tarea manual.');
  const host = hostApi(remoto);
  let respuesta;
  try {
    respuesta = await fetch(`https://${host}/api/v4${ruta}`, {
      headers: { 'PRIVATE-TOKEN': config.gitlabToken },
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new ErrorHttp(502, `No se pudo conectar con ${host}: ${e.message}`);
  }
  if (respuesta.status === 401) throw new ErrorHttp(502, 'GitLab rechazó el token (401). Revisa el token en Configuración; puede que haya vencido.');
  if (respuesta.status === 403) throw new ErrorHttp(502, 'El token no tiene permiso para leer este proyecto (403).');
  if (respuesta.status === 404) throw new ErrorHttp(502, `GitLab no encontró "${remoto.ruta}" (404). ¿Es un proyecto real y el token tiene acceso?`);
  if (respuesta.status >= 520 && respuesta.status <= 530) {
    throw new ErrorHttp(502, `${host} no responde bien (error ${respuesta.status} de Cloudflare). Si es otro nombre de tu GitLab, agrégalo en Configuración → Alias de GitLab.`);
  }
  if (!respuesta.ok) throw new ErrorHttp(502, `GitLab respondió ${respuesta.status}.`);
  return { datos: await respuesta.json(), cabeceras: respuesta.headers };
}

const idProyecto = (remoto) => encodeURIComponent(remoto.ruta);

const ORDENES = ['updated_at', 'created_at'];

// Una página de issues abiertos. Filtros como en GitLab:
// etiqueta: nombre exacto, "None" (sin etiqueta) o vacío; orden: updated_at | created_at; direccion: desc | asc;
// asignado: "yo" = solo los asignados al dueño del token; excluir: etiquetas que no deben tener (ninguna de ellas);
// autor: usuario de GitLab de quien creó el issue.
async function listarIssues(remoto, { buscar, pagina = 1, etiqueta = '', orden = 'updated_at', direccion = 'desc', asignado = '', excluir = [], autor = '' } = {}) {
  const q = new URLSearchParams({
    state: 'opened',
    per_page: '100',
    page: String(pagina),
    order_by: ORDENES.includes(orden) ? orden : 'updated_at',
    sort: direccion === 'asc' ? 'asc' : 'desc',
  });
  if (buscar) q.set('search', buscar);
  if (etiqueta) q.set('labels', etiqueta);
  // GitLab excluye los que tengan cualquiera de las etiquetas de la lista.
  const sinEtiquetas = (Array.isArray(excluir) ? excluir : String(excluir || '').split(',')).map((e) => e.trim()).filter(Boolean);
  if (sinEtiquetas.length) q.set('not[labels]', sinEtiquetas.join(','));
  if (asignado === 'yo') q.set('scope', 'assigned_to_me');
  if (autor) q.set('author_username', autor);
  const { datos, cabeceras } = await peticion(remoto, `/projects/${idProyecto(remoto)}/issues?${q}`);
  const total = Number(cabeceras.get('x-total')) || null;
  const paginas = Number(cabeceras.get('x-total-pages')) || (cabeceras.get('x-next-page') ? pagina + 1 : pagina);
  return {
    total,
    pagina,
    paginas,
    issues: datos.map((i) => ({
      iid: i.iid,
      titulo: i.title,
      descripcion: i.description || '',
      etiquetas: i.labels || [],
      autor: i.author ? i.author.name : '',
      autorUsuario: i.author ? i.author.username : '',
      asignados: (i.assignees || []).map((a) => a.name),
      url: i.web_url,
      actualizado: i.updated_at,
      creado: i.created_at,
    })),
  };
}

// Etiquetas del proyecto (incluidas las del grupo), con su color y cuántos issues abiertos tienen.
async function listarEtiquetas(remoto) {
  const etiquetas = [];
  for (let pagina = 1; pagina <= 10; pagina++) {
    const q = new URLSearchParams({ per_page: '100', page: String(pagina), with_counts: 'true', include_ancestor_groups: 'true' });
    const { datos, cabeceras } = await peticion(remoto, `/projects/${idProyecto(remoto)}/labels?${q}`);
    etiquetas.push(...datos.map((e) => ({ nombre: e.name, color: e.color, texto: e.text_color, abiertos: e.open_issues_count || 0 })));
    if (!cabeceras.get('x-next-page')) break;
  }
  return etiquetas.sort((a, b) => b.abiertos - a.abiertos || a.nombre.localeCompare(b.nombre));
}

// Miembros del proyecto (también los heredados del grupo): son los posibles autores de los issues.
async function listarMiembros(remoto) {
  const miembros = new Map();
  for (let pagina = 1; pagina <= 20; pagina++) {
    const q = new URLSearchParams({ per_page: '100', page: String(pagina) });
    const { datos, cabeceras } = await peticion(remoto, `/projects/${idProyecto(remoto)}/members/all?${q}`);
    for (const m of datos) if (m.state !== 'blocked') miembros.set(m.username, { usuario: m.username, nombre: String(m.name || m.username).replace(/\s+/g, ' ').trim() });
    if (!cabeceras.get('x-next-page')) break;
  }
  return [...miembros.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

async function obtenerIssue(remoto, iid) {
  const { datos: i } = await peticion(remoto, `/projects/${idProyecto(remoto)}/issues/${Number(iid)}`);
  let comentarios = [];
  try {
    const { datos: notas } = await peticion(remoto, `/projects/${idProyecto(remoto)}/issues/${Number(iid)}/notes?sort=asc&per_page=100`);
    comentarios = notas.filter((n) => !n.system).map((n) => ({
      autor: n.author ? n.author.name : '',
      fecha: n.created_at,
      texto: n.body,
    }));
  } catch { /* los comentarios son opcionales */ }
  return {
    iid: i.iid,
    titulo: i.title,
    descripcion: i.description || '',
    etiquetas: i.labels || [],
    url: i.web_url,
    comentarios,
  };
}

// Archivos subidos al issue dentro de la descripción o los comentarios: ![nombre](/uploads/<secreto>/<archivo>)
const RE_SUBIDA = /\/uploads\/([0-9a-f]{32})\/([^\s)"'<>\]]+)/gi;

// Imágenes subidas en la descripción y los comentarios del issue (sin repetir), cada una con cómo descargarla.
// url: la referencia tal como aparece en el texto, para que la página muestre la copia descargada en su lugar.
async function imagenesDelIssue(remoto, issue) {
  const textos = [issue.descripcion || '', ...(issue.comentarios || []).map((c) => c.texto || '')];
  const vistas = new Map();
  for (const texto of textos) {
    for (const m of texto.matchAll(RE_SUBIDA)) {
      const [, secreto, nombre] = m;
      if (!adjuntos.esNombreDeImagen(adjuntos.decodificar(nombre))) continue; // PDF, Excel...: no son imágenes
      const url = `/uploads/${secreto}/${nombre}`;
      if (!vistas.has(url)) {
        vistas.set(url, { nombre: path.basename(adjuntos.decodificar(nombre)), url, descargar: () => descargarSubida(remoto, secreto, nombre) });
      }
    }
  }
  return [...vistas.values()];
}

// Un archivo subido al issue (por ejemplo una captura de pantalla). Con read_api basta.
async function descargarSubida(remoto, secreto, nombre) {
  if (!config.gitlabToken) throw new Error('falta GITLAB_TOKEN');
  if (!/^[0-9a-f]{32}$/.test(secreto)) throw new Error('referencia inválida');
  let limpio = nombre;
  try { limpio = decodeURIComponent(nombre); } catch { /* ya venía sin codificar */ }
  const url = `https://${hostApi(remoto)}/api/v4/projects/${idProyecto(remoto)}/uploads/${secreto}/${encodeURIComponent(limpio)}`;
  const respuesta = await fetch(url, { headers: { 'PRIVATE-TOKEN': config.gitlabToken }, signal: AbortSignal.timeout(30000) });
  if (!respuesta.ok) throw new Error(`GitLab respondió ${respuesta.status}`);
  return Buffer.from(await respuesta.arrayBuffer());
}

// Comprueba el token contra un GitLab: { ok, usuario } o { ok: false, error }.
async function probarToken(host) {
  if (!config.gitlabToken) return { ok: false, error: 'falta el token' };
  const destino = config.gitlabAlias[String(host).toLowerCase()] || host;
  try {
    const r = await fetch(`https://${destino}/api/v4/user`, { headers: { 'PRIVATE-TOKEN': config.gitlabToken }, signal: AbortSignal.timeout(10000) });
    if (r.status === 401) return { ok: false, error: 'el token no es válido o venció (401)' };
    if (!r.ok) return { ok: false, error: `respondió ${r.status}` };
    const u = await r.json();
    return { ok: true, usuario: u.username };
  } catch (e) {
    return { ok: false, error: `no se pudo conectar (${e.message})` };
  }
}

module.exports = { NOMBRE, tieneToken, listarIssues, listarEtiquetas, listarMiembros, obtenerIssue, imagenesDelIssue, probarToken };
