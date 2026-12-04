'use strict';

// ---------- Utilidades ----------

const $ = (sel, raiz = document) => raiz.querySelector(sel);
// esc() y md() están en markdown.js (se carga antes que este archivo).

const ESTADOS = {
  en_cola: ['En cola', 'gris'],
  ejecutando: ['Trabajando', 'azul'],
  esperando_aprobacion: ['Espera tu aprobación', 'ambar'],
  completada: ['Lista para probar', 'verde'],
  fusionada: ['Fusionada', 'acento'],
  fallida: ['Falló', 'rojo'],
  cancelada: ['Cancelada', 'gris'],
  interrumpida: ['Interrumpida', 'rojo'],
  pausada: ['En pausa: sigue sola', 'ambar'],
};
// Flujo principal (la barra de progreso). "comentarios" solo aparece cuando atiendes una revisión humana.
const ETAPAS = [
  ['investigar', 'Investigar'], ['planificar', 'Planificar'], ['aprobar', 'Aprobación'], ['preparar', 'Crear rama'],
  ['implementar', 'Implementar'], ['probar', 'Probar'], ['revisar', 'Revisar'], ['verificar', 'QA criterios'],
  ['guia', 'Guía y entrega'], ['lecciones', 'Lecciones'], ['finalizar', 'Finalizar'],
];
const NOMBRE_ETAPA = Object.fromEntries([...ETAPAS, ['comentarios', 'Ajuste'], ['preguntar', 'Pregunta']]);
const nombreEtapa = (id) => NOMBRE_ETAPA[id] || id;
const ACTIVAS = ['en_cola', 'ejecutando', 'esperando_aprobacion', 'pausada'];
const esPrincipal = (rama) => rama === 'master' || rama === 'main';
const marcaRama = (rama) => (esPrincipal(rama) ? '' : ' <span class="aviso-rama">(no es master)</span>');
const confirmarRama = (rama) => esPrincipal(rama) || confirm(`Las tareas van a partir de ${rama}, no de master. ¿Seguir?`);
const RETOMABLES = ['fallida', 'cancelada', 'interrumpida', 'pausada'];
const horaCorta = (fecha) => new Date(fecha).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
const RESPUESTAS = {
  pendiente: ['Pendiente', 'gris'],
  aplicado: ['Aplicado', 'verde'],
  no_aplicado: ['No aplicado', 'ambar'],
  pregunta: ['Pregunta', 'azul'],
};

function badgeEstado(estado, pausaUsuario = false, actualizarContexto = false) {
  const [texto, color] = estado === 'pausada' && actualizarContexto ? ['En pausa: actualizar contexto', 'ambar']
    : estado === 'pausada' && pausaUsuario ? ['En pausa', 'ambar'] : ESTADOS[estado] || [estado, 'gris'];
  return `<span class="badge ${color}">${esc(texto)}</span>`;
}

function hace(fecha) {
  if (!fecha) return '';
  const s = Math.round((Date.now() - new Date(fecha).getTime()) / 1000);
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
}

const hora = (fecha) => new Date(fecha).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dinero = (n) => (n ? `$${Number(n).toFixed(2)}` : '$0.00');
// De dónde salen los issues de cada proyecto (lo dice su remoto origin).
const FUENTES = { gitlab: 'GitLab', github: 'GitHub' };
const conIssues = (remoto) => Boolean(remoto && FUENTES[remoto.tipo]);
const fuente = (remoto) => (remoto && FUENTES[remoto.tipo]) || 'el remoto';
const sitioDe = (url) => (/^https?:\/\/(www\.)?github\.com\//i.test(String(url || '')) ? 'GitHub' : 'GitLab');

async function api(metodo, ruta, cuerpo) {
  const r = await fetch(ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', 'X-Panel': '1' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
  return datos;
}

function aviso(mensaje, tipo = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${tipo}`;
  el.textContent = mensaje;
  $('#avisos').appendChild(el);
  setTimeout(() => el.remove(), tipo === 'error' ? 9000 : 5000);
}

function guardarPreferencia(clave, valor) { try { localStorage.setItem(`panel-ia:${clave}`, valor); } catch { /* sin almacenamiento */ } }
function leerPreferencia(clave) { try { return localStorage.getItem(`panel-ia:${clave}`); } catch { return null; } }

// La dirección guarda proyecto y pestaña (#mi-proyecto/ramas) para poder usarla como favorito.
function actualizarDireccion() {
  let hash = E.actual ? `#${encodeURIComponent(E.actual)}/${E.pestana}` : '';
  if (hash && E.modal && E.modal.tipo === 'tarea') hash += `/${E.modal.id}`;
  if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname);
}

function leerDireccion() {
  const [proyecto, pestana, tarea] = location.hash.replace(/^#/, '').split('/').map((p) => decodeURIComponent(p || ''));
  return {
    proyecto,
    pestana: ['issues', 'tareas', 'ramas', 'lecciones', 'ajustes'].includes(pestana) ? pestana : null,
    tarea: /^[a-z0-9]+$/.test(tarea || '') ? tarea : null,
  };
}

function demorar(fn, ms) {
  let reloj;
  return (...args) => { clearTimeout(reloj); reloj = setTimeout(() => fn(...args), ms); };
}

// ---------- Estado ----------

const E = {
  estado: null,
  proyectos: [],
  filtro: '',
  actual: null,
  detalle: null,
  errorDetalle: null,
  pestana: leerPreferencia('pestana') || 'issues',
  issues: null,
  issuesInfo: null, // { total, pagina, paginas } de la búsqueda actual
  errorIssues: null,
  buscar: '',
  filtrosIssues: { etiqueta: '', orden: 'updated_at:desc', asignado: '' }, // como en GitLab; se recuerdan por proyecto
  etiquetas: null, // etiquetas del proyecto en GitLab o GitHub: [{ nombre, color, texto, abiertos }] (GitHub no da abiertos)
  autores: null, // miembros del proyecto (posibles autores): [{ usuario, nombre }]
  seleccion: new Set(),
  ramaBase: null,
  tareas: [],
  lecciones: null,
  diseno: null, // guía de diseño del proyecto: { texto, referencias, actualizada, origen, generando, error }
  documentacion: undefined, // manual del sistema que usan los agentes: { nombre, total, modulos } o null si no tiene
  modal: null, // { tipo: 'tarea', id, datos } | { tipo: 'diff', datos }
  capturas: { ajuste: [], peticion: [] }, // capturas por enviar: [{ nombre, datos (data URL) }]; también "issue-<iid>"
  notas: {}, // info adicional para la IA de cada issue marcado: { [iid]: texto }
  adjuntosDe: null, // tarea a la que pertenecen las del ajuste
  configProyecto: null, // pestaña Opciones: { config, opciones } del proyecto actual
};

// ---------- Carga de datos ----------

async function cargarEstado() {
  try {
    E.estado = await api('GET', '/api/estado');
    // Versión con la que se abrió esta pestaña: si el panel se actualiza, la página vieja lo avisa.
    if (!E.versionPagina) E.versionPagina = `${E.estado.version}|${E.estado.web}`;
  } catch (e) {
    E.estado = null;
  }
  renderEstadoGlobal();
}

async function cargarProyectos() {
  try {
    E.proyectos = await api('GET', '/api/proyectos');
  } catch (e) {
    aviso(e.message, 'error');
  }
  renderLista();
}

async function cargarDetalle() {
  const nombre = E.actual;
  try {
    const d = await api('GET', `/api/proyectos/${encodeURIComponent(nombre)}`);
    if (nombre !== E.actual) return;
    const primeraVez = !E.detalle || !$('#cabecera');
    E.detalle = d;
    E.errorDetalle = null;
    if (!E.ramaBase || !d.ramas.includes(E.ramaBase)) {
      E.ramaBase = ['master', 'main'].find((r) => d.ramas.includes(r)) || d.ramas[0];
    }
    if (primeraVez) return renderPrincipal();
    // Refresco parcial: la pestaña Issues no se repinta para no borrar lo que se está escribiendo.
    renderCabecera();
    renderPestanas();
    if (E.pestana !== 'issues') renderContenido();
    return undefined;
  } catch (e) {
    if (nombre !== E.actual) return undefined;
    E.detalle = null;
    E.errorDetalle = e.message;
  }
  return renderPrincipal();
}

// ---------- Filtros de issues (como en GitLab) ----------

// excluir: etiquetas a ocultar (los que tengan cualquiera de ellas); sinTarea: ocultar los que ya tienen tarea.
const FILTROS_POR_DEFECTO = { etiqueta: '', orden: 'updated_at:desc', asignado: '', excluir: [], sinTarea: false, autor: '' };
const ORDENES_ISSUES = [
  ['updated_at:desc', 'Actualizados recientemente'],
  ['created_at:desc', 'Creados recientemente'],
  ['created_at:asc', 'Más antiguos primero'],
  ['updated_at:asc', 'Sin movimiento hace más tiempo'],
];

function leerFiltrosIssues(proyecto) {
  try {
    const f = { ...FILTROS_POR_DEFECTO, ...JSON.parse(leerPreferencia(`filtros:${proyecto}`) || '{}') };
    if (!Array.isArray(f.excluir)) f.excluir = [];
    return f;
  } catch {
    return { ...FILTROS_POR_DEFECTO, excluir: [] };
  }
}

function consultaIssues(pagina) {
  const [orden, direccion] = E.filtrosIssues.orden.split(':');
  const q = new URLSearchParams({ buscar: E.buscar, pagina: String(pagina), orden, direccion });
  if (E.filtrosIssues.etiqueta) q.set('etiqueta', E.filtrosIssues.etiqueta);
  if (E.filtrosIssues.asignado) q.set('asignado', E.filtrosIssues.asignado);
  if (E.filtrosIssues.excluir.length) q.set('excluir', E.filtrosIssues.excluir.join(','));
  if (E.filtrosIssues.autor) q.set('autor', E.filtrosIssues.autor);
  return q.toString();
}

function cambiarFiltrosIssues(cambios) {
  E.filtrosIssues = { ...E.filtrosIssues, ...cambios };
  guardarPreferencia(`filtros:${E.actual}`, JSON.stringify(E.filtrosIssues));
  E.seleccion.clear();
  const barra = $('#filtros-issues');
  if (barra) barra.innerHTML = barraFiltros();
  cargarIssues();
}

async function cargarEtiquetas() {
  const nombre = E.actual;
  try {
    const [lista, autores] = await Promise.all([
      api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/etiquetas`),
      api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/autores`).catch(() => []),
    ]);
    if (nombre !== E.actual) return;
    E.etiquetas = lista;
    E.autores = autores;
  } catch {
    E.etiquetas = [];
    if (!E.autores) E.autores = [];
  }
  const barra = $('#filtros-issues');
  if (barra) barra.innerHTML = barraFiltros();
  if (E.issues) renderListaIssues(); // para pintar las etiquetas con su color
}

// Etiqueta con su color de GitLab o GitHub; al hacer clic filtra por ella.
function chipEtiqueta(nombre) {
  const e = (E.etiquetas || []).find((x) => x.nombre === nombre);
  const color = (c) => /^#[0-9a-f]{3,8}$/i.test(c || '');
  const estilo = e && color(e.color) ? ` style="background:${e.color};color:${color(e.texto) ? e.texto : '#fff'}"` : '';
  return `<button class="etiqueta etiqueta-filtro"${estilo} data-accion="filtrar-etiqueta" data-etiqueta="${esc(nombre)}" title="Ver solo los issues con esta etiqueta">${esc(nombre)}</button>`;
}

function barraFiltros() {
  const f = E.filtrosIssues;
  const etiquetas = E.etiquetas || [];
  const conocida = !f.etiqueta || f.etiqueta === 'None' || etiquetas.some((e) => e.nombre === f.etiqueta);
  const opcionesEtiqueta = [
    ['', 'Todas'], ['None', 'Sin etiqueta'],
    ...etiquetas.map((e) => [e.nombre, `${e.nombre}${e.abiertos ? ` (${e.abiertos})` : ''}`]),
    ...(conocida ? [] : [[f.etiqueta, f.etiqueta]]),
  ].map(([v, t]) => `<option value="${esc(v)}" ${v === f.etiqueta ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const hayFiltros = f.etiqueta || f.asignado || f.orden !== FILTROS_POR_DEFECTO.orden || f.excluir.length || f.sinTarea || f.autor;
  const autores = E.autores || [];
  const autorConocido = !f.autor || autores.some((a) => a.usuario === f.autor);
  const opcionesAutor = [['', 'Todos'], ...autores.map((a) => [a.usuario, a.nombre]), ...(autorConocido ? [] : [[f.autor, f.autor]])]
    .map(([v, t]) => `<option value="${esc(v)}" ${v === f.autor ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const paraOcultar = etiquetas.filter((e) => !f.excluir.includes(e.nombre) && e.nombre !== f.etiqueta);
  const ocultas = f.excluir.map((nombre) =>
    `<button class="chip-excluida" data-accion="quitar-exclusion" data-etiqueta="${esc(nombre)}" title="Volver a mostrar los issues con ${esc(nombre)}">sin ${esc(nombre)} ✕</button>`).join('');
  return `<label class="campo-linea">Etiqueta <select id="filtro-etiqueta">${opcionesEtiqueta}</select></label>
    <label class="campo-linea">Ocultar <select id="filtro-ocultar">
      <option value="">${f.excluir.length ? 'Ocultar otra etiqueta…' : 'Ninguna etiqueta'}</option>
      ${paraOcultar.map((e) => `<option value="${esc(e.nombre)}">${esc(e.nombre)}${e.abiertos ? ` (${e.abiertos})` : ''}</option>`).join('')}
    </select></label>
    <label class="campo-linea">Orden <select id="filtro-orden">${ORDENES_ISSUES.map(([v, t]) => `<option value="${v}" ${v === f.orden ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label class="campo-linea">Autor <select id="filtro-autor">${opcionesAutor}</select></label>
    <label class="campo-linea">Asignados <select id="filtro-asignado">
      <option value="" ${!f.asignado ? 'selected' : ''}>Todos</option>
      <option value="yo" ${f.asignado === 'yo' ? 'selected' : ''}>Solo a mí</option>
    </select></label>
    <label class="casilla"><input type="checkbox" id="filtro-sin-tarea" ${f.sinTarea ? 'checked' : ''}> Ocultar los que ya tienen tarea</label>
    ${hayFiltros ? '<button class="enlace" data-accion="limpiar-filtros">Quitar filtros</button>' : ''}
    ${ocultas ? `<div class="excluidas">${ocultas}</div>` : ''}`;
}

// Cada consulta lleva un número: si cambias los filtros antes de que llegue la respuesta, la vieja se descarta.
let consultaIssuesActual = 0;

async function cargarIssues() {
  const nombre = E.actual;
  const numero = ++consultaIssuesActual;
  E.issues = null;
  E.issuesInfo = null;
  E.errorIssues = null;
  renderListaIssues();
  try {
    const r = await api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/issues?${consultaIssues(1)}`);
    if (nombre !== E.actual || numero !== consultaIssuesActual) return;
    E.issues = r.issues;
    E.issuesInfo = { total: r.total, pagina: r.pagina, paginas: r.paginas };
  } catch (e) {
    if (nombre !== E.actual || numero !== consultaIssuesActual) return;
    E.errorIssues = e.message;
  }
  renderListaIssues();
}

// GitLab y GitHub entregan de a 100; esto agrega la página siguiente a la lista.
async function cargarMasIssues() {
  const nombre = E.actual;
  const numero = consultaIssuesActual;
  try {
    const siguiente = E.issuesInfo.pagina + 1;
    const r = await api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/issues?${consultaIssues(siguiente)}`);
    if (nombre !== E.actual || !E.issues || numero !== consultaIssuesActual) return;
    const vistos = new Set(E.issues.map((i) => i.iid));
    E.issues.push(...r.issues.filter((i) => !vistos.has(i.iid)));
    E.issuesInfo = { total: r.total, pagina: r.pagina, paginas: r.paginas };
  } catch (e) {
    aviso(e.message, 'error');
  }
  if (nombre === E.actual) renderListaIssues();
}

async function cargarTareas() {
  const nombre = E.actual;
  try {
    const lista = await api('GET', `/api/tareas?proyecto=${encodeURIComponent(nombre)}`);
    if (nombre !== E.actual) return;
    E.tareas = lista;
  } catch (e) {
    aviso(e.message, 'error');
  }
  renderCabecera();
  renderPestanas();
  if (E.pestana === 'tareas') renderContenido();
}

async function abrirTarea(id) {
  try {
    const datos = await api('GET', `/api/tareas/${id}`);
    E.modal = { tipo: 'tarea', id, datos };
    renderModal(true);
    actualizarDireccion();
  } catch (e) {
    aviso(e.message, 'error');
  }
}

const refrescarTareaAbierta = demorar(async () => {
  if (!E.modal || E.modal.tipo !== 'tarea') return;
  try {
    const datos = await api('GET', `/api/tareas/${E.modal.id}`);
    if (!E.modal || E.modal.id !== datos.id) return;
    E.modal.datos = datos;
    renderModal(false);
  } catch { /* se reintentará con el siguiente evento */ }
}, 400);

const refrescarProyecto = demorar(() => {
  if (E.actual) cargarDetalle();
  cargarProyectos();
}, 800);

const refrescarLista = demorar(cargarProyectos, 1500);

function seleccionarProyecto(nombre) {
  E.actual = nombre;
  E.detalle = null;
  E.errorDetalle = null;
  E.issues = null;
  E.errorIssues = null;
  E.seleccion.clear();
  E.ramaBase = null;
  E.tareas = [];
  E.lecciones = null;
  E.buscar = '';
  E.etiquetas = null;
  E.autores = null;
  E.configProyecto = null;
  E.ramasFusionadas = null;
  E.filtrosIssues = leerFiltrosIssues(nombre);
  guardarPreferencia('proyecto', nombre);
  actualizarDireccion();
  renderLista();
  renderPrincipal();
  cargarDetalle();
  cargarTareas();
}

// ---------- Render: barra y lista ----------

function renderEstadoGlobal() {
  const s = E.estado;
  if (!s) {
    $('#estado-global').innerHTML = '<span class="chip rojo">Sin conexión con el panel</span>';
    return;
  }
  $('#estado-global').innerHTML = [
    E.versionPagina && `${s.version}|${s.web}` !== E.versionPagina
      ? '<button class="chip acento boton-chip" data-accion="recargar" title="El panel se actualizó mientras tenías esta pestaña abierta">Panel actualizado · Recargar</button>' : '',
    ...Object.entries(FUENTES).filter(([tipo]) => s[tipo] || E.proyectos.some((p) => p.remoto && p.remoto.tipo === tipo)).map(([tipo, nombre]) => (s[tipo]
      ? `<span class="chip verde">${nombre} conectado</span>`
      : `<button class="chip ambar boton-chip" data-accion="configuracion" title="Agrega tu token de ${nombre} en Configuración">${nombre} sin token</button>`)),
    s.claude ? `<span class="chip verde" title="${esc(s.claude)}">Claude Code listo</span>` : '<button class="chip rojo boton-chip" data-accion="configuracion" title="Cómo instalarlo y configurarlo">Claude Code no encontrado</button>',
    `<span class="chip" title="Se cambia en Configuración">${s.aprobarPlan ? 'Apruebas cada plan' : 'Trabaja sola: te avisa con la rama'}</span>`,
    s.avisos
      ? '<button class="chip boton-chip" data-accion="probar-aviso" title="Te aviso en Windows cuando un plan o una rama estén listos. Clic para enviar un aviso de prueba.">Avisos de Windows</button>'
      : '<span class="chip" title="Se activan en Configuración">Sin avisos de Windows</span>',
    s.pausaHasta
      ? `<span class="chip ambar" title="Límite de uso de tu suscripción o sin conexión con Claude. Las tareas esperan y continúan solas desde donde quedaron.">En pausa: se reanuda a las ${esc(horaCorta(s.pausaHasta))}</span>`
      : '',
  ].join('');
}

function renderLista() {
  const filtro = E.filtro.toLowerCase();
  const visibles = E.proyectos.filter((p) => p.nombre.toLowerCase().includes(filtro));
  const item = (p) => {
    const marcas = [];
    if (p.ocupado) marcas.push('<span class="punto azul" title="La IA está trabajando"></span>');
    if (p.esperando) marcas.push(`<span class="mini ambar" title="Planes esperando tu aprobación">${p.esperando}</span>`);
    if (p.enCola) marcas.push(`<span class="mini gris" title="Tareas en cola">${p.enCola}</span>`);
    if (p.leccionesPropuestas) marcas.push(`<span class="mini acento" title="Lecciones por revisar">${p.leccionesPropuestas}</span>`);
    // Un proyecto sin historial (por ejemplo, descargado como .zip) se prepara con un clic.
    if (!p.git) {
      return `<div class="proyecto sin-preparar">
        <span class="p-nombre">${esc(p.nombre)}</span>
        <span class="p-meta">Falta prepararlo · <button class="enlace" data-accion="preparar-proyecto" data-nombre="${esc(p.nombre)}">Preparar</button></span>
      </div>`;
    }
    return `<button class="proyecto ${p.nombre === E.actual ? 'activo' : ''}" data-accion="proyecto" data-nombre="${esc(p.nombre)}">
      <span class="p-nombre">${esc(p.nombre)}</span>${marcas.join('')}
      <span class="p-meta">${p.git ? `${esc(p.rama || '')}${conIssues(p.remoto) ? '' : ' · sin GitLab ni GitHub'}` : 'sin git'}</span>
    </button>`;
  };
  const conGit = visibles.filter((p) => p.git);
  const sinGit = visibles.filter((p) => !p.git);
  $('#lista-proyectos').innerHTML = `${conGit.map(item).join('')}
    ${sinGit.length ? `<details class="sin-git"><summary>Sin preparar (${sinGit.length})</summary>${sinGit.map(item).join('')}</details>` : ''}
    ${!visibles.length ? `<p class="nota">${E.proyectos.length ? 'No hay proyectos que coincidan.' : 'No encontré proyectos. Revisa la carpeta de proyectos en <button class="enlace" data-accion="configuracion">Configuración</button>.'}</p>` : ''}`;
}

// ---------- Render: proyecto ----------

function renderPrincipal() {
  const main = $('#principal');
  if (!E.actual) {
    main.innerHTML = E.estado && E.estado.sinConfigurar ? renderBienvenida()
      : `<div class="vacio"><h2>Elige un proyecto</h2><p>La lista sale de la carpeta www de Laragon. Elige un proyecto para ver sus issues, las tareas de la IA y las ramas listas para probar.</p></div>`;
    return;
  }
  if (E.errorDetalle) {
    main.innerHTML = `<div class="vacio"><h2>${esc(E.actual)}</h2><p class="error-caja">${esc(E.errorDetalle)}</p></div>`;
    return;
  }
  if (!E.detalle) {
    main.innerHTML = '<div class="vacio"><p>Cargando…</p></div>';
    return;
  }
  main.innerHTML = '<div id="cabecera"></div><nav id="pestanas" class="pestanas"></nav><section id="contenido"></section>';
  renderCabecera();
  renderPestanas();
  renderContenido();
}

function renderCabecera() {
  const d = E.detalle;
  const el = $('#cabecera');
  if (!el || !d) return;
  const php = d.php && d.php.version ? `PHP ${esc(d.php.version)}` : (d.php && d.php.error ? `<span class="texto-rojo">${esc(d.php.error)}</span>` : '');
  const remoto = d.remoto && d.remoto.web ? `<a href="${esc(d.remoto.web)}" target="_blank" rel="noopener">${esc(d.remoto.ruta)}</a>` : 'sin remoto';
  // Una tarea interrumpida puede haber dejado el proyecto en su rama; eso no es "probar".
  const interrumpida = E.tareas.find((t) => t.estado === 'interrumpida' && t.rama === d.ramaActual);
  const copia = Boolean(d.config && d.config.copia);
  const enCopias = (d.tareasActivas || (d.tareaActiva ? [d.tareaActiva] : [])).filter((id) => id !== d.tareaCarpeta);
  const probando = d.ramaActual.startsWith('ia/') && !interrumpida && !carpetaEnUso(d);
  el.innerHTML = `
    <div class="cab-proyecto">
      <div class="cab-titulo">
        <h1>${esc(d.nombre)}</h1>
        ${d.tipos.map((t) => `<span class="etiqueta">${esc(t)}</span>`).join('')}
      </div>
      <div class="meta">${esc(d.dir)} · ${remoto}${php ? ` · ${php}` : ''}</div>
      <div class="cab-estado">
        <span>Rama actual: <code>${esc(d.ramaActual)}</code></span>
        ${d.totalCambios ? `<span class="chip ambar" title="${esc(d.cambios.join('\n'))}">${d.totalCambios} archivo(s) sin commitear</span>` : '<span class="chip verde">Sin cambios pendientes</span>'}
        <a class="boton secundario chico" href="${esc(d.url)}" target="_blank" rel="noopener">Abrir ${esc(d.url.replace('http://', ''))} ↗</a>
        ${chipPreparacion(d.preparacion)}
      </div>
      ${d.tareaCarpeta ? `<div class="banner azul"><strong>La IA está ajustando <code>${esc(d.ramaActual)}</code> en tu carpeta.</strong> No edites archivos de ${esc(d.nombre)} ni cambies de rama hasta que termine. <button class="enlace" data-accion="ver-tarea" data-id="${esc(d.tareaCarpeta)}">Ver progreso</button></div>` : ''}
      ${d.fusionando ? `<div class="banner azul"><strong>Fusionando en tu carpeta.</strong> No edites archivos de ${esc(d.nombre)} ni cambies de rama hasta que termine. <button class="enlace" data-accion="ver-tarea" data-id="${esc(d.fusionando)}">Ver progreso</button></div>` : ''}
      ${enCopias.length ? `<div class="banner azul">${copia
        ? `<strong>${enCopias.length > 1 ? `La IA está trabajando en ${enCopias.length} tareas a la vez, cada una en su copia de trabajo.` : 'La IA está trabajando en su copia de trabajo.'}</strong> Tu carpeta queda libre: puedes seguir trabajando y probar otras ramas.`
        : `<strong>La IA está trabajando en esta carpeta.</strong> No edites archivos de ${esc(d.nombre)} ni cambies de rama hasta que termine.`} ${enCopias.map((id) => `<button class="enlace" data-accion="ver-tarea" data-id="${esc(id)}">${enCopias.length > 1 ? `Ver ${esc(nombreCorto(id))}` : 'Ver progreso'}</button>`).join(' · ')}</div>` : ''}
      ${probando ? `<div class="banner verde">Estás probando <code>${esc(d.ramaActual)}</code> en ${esc(d.url)}.
        ${d.ramaAntesDeProbar ? `<button class="boton chico" data-accion="volver">Volver a ${esc(d.ramaAntesDeProbar)}</button>` : ''}</div>` : ''}
      ${interrumpida && !d.ocupado ? `<div class="banner rojo"><span>La tarea <strong>${esc(interrumpida.issue.titulo)}</strong> se interrumpió y dejó el proyecto en <code>${esc(d.ramaActual)}</code>.</span>
        <button class="boton chico" data-accion="restaurar" data-id="${esc(interrumpida.id)}">Restaurar mi rama</button></div>` : ''}
    </div>`;
}

// "Probar en local" prepara la rama solo (lib/preparar.js): aquí se ve si sigue, si quedó lista o qué falló.
function chipPreparacion(e) {
  if (!e) return '';
  if (e.estado === 'preparando') return '<button class="chip azul boton-chip" data-accion="probar-ver"><span class="punto azul"></span> Preparando para probar…</button>';
  if (e.estado === 'error') return '<button class="chip rojo boton-chip" data-accion="probar-ver">No se pudo preparar: ver qué pasó</button>';
  return '<button class="chip verde boton-chip" data-accion="probar-ver" title="Qué hizo el panel para dejarla lista">Lista para probar</button>';
}

// En Laravel, "Probar en local" hace solo lo de "Antes de probar" (dependencias, .env, migraciones, pantallas). Los
// seeders corren solos solo en una base nueva: en una que ya tiene datos, los cargas con un botón si los necesitas.
function pasosManuales(t) {
  if (!(E.detalle && E.detalle.tipos.includes('laravel'))) return t.antesDeProbar;
  return t.antesDeProbar.some((a) => /seeders/i.test(a))
    ? ['Hay datos de prueba nuevos o cambiados: si los necesitas, pulsa **Cargar datos de prueba** en la ventana de «Probar en local».'] : [];
}

const ICONO_PASO = { pendiente: '<span class="paso-icono">·</span>', corriendo: '<span class="paso-icono"><span class="punto azul"></span></span>', ok: '<span class="paso-icono texto-verde">✔</span>', error: '<span class="paso-icono texto-rojo">✖</span>' };

function renderPreparacion(e) {
  const titulo = { preparando: 'Preparando para probar', listo: 'Lista para probar', error: 'No se pudo preparar' }[e.estado];
  const pasos = e.pasos.map((p) => `<li class="paso-prep ${esc(p.estado)}">${ICONO_PASO[p.estado] || ''}<div><div>${esc(p.nombre)}</div>${p.detalle ? `<div class="meta">${esc(p.detalle)}</div>` : ''}</div></li>`).join('');
  const notas = e.notas.map((n) => `<div class="nota-caja">${esc(n)}</div>`).join('');
  const conBase = e.pasos.some((p) => p.id === 'bd' || p.id === 'datos');
  let pie = '<p class="nota">Puedes cerrar esta ventana: sigue sola y el panel te avisa al terminar.</p>';
  if (e.estado === 'listo') {
    pie = `<div class="fila-botones derecha">
      ${conBase ? '<button class="boton secundario" data-accion="probar-datos" title="Vuelve a correr los seeders">Cargar datos de prueba</button>' : ''}
      ${e.tareaId ? `<button class="boton secundario" data-accion="ver-tarea" data-id="${esc(e.tareaId)}">Ver qué probar</button>` : ''}
      ${e.url ? `<a class="boton" href="${esc(e.url)}" target="_blank" rel="noopener">Abrir ${esc(e.url.replace('http://', ''))} ↗</a>` : ''}</div>`;
  } else if (e.estado === 'error') {
    const err = e.error;
    const arreglar = !err.deEntorno && e.tareaId
      ? (err.arregloPedido ? '<span class="chip verde">La IA ya lo está arreglando</span>' : '<button class="boton" data-accion="probar-arreglar">Que la IA lo arregle</button>')
      : '';
    pie = `<div class="${err.deEntorno ? 'aviso-caja' : 'error-caja'}"><strong>${esc(err.paso)}:</strong> ${esc(err.ayuda)}</div>
      <details class="salida-det"><summary>Ver el error completo</summary><pre class="salida">${esc(err.salida)}</pre></details>
      <div class="fila-botones derecha"><button class="boton secundario" data-accion="probar-reintentar">Reintentar</button>${arreglar}</div>`;
  }
  return `<div class="modal-cab">
      <div><h2>${titulo} <code>${esc(e.rama)}</code></h2><div class="meta">El panel hace estos pasos solo: no hace falta abrir una terminal.</div></div>
      <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button>
    </div>
    <div class="modal-cuerpo"><ol class="pasos-prep">${pasos}</ol>${notas}${pie}</div>`;
}

function renderPestanas() {
  const el = $('#pestanas');
  if (!el || !E.detalle) return;
  const activas = E.tareas.filter((t) => ACTIVAS.includes(t.estado)).length;
  const pestanas = [
    ['issues', 'Issues'],
    ['tareas', `Tareas${activas ? ` <span class="mini azul">${activas}</span>` : ''}`],
    ['ramas', `Ramas IA${E.detalle.ramasIa.length ? ` <span class="mini gris">${E.detalle.ramasIa.length}</span>` : ''}`],
    ['lecciones', `Conocimiento${E.detalle.lecciones.propuestas ? ` <span class="mini acento" title="Lecciones por revisar">${E.detalle.lecciones.propuestas}</span>` : ''}`],
    ['ajustes', 'Opciones'],
  ];
  el.innerHTML = pestanas.map(([id, texto]) =>
    `<button class="pestana ${E.pestana === id ? 'activa' : ''}" data-accion="pestana" data-id="${id}">${texto}</button>`).join('');
}

function renderContenido() {
  const el = $('#contenido');
  if (!el || !E.detalle) return;
  if (E.pestana === 'issues') renderIssues(el);
  else if (E.pestana === 'tareas') renderTareas(el);
  else if (E.pestana === 'lecciones') renderLecciones(el);
  else if (E.pestana === 'ajustes') renderAjustesProyecto(el);
  else renderRamas(el);
}

// ---------- Configuración ----------

function renderBienvenida() {
  return `<div class="bienvenida tarjeta">
    <h2>Configura el panel</h2>
    <p>Antes de empezar, el panel necesita encontrar Laragon y tus proyectos, y tener Claude Code listo.</p>
    <ol>
      <li>Instala Laragon y pon tus proyectos (con git) en su carpeta <code>www</code>.</li>
      <li>Instala Claude Code y ejecuta <code>claude</code> una vez en una terminal para iniciar sesión.</li>
      <li>Abre <strong>Configuración</strong>: revisa la carpeta de Laragon y, si tus issues están en GitLab o GitHub, pega tu token.</li>
      <li>Elige un proyecto en la lista de la izquierda.</li>
    </ol>
    <div class="fila-botones"><button class="boton" data-accion="configuracion">Abrir configuración</button></div>
    <p class="meta">El paso a paso completo está en <code>docs/MANUAL.md</code>, dentro de la carpeta del panel.</p>
  </div>`;
}

function campoConfig(d, clave, etiqueta, ayuda = '', { tipo = 'text', ancho = false, placeholder } = {}) {
  const sistema = d.sistema.includes(clave)
    ? '<span class="meta texto-ambar">Está definida en las variables de entorno de Windows: esa manda sobre lo que guardes aquí.</span>' : '';
  return `<label class="campo-config${ancho ? ' ancho' : ''}">${etiqueta}
    <input name="${clave}" type="${tipo}" value="${esc(d.valores[clave] || '')}" placeholder="${esc(placeholder != null ? placeholder : d.defectos[clave] || '')}" autocomplete="off" spellcheck="false">
    ${ayuda ? `<span class="meta">${ayuda}</span>` : ''}${sistema}</label>`;
}

function siNoConfig(d, clave, etiqueta, ayuda = '') {
  const v = d.valores[clave] || d.defectos[clave] || 'no';
  return `<label class="campo-config">${etiqueta}
    <select name="${clave}"><option value="si" ${v === 'si' ? 'selected' : ''}>Sí</option><option value="no" ${v !== 'si' ? 'selected' : ''}>No</option></select>
    ${ayuda ? `<span class="meta">${ayuda}</span>` : ''}</label>`;
}

// Ejemplo de cómo queda un commit con el formato escrito (o el de por defecto si el campo está vacío).
function vistaCommit(formato, esIssue) {
  const valores = { numero: '123', tipo: 'Fix', texto: esIssue ? 'Agregar filtro por fecha al reporte de ventas' : 'Corregir el total del reporte de ventas' };
  return String(formato).replace(/\{(numero|tipo|texto)\}/g, (_, clave) => valores[clave]);
}

function campoCommit(d, clave, etiqueta, ayuda) {
  const esIssue = clave === 'FORMATO_COMMIT_ISSUE';
  return `<label class="campo-config">${etiqueta}
    <input name="${clave}" value="${esc(d.valores[clave] || '')}" placeholder="${esc(d.defectos[clave])}" data-defecto="${esc(d.defectos[clave])}" autocomplete="off" spellcheck="false">
    <span class="meta">${ayuda}</span>
    <span class="meta vista-commit">Así queda: <code data-vista="${clave}">${esc(vistaCommit(d.valores[clave] || d.defectos[clave], esIssue))}</code></span></label>`;
}

function renderConfiguracion(d) {
  const cab = `<div class="modal-cab"><div><h2>Configuración</h2>
      <div class="meta">Solo necesitas el token de GitLab o de GitHub (donde estén tus issues): lo demás se detecta solo. Se guarda en el archivo <code>.env</code> del panel, solo en tu equipo.</div></div>
    <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button></div>`;
  if (!d) return `${cab}<div class="modal-cuerpo"><p class="nota">Comprobando Laragon, Git, Claude Code y los issues…</p></div>`;
  const comprobaciones = d.comprobaciones.map((c) => `<li class="${c.ok ? 'ok' : 'mal'}"><span class="icono">${c.ok ? '✔' : '✖'}</span>
    <span><strong>${esc(c.nombre)}</strong>: ${esc(c.detalle)}</span>
    ${c.ayuda ? `<span class="ayuda">${esc(c.ayuda)}${c.enlace ? ` <a href="${esc(c.enlace.url)}" target="_blank" rel="noopener">${esc(c.enlace.texto)} ↗</a>` : ''}</span>` : ''}</li>`).join('');
  // Lo técnico va cerrado; se abre solo si algo de eso falla.
  const fallaAvanzado = d.comprobaciones.some((c) => !c.ok && ['Claude Code', 'OpenCode', 'Laragon', 'PHP de Laragon', 'Proyectos'].includes(c.nombre));
  const token = d.token.guardado ? `Guardado (termina en ${d.token.final}). Vacío = no cambia` : 'Pega aquí el token';
  const crearToken = d.gitlab.length
    ? `<p class="meta">Tus proyectos usan ${d.gitlab.map((g) => `<strong>${esc(g.host)}</strong>`).join(', ')} (lo saco del remoto <code>origin</code> de cada uno). Pulsa el botón: se abre GitLab con el nombre y el permiso <code>read_api</code> ya marcados; pulsa <strong>Create token</strong>, cópialo y pégalo aquí.</p>
      <div class="fila-botones">${d.gitlab.map((g) => `<a class="boton secundario chico" href="${esc(g.url)}" target="_blank" rel="noopener">Crear token en ${esc(g.host)} ↗</a>`).join('')}</div>`
    : `<p class="meta">Ninguno de tus proyectos tiene un remoto de GitLab todavía: no hace falta token, puedes trabajar con <strong>Peticiones propias</strong>. Los issues se leen del GitLab del remoto <code>origin</code> de cada proyecto. Si quieres crear el token desde ya, escribe la dirección de tu GitLab:</p>
      <div class="fila-botones crear-token-manual"><input id="gitlab-manual" placeholder="gitlab.com o git.tuempresa.com" spellcheck="false"><button class="boton secundario chico" data-accion="crear-token-manual">Crear token ↗</button></div>`;
  const gh = d.github;
  const tokenGithub = gh.token.guardado ? `Guardado (termina en ${gh.token.final}). Vacío = no cambia`
    : gh.gh ? 'Vacío = usa tu sesión de GitHub CLI' : 'Pega aquí el token';
  const bloqueGithub = `<h4>GitHub</h4>
      <p class="meta">${gh.repos ? `${gh.repos} de tus proyectos están en GitHub.` : 'Ninguno de tus proyectos está en GitHub todavía.'} Pulsa el botón: se abre GitHub con el nombre y el permiso <strong>Issues: solo lectura</strong> ya puestos; en <strong>Repository access</strong> elige tus repositorios, pulsa <strong>Generate token</strong>, cópialo y pégalo aquí.${gh.gh ? ' Mientras no pegues uno, se usa tu sesión de GitHub CLI (<code>gh</code>).' : ' Los repositorios públicos se leen aun sin token.'}</p>
      <div class="fila-botones"><a class="boton secundario chico" href="${esc(gh.url)}" target="_blank" rel="noopener">Crear token en GitHub ↗</a></div>
      <div class="config-campos">
        ${campoConfig(d, 'GITHUB_TOKEN', 'Token de GitHub', 'Solo se usa para leer issues y sus imágenes: el panel nunca sube nada a GitHub.', { tipo: 'password', placeholder: tokenGithub })}
      </div>
      ${gh.token.guardado ? '<div class="fila-botones"><button class="boton fantasma chico" data-accion="quitar-token" data-proveedor="github">Quitar el token de GitHub</button></div>' : ''}`;
  const modelo = d.valores.CLAUDE_MODELO || '';
  const modelos = [['', 'El predeterminado de tu Claude Code'], ['opus', 'Opus (el más capaz)'], ['sonnet', 'Sonnet (más rápido)'], ['haiku', 'Haiku (el más rápido y económico)']];
  if (modelo && !modelos.some(([v]) => v === modelo)) modelos.push([modelo, modelo]);
  const carpetas = d.carpetas.length
    ? `<div class="carpetas-ocultas">${d.carpetas.map((c) => `<label class="casilla"><input type="checkbox" class="carpeta-oculta" value="${esc(c.nombre)}" ${c.oculta ? 'checked' : ''}> ${esc(c.nombre)}${c.git ? '' : ' <span class="meta">(sin git)</span>'}${c.falta ? ' <span class="meta">(ya no existe)</span>' : ''}</label>`).join('')}</div>`
    : '<p class="meta">No hay carpetas en la carpeta de proyectos.</p>';
  return `${cab}<div class="modal-cuerpo"><form id="form-config" class="config" autocomplete="off">
    <section class="config-seccion"><h3>Estado</h3><ul class="comprobaciones">${comprobaciones}</ul>
      <div class="fila-botones"><button class="boton secundario chico" data-accion="comprobar-configuracion">Volver a comprobar</button></div></section>
    <section class="config-seccion"><h3>1. Issues (GitLab o GitHub)</h3>
      <p class="meta">Solo el de donde estén tus issues. Sin ninguno, igual puedes trabajar con <strong>Peticiones propias</strong>.</p>
      <h4>GitLab</h4>
      ${crearToken}
      <div class="config-campos">
        ${campoConfig(d, 'GITLAB_TOKEN', 'Token de GitLab', 'Solo se usa para leer issues y sus imágenes: el panel nunca sube nada a GitLab.', { tipo: 'password', placeholder: token })}
      </div>
      ${d.token.guardado ? '<div class="fila-botones"><button class="boton fantasma chico" data-accion="quitar-token" data-proveedor="gitlab">Quitar el token de GitLab</button></div>' : ''}
      ${bloqueGithub}</section>
    <section class="config-seccion"><h3>2. Cómo trabaja la IA</h3><div class="config-campos">
      ${siNoConfig(d, 'APROBAR_PLAN', 'Aprobar cada plan antes de implementar', 'No = la IA trabaja sola y te avisa con la rama lista para probar.')}
      ${campoTareasALaVez(d)}
      ${siNoConfig(d, 'LECCIONES', 'Aprender de los errores', 'Después de cada tarea y de cada ajuste que pidas, un agente convierte lo que salió mal (revisión, pruebas, lo que corregiste al probar) en reglas para no repetirlo.')}
      ${siNoConfig(d, 'LECCIONES_AUTO', 'Usar lo aprendido sin esperar mi aprobación', 'Sí = cada lección nueva se usa desde la próxima tarea y la revisas cuando quieras en Conocimiento. No = espera a que la aceptes.')}
      ${siNoConfig(d, 'FUSION_IA', 'Resolver conflictos con IA al fusionar', 'Si tu rama cambió las mismas líneas que la de la IA, un agente une los dos cambios. Si no puede, no se fusiona nada.')}
      <label class="campo-config">Modelo <select name="CLAUDE_MODELO">${modelos.map(([v, t]) => `<option value="${esc(v)}" ${v === modelo ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        <span class="meta">Con el predeterminado, todos los agentes usan el mismo modelo que tu Claude Code en el chat.</span></label>
      ${campoCommit(d, 'FORMATO_COMMIT_ISSUE', 'Commit de un issue', '<code>{numero}</code> = número del issue, <code>{texto}</code> = explicación breve.')}
      ${campoCommit(d, 'FORMATO_COMMIT_PETICION', 'Commit de una petición propia', '<code>{tipo}</code> = Feature o Fix, <code>{texto}</code> = explicación breve.')}
    </div></section>
    <details class="config-seccion avanzado" ${fallaAvanzado ? 'open' : ''}><summary>Avanzado <span class="meta">(normalmente no hace falta tocarlo)</span></summary>
      <div class="config-campos">
        ${campoConfig(d, 'LARAGON_DIR', 'Carpeta de Laragon', 'Se detecta sola. De ahí salen PHP, Node y MySQL.')}
        ${campoConfig(d, 'LARAGON_WWW', 'Carpeta de proyectos', 'Vacío = la carpeta www de Laragon.')}
        ${campoConfig(d, 'CLAUDE_BIN', 'Comando de Claude Code', 'Vacío = <code>claude</code>. Si no lo encuentra, pon la ruta que muestra <code>where claude</code> en una terminal.')}
        <label class="campo-config">Motor de los agentes <select name="MOTOR">${[['claude', 'Claude Code'], ['opencode', 'OpenCode (Ollama, OpenRouter, OpenAI…)']].map(([v, t]) => `<option value="${v}" ${(d.valores.MOTOR || d.defectos.MOTOR || 'claude') === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <span class="meta">El de todos los proyectos; cada proyecto puede elegir otro en sus Opciones. OpenCode usa el modelo de abajo.</span></label>
        ${campoConfig(d, 'OPENCODE_MODELO', 'Modelo de OpenCode', 'Como <code>proveedor/modelo</code>, por ejemplo <code>ollama/qwen3-coder:30b</code> u <code>openrouter/deepseek/deepseek-chat</code>. Lista: <code>opencode models</code>.', { placeholder: '' })}
        ${campoConfig(d, 'OPENCODE_BIN', 'Comando de OpenCode', 'Vacío = <code>opencode</code>.')}
        ${campoConfig(d, 'GITLAB_ALIAS', 'Alias de GitLab', 'Solo si algunos remotos usan un nombre viejo de tu GitLab: <code>nombre_viejo=nombre_nuevo</code>.', { placeholder: '' })}
        ${siNoConfig(d, 'BD_LECTURA', 'Consultas de solo lectura a MySQL', 'Los agentes pueden leer la base de datos del proyecto (con los datos de su .env); nunca modificarla.')}
        ${siNoConfig(d, 'AVISOS_WINDOWS', 'Avisos de Windows', 'Te avisa cuando una rama queda lista o una tarea falla.')}
        <div class="campo-config ancho">Ocultar del panel <span class="meta">Marca las carpetas que no quieres ver en la lista de proyectos.</span>${carpetas}</div>
      </div>
      <p class="meta">Otras opciones (velocidad, modelo y esfuerzo por agente) se ponen a mano en el <code>.env</code>: ver "Opciones avanzadas" en <code>docs/MANUAL.md</code>.</p>
    </details>
    <div class="fila-botones"><button class="boton" data-accion="guardar-configuracion">Guardar</button></div>
  </form></div>`;
}

// Cuántas tareas trabajan a la vez sumando todos los proyectos. Cuántas en un mismo proyecto se elige en sus Opciones.
function campoTareasALaVez(d) {
  const actual = Number(d.valores.MAX_TAREAS_PARALELO || d.defectos.MAX_TAREAS_PARALELO || 1);
  const opciones = Array.from({ length: 8 }, (_, i) => i + 1)
    .map((n) => `<option value="${n}" ${n === actual ? 'selected' : ''}>${n === 1 ? '1 (una tras otra)' : n}</option>`).join('');
  return `<label class="campo-config">Tareas a la vez (todos los proyectos) <select name="MAX_TAREAS_PARALELO">${opciones}</select>
    <span class="meta">Las demás esperan en la cola. Cuántas puede tener cada proyecto se elige en sus <strong>Opciones</strong>. Más tareas a la vez terminan antes, pero gastan tu plan de IA más rápido y usan más el computador.</span></label>`;
}

async function abrirConfiguracion() {
  E.modal = { tipo: 'config', datos: null };
  renderModal();
  const datos = await api('GET', '/api/configuracion');
  if (E.modal && E.modal.tipo === 'config') {
    E.modal.datos = datos;
    renderModal();
  }
}

async function cargarConfigProyecto() {
  const nombre = E.actual;
  try {
    const r = await api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/configuracion`);
    if (E.actual !== nombre) return;
    E.configProyecto = r;
  } catch (e) {
    E.configProyecto = { error: e.message };
  }
  if (E.pestana === 'ajustes') renderContenido();
}

function renderAjustesProyecto(el) {
  const d = E.configProyecto;
  if (!d) {
    el.innerHTML = '<p class="nota">Cargando…</p>';
    cargarConfigProyecto();
    return;
  }
  if (d.error) {
    el.innerHTML = `<div class="error-caja">${esc(d.error)}</div>`;
    return;
  }
  const c = d.config;
  const o = d.opciones;
  const s = d.sugerencias || {};
  const opciones = (lista, actual, vacio) => `<option value="">${esc(vacio)}</option>${lista.map((x) => `<option ${x === actual ? 'selected' : ''}>${esc(x)}</option>`).join('')}${actual && !lista.includes(actual) ? `<option selected>${esc(actual)}</option>` : ''}`;
  // Lo que el panel dedujo del proyecto: se aplica solo si pulsas "Usar" y luego Guardar.
  const sugerir = (campo, sug, actual) => (sug && !actual
    ? `<span class="sugerencia">Sugerencia: <code>${esc(sug.valor)}</code>, porque ${esc(sug.motivo)}. <button class="enlace" data-accion="usar-sugerencia" data-campo="${campo}" data-valor="${esc(sug.valor)}">Usar</button></span>` : '');
  const info = (texto, actual) => (texto && !actual ? `<span class="sugerencia">${esc(texto)}</span>` : '');
  const conectados = (s.conectados || []).map((x) => `<p class="sugerencia">Su <code>.env</code> apunta a <strong>${esc(x.nombre)}.test</strong> (<code>${esc(x.variable)}</code>).
    <button class="enlace" data-accion="usar-sugerencia" data-campo="api_repo" data-valor="${esc(x.nombre)}">Usarlo como API de los PDF</button> ·
    <button class="enlace" data-accion="usar-sugerencia" data-campo="editables" data-valor="${esc(x.nombre)}">Que la IA lo pueda editar</button> ·
    <button class="enlace" data-accion="usar-sugerencia" data-campo="relacionados" data-valor="${esc(x.nombre)}">Que solo lo lea</button></p>`).join('')
    + (s.documentacion || []).map((n) => `<p class="sugerencia"><strong>${esc(n)}</strong> parece la documentación de este sistema.
    <button class="enlace" data-accion="usar-sugerencia" data-campo="editables" data-valor="${esc(n)}">Que la IA la pueda editar</button> ·
    <button class="enlace" data-accion="usar-sugerencia" data-campo="relacionados" data-valor="${esc(n)}">Que solo la lea</button></p>`).join('');
  el.innerHTML = `<form id="form-proyecto" class="config" autocomplete="off">
    <p class="nota">Opciones de <strong>${esc(E.actual)}</strong> para los agentes. Un proyecto sin opciones funciona igual (solo no compila el front ni corre pruebas). Las sugerencias salen de su <code>composer.json</code>, <code>package.json</code>, <code>phpunit.xml</code> y <code>.env</code>. Se guarda en <code>config/proyectos.json</code>, solo en tu equipo.</p>
    <section class="config-seccion"><h3>Entorno</h3><div class="config-campos">
      <label class="campo-config">Versión de PHP <select name="php">${opciones(o.php, c.php, `Automática: ${s.php || 'la que pide composer.json'}`)}</select>
        <span class="meta">Para <code>php -l</code>, artisan y las pruebas. Déjala en automática salvo que necesites otra.</span></label>
      <label class="campo-config">Comando para compilar el front <input name="compilar" value="${esc(c.compilar)}" list="scripts-npm" placeholder="Vacío = no compila" spellcheck="false">
        <datalist id="scripts-npm">${o.scripts.map((x) => `<option value="npm run ${esc(x)}">`).join('')}</datalist>
        <span class="meta">Solo si el proyecto guarda lo compilado en git (<code>public/js</code>…): el panel compila y lo incluye en el commit.</span>
        ${sugerir('compilar', s.compilar, c.compilar)}${info(s.compilarInfo, c.compilar)}</label>
      <label class="campo-config">Node para compilar <select name="node">${opciones(o.node, c.node, 'El que tiene activo Laragon')}</select>
        <span class="meta">Solo importa si compila.</span>
        ${sugerir('node', s.node, c.node)}${info(s.nodeInfo, c.node)}</label>
      <label class="campo-config">Comando de pruebas <input name="pruebas" value="${esc(c.pruebas)}" placeholder="Vacío = sin pruebas" spellcheck="false">
        <span class="meta texto-ambar">Solo si las pruebas usan una base de datos de pruebas: con tu base local podrían borrar datos.</span>
        ${sugerir('pruebas', s.pruebas, c.pruebas)}${info(s.pruebasInfo, c.pruebas)}</label>
      <label class="campo-config">Tareas a la vez en este proyecto <select name="paralelo">${Array.from({ length: o.maxPorProyecto || 4 }, (_, i) => i + 1)
        .map((n) => `<option value="${n}" ${n === (c.paralelo || 1) ? 'selected' : ''}>${n === 1 ? '1 (una tras otra)' : n}</option>`).join('')}</select>
        <span class="meta">Con 2 o más, cada tarea trabaja en su propia copia aparte (se activa sola). La primera vez cada copia tarda unos minutos en prepararse y ocupa espacio en disco. En total, el panel hace hasta <strong>${esc(String(o.maxParalelo || 1))}</strong> a la vez (se cambia en Configuración).</span></label>
      <label class="campo-config ancho"><span class="casilla"><input type="checkbox" name="copia" ${c.copia ? 'checked' : ''}> Trabajar en una copia aparte</span>
        <span class="meta">La IA trabaja en <code>datos/copias/${esc(E.actual)}</code>, un <em>git worktree</em>: otra carpeta con el mismo repositorio. Tu carpeta queda libre para seguir trabajando y las ramas <code>ia/</code> aparecen igual en ella para "Probar en local". Lo que git ignora (<code>.env</code>, <code>vendor</code>, <code>node_modules</code>…) se toma de tu carpeta.</span></label>
    </div></section>
    <section class="config-seccion"><h3>Otros repos</h3>${conectados}<div class="config-campos">
      <label class="campo-config">Repos que puede editar <select name="editables" multiple>${o.proyectos.map((p) => `<option ${c.editables.includes(p) ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
        <span class="meta">Por ejemplo, la documentación del sistema. La IA los edita solo cuando el issue o el ajuste lo necesita, en una copia aparte (<code>datos/copias-otros</code>) y en una rama <code>ia/</code> con el mismo nombre que la de la tarea. "Probar en local" abre esa rama en su carpeta y "Fusionar" la lleva a su rama como un solo commit sin el número del issue. Ctrl+clic para elegir varios.</span></label>
      <label class="campo-config">Repos que solo puede leer <select name="relacionados" multiple>${o.proyectos.map((p) => `<option ${c.relacionados.includes(p) ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
        <span class="meta">Para entender cómo se conectan con este proyecto, sin tocarlos. Ctrl+clic para elegir varios.</span></label>
      <label class="campo-config">API que genera los PDF <select name="api_repo">${opciones(o.proyectos, c.api.repo, 'Ninguno')}</select>
        <span class="meta">Si este proyecto manda los documentos a otro repo que arma los PDF, la IA lo puede editar cuando el issue lo necesita, en su propia rama <code>ia/</code> (igual que los repos que puede editar).</span></label>
      <label class="campo-config">Copia local de ese API <select name="api_local">${opciones(o.proyectos, c.api.local, 'Ninguna')}</select>
        <span class="meta">Opcional: la copia con la que este proyecto prueba en tu equipo; recibe el mismo cambio.</span></label>
    </div></section>
    <section class="config-seccion"><h3>Motor de los agentes</h3><div class="config-campos">
      <label class="campo-config">Motor <select name="motor">
        <option value="" ${!c.motor ? 'selected' : ''}>El del panel (${o.motorPanel === 'opencode' ? 'OpenCode' : 'Claude Code'})</option>
        <option value="claude" ${c.motor === 'claude' ? 'selected' : ''}>Claude Code</option>
        <option value="opencode" ${c.motor === 'opencode' ? 'selected' : ''}>OpenCode (Ollama local, OpenRouter, OpenAI…)</option></select>
        <span class="meta">Con OpenCode los agentes corren con el modelo que elijas, también uno local de Ollama. Mismos permisos que con Claude: solo editan la carpeta de la tarea y nunca hacen commits.</span></label>
      <label class="campo-config">Modelo de OpenCode <input name="modelo" value="${esc(c.modelo)}" list="modelos-opencode" placeholder="Vacío = el de Configuración (OPENCODE_MODELO)" spellcheck="false">
        <datalist id="modelos-opencode">${(o.modelosOpenCode || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        <span class="meta">Solo con OpenCode. <code>proveedor/modelo</code>; un modelo local necesita contexto amplio (en Ollama, <code>OLLAMA_CONTEXT_LENGTH</code> de 32768 o más).</span></label>
    </div></section>
    <section class="config-seccion"><h3>Instrucciones para los agentes</h3>
      <label class="campo-config ancho"><textarea name="instrucciones" rows="5" placeholder="Ej.: los textos de la interfaz van en español; las consultas siempre filtran por la empresa actual.">${esc(c.instrucciones)}</textarea>
        <span class="meta">Las reciben todos los agentes de este proyecto.</span></label>
    </section>
    <div class="fila-botones"><button class="boton" data-accion="guardar-config-proyecto">Guardar opciones</button></div>
  </form>`;
}

// ---------- Pestaña Issues ----------

function renderIssues(el) {
  const d = E.detalle;
  el.innerHTML = `
    <div class="herramientas">
      <label class="campo-linea">Crear ramas desde
        <select id="rama-base">${d.ramas.map((r) => `<option ${r === E.ramaBase ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
      </label>
      <form id="form-buscar" class="buscador">
        <input id="buscar-issues" type="search" placeholder="Buscar issues abiertos…" value="${esc(E.buscar)}">
        <button class="boton secundario">Buscar</button>
      </form>
    </div>
    ${conIssues(d.remoto) ? `<div id="filtros-issues" class="filtros-issues">${barraFiltros()}</div>` : ''}
    <details class="tarjeta manual" ${conIssues(d.remoto) && E.estado && E.estado[d.remoto.tipo] ? '' : 'open'}>
      <summary>Petición propia (sin issue): el commit se marca como Feature o Fix</summary>
      <form id="form-manual" class="form-manual" data-zona="peticion">
        <input name="titulo" placeholder="Qué quieres, en una línea. Ej.: Agregar filtro por fecha en el listado de facturas" required>
        <textarea name="descripcion" rows="5" placeholder="Describe qué hay que hacer y cómo sabrás que quedó bien. Puedes pegar capturas con Ctrl+V o arrastrarlas aquí."></textarea>
        <div id="adjuntos-peticion" class="adjuntos">${previaAdjuntos('peticion')}</div>
        <div class="fila-botones derecha">
          <label class="campo-linea">Commit
            <select name="tipo">
              <option value="">Que lo decida la IA</option>
              <option value="feature">Feature (algo nuevo o una mejora)</option>
              <option value="fix">Fix (corrige un error)</option>
            </select>
          </label>
          <label class="boton secundario">Adjuntar imágenes<input type="file" accept="image/*" multiple hidden data-zona="peticion"></label>
          <button class="boton" id="enviar-peticion" type="submit">Hacerla con IA</button>
        </div>
      </form>
    </details>
    <div id="issues-lista"></div>
    <div id="pie-seleccion" class="pie-seleccion"></div>`;
  renderListaIssues();
  if (E.issues === null && !E.errorIssues) cargarIssues();
  if (E.etiquetas === null && conIssues(d.remoto)) cargarEtiquetas();
}

function renderListaIssues() {
  const el = $('#issues-lista');
  if (!el) return;
  const d = E.detalle;
  if (!conIssues(d.remoto)) {
    el.innerHTML = '<p class="nota">Este proyecto no tiene un remoto de GitLab ni de GitHub. Usa una petición propia.</p>';
  } else if (d.remoto.tipo === 'gitlab' && E.estado && !E.estado.gitlab) {
    el.innerHTML = `<div class="tarjeta nota-caja"><strong>Falta el token de GitLab.</strong> Créalo en ${esc(d.remoto.host)} → Preferencias → Access Tokens (solo el permiso <code>read_api</code>), pégalo en <button class="enlace" data-accion="configuracion">Configuración</button>. Mientras tanto puedes usar tareas manuales.</div>`;
  } else if (E.errorIssues) {
    el.innerHTML = `<p class="error-caja">${esc(E.errorIssues)}</p>`;
  } else if (E.issues === null) {
    el.innerHTML = `<p class="nota">Cargando issues de ${fuente(d.remoto)}…</p>`;
  } else if (!issuesVisibles().length) {
    el.innerHTML = `<p class="nota">No hay issues abiertos que coincidan.</p>${piePaginacion()}`;
  } else {
    el.innerHTML = issuesVisibles().map((i) => {
      const activa = i.tarea && ACTIVAS.includes(i.tarea.estado);
      const zona = `issue-${i.iid}`;
      if (!E.capturas[zona]) E.capturas[zona] = [];
      // Info adicional para la IA: se ve al marcar el issue y viaja con él al ejecutar.
      const nota = `<div class="nota-issue" data-zona="${zona}">
            <textarea data-nota="${i.iid}" rows="2" placeholder="Info adicional para la IA (opcional): dónde está, cómo reproducirlo, qué espera el cliente, qué no tocar… Puedes pegar capturas con Ctrl+V.">${esc(E.notas[i.iid] || '')}</textarea>
            <div id="adjuntos-${zona}" class="adjuntos">${previaAdjuntos(zona)}</div>
            <div><label class="boton secundario chico">Adjuntar imágenes<input type="file" accept="image/*" multiple hidden data-zona="${zona}"></label></div>
          </div>`;
      return `<div class="issue ${E.seleccion.has(i.iid) ? 'marcado' : ''}">
        <input type="checkbox" id="issue-${i.iid}" data-accion="marcar" data-iid="${i.iid}" ${E.seleccion.has(i.iid) ? 'checked' : ''} ${activa ? 'disabled title="Ya tiene una tarea en curso"' : ''}>
        <div class="issue-cuerpo">
          <label for="issue-${i.iid}" class="issue-titulo"><span class="iid">#${i.iid}</span> ${esc(i.titulo)}</label>
          <div class="meta">
            ${i.etiquetas.map(chipEtiqueta).join('')}
            ${i.autorUsuario ? `<button class="enlace autor-filtro" data-accion="filtrar-autor" data-autor="${esc(i.autorUsuario)}" title="Ver solo los issues de ${esc(i.autor)}">${esc(i.autor)}</button>` : esc(i.autor)} · ${E.filtrosIssues.orden.startsWith('created_at') ? `creado ${hace(i.creado)}` : `actualizado ${hace(i.actualizado)}`}${i.asignados.length ? ` · asignado a ${esc(i.asignados.join(', '))}` : ''}
            ${i.tarea ? ` · ${badgeEstado(i.tarea.estado)}${i.tarea.rama ? ` <code>${esc(i.tarea.rama)}</code>` : ''}` : ''}
          </div>
          ${i.descripcion ? `<details><summary>Ver descripción</summary><div class="md">${md(i.descripcion)}</div></details>` : '<div class="nota">Sin descripción: la IA tendrá poco con qué trabajar.</div>'}
          ${activa ? '' : nota}
        </div>
        <a class="enlace-externo" href="${esc(i.url)}" target="_blank" rel="noopener" title="Abrir en ${fuente(d.remoto)}">↗</a>
      </div>`;
    }).join('') + piePaginacion();
  }
  renderPieSeleccion();
}

// "Ocultar los que ya tienen tarea" se aplica aquí: GitLab y GitHub no saben qué issues trabajó el panel.
const issuesVisibles = () => (E.filtrosIssues.sinTarea ? E.issues.filter((i) => !i.tarea) : E.issues);

function piePaginacion() {
  const info = E.issuesInfo;
  if (!info) return '';
  const mas = info.pagina < info.paginas
    ? '<button class="boton secundario chico" data-accion="mas-issues">Cargar 100 más</button>' : '';
  const f = E.filtrosIssues;
  const partes = [];
  if (f.etiqueta) partes.push(f.etiqueta === 'None' ? 'sin etiqueta' : `con la etiqueta "${esc(f.etiqueta)}"`);
  if (f.excluir.length) partes.push(`sin ${f.excluir.map((e) => `"${esc(e)}"`).join(' ni ')}`);
  if (f.autor) partes.push(`creados por ${esc(((E.autores || []).find((a) => a.usuario === f.autor) || { nombre: f.autor }).nombre)}`);
  if (f.asignado === 'yo') partes.push('asignados a ti');
  if (E.buscar) partes.push(`que coinciden con "${esc(E.buscar)}"`);
  const orden = (ORDENES_ISSUES.find(([v]) => v === f.orden) || ORDENES_ISSUES[0])[1].toLowerCase();
  const ocultosPorTarea = E.issues.length - issuesVisibles().length;
  return `<div class="mas-issues">Mostrando ${E.issues.length}${info.total ? ` de ${info.total}` : ''} issues abiertos${partes.length ? ` ${partes.join(', ')}` : ''} · ${orden}${ocultosPorTarea ? ` · ${ocultosPorTarea} oculto(s) por tener tarea` : ''}. ${mas}</div>`;
}

function renderPieSeleccion() {
  const el = $('#pie-seleccion');
  if (!el) return;
  const n = E.seleccion.size;
  el.classList.toggle('visible', n > 0);
  el.innerHTML = n ? `<span>${n} issue(s) seleccionado(s) · se crearán ramas desde <code>${esc(E.ramaBase)}</code>${marcaRama(E.ramaBase)}</span>
    <span><button class="boton secundario" data-accion="limpiar-seleccion">Quitar selección</button>
    <button class="boton" data-accion="ejecutar">Ejecutar con IA</button></span>` : '';
}

// ---------- Pestaña Tareas ----------

function progreso(t) {
  return `<div class="progreso">${ETAPAS.map(([id, nombre]) =>
    `<span class="seg ${t.etapas[id] || 'pendiente'}" title="${esc(nombre)}: ${esc(t.etapas[id] || 'pendiente')}"></span>`).join('')}</div>`;
}

// "#123" o el comienzo del título: para nombrar una tarea en un botón.
function nombreCorto(id) {
  const t = (E.tareas || []).find((x) => x.id === id);
  if (!t) return 'tarea';
  if (t.issue.iid) return `#${t.issue.iid}`;
  return t.issue.titulo.length > 28 ? `${t.issue.titulo.slice(0, 27)}…` : t.issue.titulo;
}

// Con copia de trabajo la IA no usa tu carpeta: se puede probar y fusionar aunque esté trabajando en otra tarea,
// salvo mientras ajusta en tu carpeta la rama que tienes abierta o hay una fusión en curso.
const carpetaEnUso = (d) => Boolean(d && (d.carpetaOcupada || (d.ocupado && !(d.config && d.config.copia))));

// Probar / Pedir ajuste / Fusionar: lo que haces con una rama terminada, a un clic desde la lista.
function botonesRamaLista(t, chico = true) {
  const d = E.detalle;
  const c = chico ? ' chico' : '';
  const ocupado = carpetaEnUso(d) ? 'disabled title="La IA está usando tu carpeta de este proyecto"' : '';
  const b = [];
  if (t.estado === 'completada' && t.ramaCreada) {
    const prep = d && d.preparacion && d.preparacion.rama === t.rama ? d.preparacion : null;
    if (d && d.ramaActual === t.rama && prep && prep.estado === 'listo' && prep.url) {
      b.push(`<a class="boton${c}" href="${esc(prep.url)}" target="_blank" rel="noopener" title="El proyecto ya está en esta rama y listo para probar">Abrir ${esc(prep.url.replace('http://', ''))} ↗</a>`);
    } else if (d && d.ramaActual === t.rama && prep && prep.estado !== 'listo') {
      b.push(`<button class="boton secundario${c}" data-accion="probar-ver">${prep.estado === 'preparando' ? 'Preparando para probar…' : 'No se pudo preparar: ver'}</button>`);
    } else {
      b.push(`<button class="boton${c}" data-accion="probar" data-rama="${esc(t.rama)}" ${ocupado}>Probar en local</button>`);
    }
    b.push(`<button class="boton secundario${c}" data-accion="al-dia" data-id="${t.id}" data-base="${esc(t.ramaBase)}" title="La pone encima de lo nuevo de ${esc(t.ramaBase)} sin fusionarla, para probarla con el código actual">Poner al día</button>`);
    b.push(`<button class="boton secundario${c}" data-accion="ajustar" data-id="${t.id}" title="Dile qué está mal o qué falta; puedes pegar capturas">Pedir ajuste</button>`);
    // También se fusiona si la tarea solo cambió otros repos (el API, la documentación…): cada uno va a su rama.
    const commitsProyecto = Array.isArray(t.commits) ? t.commits.length : t.commits;
    const otros = Object.keys(apiDe(t));
    if (commitsProyecto || otros.length) {
      const destino = commitsProyecto ? `Fusionar en ${t.ramaBase}` : `Fusionar en ${otros.join(', ')}`;
      b.push(`<button class="boton exito${c}" data-accion="fusionar" data-id="${t.id}" data-base="${esc(t.ramaBase)}" data-otros="${esc(otros.join(', '))}" ${ocupado} title="Queda en su rama como un solo commit con tu formato (en los otros repos, sin el número del issue), listo para git push">${esc(destino)}</button>`);
    }
  }
  if (t.estado === 'fusionada' && t.fusion && pendientesDeSubir(t.fusion).length) {
    b.push(`<button class="boton secundario${c}" data-accion="copiar-push" data-comando="${esc(pendientesDeSubir(t.fusion).join('; '))}">Copiar git push</button>`);
    b.push(`<button class="boton fantasma${c}" data-accion="deshacer-fusion" data-id="${t.id}" ${ocupado}>Deshacer fusión</button>`);
  }
  return b;
}

// Repos (además del proyecto) que cambió la tarea: { nombre: cantidad de archivos }. En el detalle llega t.api completo.
function apiDe(t) {
  if (!t.api) return {};
  if (!Array.isArray(t.api.repos)) return t.api;
  return Object.fromEntries(t.api.repos.filter((x) => x.archivos.length).map((x) => [x.nombre, x.archivos.length]));
}

// git push que faltan después de fusionar: el del proyecto y el de cada otro repo que se fusionó.
function pendientesDeSubir(f) {
  return [
    ...(f.corto && !f.subida ? [`git push origin ${f.base}`] : []),
    ...(f.otros || []).filter((x) => !x.subida).map((x) => `git -C "${x.dir}" push origin ${x.base}`),
  ];
}

function accionesTarea(t) {
  const b = [...botonesRamaLista(t), `<button class="boton secundario chico" data-accion="ver-tarea" data-id="${t.id}">Ver detalle</button>`];
  if (t.estado === 'esperando_aprobacion') b.unshift(`<button class="boton chico" data-accion="ver-tarea" data-id="${t.id}">Revisar plan</button>`);
  // Continuar retoma desde donde quedó; Repetir empieza de cero y vuelve a gastar todo.
  if (RETOMABLES.includes(t.estado) && (t.tieneProgreso || t.pausaUsuario)) {
    b.unshift(`<button class="boton chico" data-accion="continuar" data-id="${t.id}" title="Sigue desde donde quedó, sin repetir lo que ya está hecho">${t.estado === 'pausada' && !t.pausaUsuario ? 'Continuar ahora' : 'Continuar'}</button>`);
  }
  if (t.estado === 'en_cola' && E.tareas.filter((x) => x.estado === 'en_cola').length > 1) {
    b.push(`<button class="boton secundario chico" data-accion="priorizar" data-id="${t.id}" title="La pasa al frente de la cola: arranca antes que las demás en espera">Primero</button>`);
  }
  if (['ejecutando', 'en_cola'].includes(t.estado)) {
    b.push(`<button class="boton secundario chico" data-accion="pausar" data-id="${t.id}" title="Guarda lo hecho, deja el proyecto en tu rama y espera a que pulses Continuar">Pausar</button>`);
  }
  if (ACTIVAS.includes(t.estado)) b.push(`<button class="boton peligro chico" data-accion="cancelar" data-id="${t.id}">Cancelar</button>`);
  if (t.estado === 'interrumpida') b.push(`<button class="boton secundario chico" data-accion="restaurar" data-id="${t.id}">Restaurar mi rama</button>`);
  if (['fallida', 'cancelada', 'interrumpida'].includes(t.estado)) {
    b.push(`<button class="boton secundario chico" data-accion="reintentar" data-id="${t.id}" data-commits="${t.commits}" data-costo="${t.costoUsd}" title="Empieza de cero con una tarea nueva">Repetir</button>`);
  }
  if (['completada', 'fallida', 'cancelada'].includes(t.estado) && !t.archivada) {
    b.push(`<button class="boton fantasma chico" data-accion="archivar" data-id="${t.id}" title="Deja de salir en la lista. Si su rama ya está en tu rama base, se borra">Marcar como terminada</button>`);
  }
  if (t.archivada) b.push(`<button class="boton fantasma chico" data-accion="desarchivar" data-id="${t.id}">Volver a la lista</button>`);
  if (['fallida', 'cancelada', 'interrumpida', 'completada', 'fusionada'].includes(t.estado)) {
    b.push(`<button class="boton fantasma chico" data-accion="borrar-tarea" data-id="${t.id}" title="Borra el registro, no la rama">Borrar</button>`);
  }
  return b.join('');
}

function lineaFusion(f) {
  const subida = (x, comando) => (x.subida ? '<span class="texto-verde">subida ✓</span>' : `falta subirla: <code>${esc(comando)}</code>`);
  return [
    ...(f.corto ? [`<strong>Fusionada en <code>${esc(f.base)}</code></strong>: <code>${esc(f.corto)}</code> ${esc(f.asunto)} · ${subida(f, `git push origin ${f.base}`)}`] : []),
    ...(f.otros || []).map((x) => `<strong>${esc(x.nombre)}: fusionada en <code>${esc(x.base)}</code></strong>: <code>${esc(x.corto)}</code> ${esc(x.asunto)} · ${subida(x, `git -C "${x.dir}" push origin ${x.base}`)}`),
  ].join('<br>');
}

// Archivos que la tarea cambió en otros repos. En la lista llegan como { repo: cantidad }.
function lineaApi(a) {
  const partes = Object.entries(a).map(([nombre, n]) => `${esc(nombre)} (${n})`);
  return partes.length ? `También cambió otros repos: ${partes.join(', ')}` : '';
}

const PAPEL_REPO = { api: 'API de los PDF', copia: 'copia del API para probar en local', editable: 'otro repo', modulo: 'módulo que se instala aparte' };

function renderApi(t) {
  const repos = t.api && Array.isArray(t.api.repos) && t.estado !== 'fusionada' ? t.api.repos.filter((x) => x.archivos.length) : [];
  if (!repos.length) return '';
  const papel = (x) => PAPEL_REPO[x.papel] || 'otro repo';
  // Sin rama: cambios sin commit que dejó una versión anterior del panel en la carpeta del repo.
  const donde = (x) => (x.rama ? `rama <code>${esc(x.rama)}</code> desde <code>${esc(x.base)}</code>` : 'sin commit en su carpeta');
  return `<div class="nota-caja api-caja">
    <div><strong>Cambios en otros repos</strong>: "Probar en local" abre su rama y "Fusionar" la lleva a su rama como un solo commit sin el número del issue.</div>
    ${repos.map((x) => `<div class="meta">${esc(x.nombre)} (${papel(x)}; ${donde(x)}): ${x.archivos.map((a) => `<code>${esc(a.ruta)}</code>`).join(' ')}</div>`).join('')}
    <div class="fila-botones"><button class="boton fantasma chico" data-accion="quitar-api" data-id="${t.id}" title="Borra la rama de la tarea en esos repos (tu rama no se tocó)">Quitar estos cambios</button></div>
  </div>`;
}

// Ya fusionada o marcada como terminada: no se muestra con las pendientes.
const tareaTerminada = (t) => t.estado === 'fusionada' || Boolean(t.archivada);

function renderTareas(el) {
  if (!E.tareas.length) {
    el.innerHTML = '<div class="vacio chico"><p>Todavía no hay tareas en este proyecto. Elige issues en la pestaña Issues o crea una tarea manual.</p></div>';
    return;
  }
  const pendientes = E.tareas.filter((t) => !tareaTerminada(t));
  const terminadas = E.tareas.filter(tareaTerminada);
  el.innerHTML = (pendientes.length ? pendientes.map(tarjetaTarea).join('') : '<div class="vacio chico"><p>No hay tareas pendientes.</p></div>')
    + (terminadas.length ? `<details class="terminadas" ${E.verTerminadas ? 'open' : ''}><summary>Terminadas (${terminadas.length}): ya están en tu rama o las marcaste como terminadas</summary>${terminadas.map(tarjetaTarea).join('')}</details>` : '');
}

function tarjetaTarea(t) {
  return `
    <article class="tarjeta tarea">
      <div class="fila">
        <div class="tarea-titulo">
          <strong>${t.issue.iid ? `#${t.issue.iid} ` : ''}${esc(t.issue.titulo)}</strong> ${badgeEstado(t.estado, t.pausaUsuario, t.actualizarContexto)}
          ${t.avisos ? `<span class="badge ambar" title="Hay avisos">${t.avisos} aviso(s)</span>` : ''}
        </div>
        <div class="acciones">${accionesTarea(t)}</div>
      </div>
      ${progreso(t)}
      <div class="meta">
        ${t.estado === 'pausada' && t.reanudarDesde ? `<strong>Se reanuda sola a las ${esc(horaCorta(t.reanudarDesde))}</strong> · ` : ''}
        ${t.etapaActual && ACTIVAS.includes(t.estado) && t.estado !== 'pausada' ? `Etapa: <strong>${esc(nombreEtapa(t.etapaActual))}</strong> · ` : ''}
        Rama <code>${esc(t.rama)}</code> desde <code>${esc(t.ramaBase)}</code>${marcaRama(t.ramaBase)} · ${t.commits} commit(s) · ${t.segundosTrabajo ? `${duracion(t.segundosTrabajo)} de trabajo · ` : ''}costo estimado ${dinero(t.costoUsd)} · creada ${hace(t.creada)}
        ${t.rondasComentarios ? ` · ${t.rondasComentarios} ajuste(s)` : ''}
        ${t.comentariosPendientes ? ` · <strong>${t.comentariosPendientes} comentario(s) sin enviar</strong>` : ''}
      </div>
      ${t.fusion ? `<div class="meta">${lineaFusion(t.fusion)}</div>` : ''}
      ${t.api && t.estado !== 'fusionada' ? `<div class="meta">${lineaApi(t.api)}</div>` : ''}
      ${t.migrada ? `<div class="meta">Viene de ${esc(t.migrada.desde)}${t.migrada.issueAnterior ? ` (issue #${esc(t.migrada.issueAnterior)})` : ''}.</div>`
    : t.antecedentes ? `<div class="meta">Continúa el trabajo de ${t.antecedentes} tarea(s) anterior(es) de este issue.</div>` : ''}
      ${t.error && !['completada', 'fusionada'].includes(t.estado) ? `<div class="${t.estado === 'pausada' ? 'aviso-caja' : 'error-caja'}">${esc(t.error)}</div>` : ''}
    </article>`;
}

// ---------- Pestaña Ramas IA ----------

async function cargarRamasFusionadas() {
  const nombre = E.actual;
  E.ramasFusionadas = [];
  try {
    const lista = await api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/ramas-fusionadas`);
    if (E.actual !== nombre) return;
    E.ramasFusionadas = lista;
  } catch { /* sin datos: no se muestra el botón */ }
  if (E.pestana === 'ramas') renderContenido();
}

function renderRamas(el) {
  const d = E.detalle;
  if (!d.ramasIa.length) {
    el.innerHTML = '<div class="vacio chico"><p>No hay ramas <code>ia/</code> en este proyecto. Aparecerán aquí cuando la IA termine una tarea.</p></div>';
    return;
  }
  if (E.ramasFusionadas == null) cargarRamasFusionadas();
  const fusionadas = E.ramasFusionadas || [];
  el.innerHTML = (fusionadas.length ? `<div class="nota-caja fila-limpiar"><span><strong>${fusionadas.length} rama(s)</strong> ya están enteras en tu rama base: se pueden borrar sin perder nada.</span>
      <button class="boton secundario chico" data-accion="limpiar-ramas" data-n="${fusionadas.length}" ${d.ocupado ? 'disabled title="La IA está trabajando en este proyecto"' : ''}>Borrarlas</button></div>` : '')
    + `<p class="nota">"Probar" cambia la carpeta del proyecto a esa rama y la deja lista sola (dependencias, base de datos y pantallas) para verla en ${esc(d.url)}. Luego usa "Volver" para regresar a tu rama.</p>` +
    d.ramasIa.map((r) => {
      const t = r.tarea;
      const botones = [];
      if (r.actual) {
        if (d.ramaAntesDeProbar) botones.push(`<button class="boton chico" data-accion="volver">Volver a ${esc(d.ramaAntesDeProbar)}</button>`);
        const prep = d.preparacion && d.preparacion.rama === r.rama ? d.preparacion : null;
        if (prep && prep.estado === 'listo' && prep.url) botones.push(`<a class="boton secundario chico" href="${esc(prep.url)}" target="_blank" rel="noopener">Abrir sitio ↗</a>`);
        else if (prep) botones.push(`<button class="boton secundario chico" data-accion="probar-ver">${prep.estado === 'preparando' ? 'Preparando…' : 'No se pudo preparar: ver'}</button>`);
        else botones.push(`<button class="boton secundario chico" data-accion="probar" data-rama="${esc(r.rama)}" ${carpetaEnUso(d) ? 'disabled' : ''}>Preparar y abrir</button>`);
      } else {
        const enUso = carpetaEnUso(d) || Boolean(t && (d.tareasActivas || [d.tareaActiva]).includes(t.id));
        botones.push(`<button class="boton chico" data-accion="probar" data-rama="${esc(r.rama)}" ${enUso ? 'disabled title="La IA está trabajando en este proyecto"' : ''}>Probar en local</button>`);
      }
      botones.push(`<button class="boton secundario chico" data-accion="diff" data-rama="${esc(r.rama)}" data-base="${esc(r.base || '')}">Ver cambios</button>`);
      if (t && t.estado === 'completada') {
        botones.push(`<button class="boton secundario chico" data-accion="ajustar" data-id="${t.id}">Pedir ajuste</button>`);
        botones.push(`<button class="boton exito chico" data-accion="fusionar" data-id="${t.id}" data-base="${esc(r.base || '')}" ${carpetaEnUso(d) ? 'disabled' : ''}>Fusionar en ${esc(r.base || 'tu rama')}</button>`);
      }
      if (t) {
        botones.push(`<button class="boton secundario chico" data-accion="ver-tarea" data-id="${t.id}" title="Guía de prueba, entrega y ajustes">Detalle</button>`);
      }
      if (!r.actual) botones.push(`<button class="boton fantasma chico" data-accion="borrar-rama" data-rama="${esc(r.rama)}">Borrar rama</button>`);
      return `<article class="tarjeta rama ${r.actual ? 'en-uso' : ''}">
        <div class="fila">
          <div><code class="nombre-rama">${esc(r.rama)}</code> ${r.actual ? '<span class="badge verde">En uso</span>' : ''} ${t ? badgeEstado(t.estado) : ''}</div>
          <div class="acciones">${botones.join('')}</div>
        </div>
        ${t ? `<div>${t.issue.iid ? `#${t.issue.iid} ` : ''}${esc(t.issue.titulo)} ${t.issue.url ? `<a href="${esc(t.issue.url)}" target="_blank" rel="noopener">↗</a>` : ''}</div>` : ''}
        ${t && t.fusion ? `<div class="meta">Ya está en <code>${esc(t.fusion.base)}</code> (${esc(t.fusion.corto)})${t.fusion.subida ? ' y subida: esta rama se puede borrar.' : '.'}</div>` : ''}
        <div class="meta">${r.commits != null ? `${r.commits} commit(s) sobre <code>${esc(r.base)}</code> · ` : ''}último commit ${hace(r.fecha)}: ${esc(r.asunto)}</div>
        ${t && t.avisos.length ? `<div class="aviso-caja">${t.avisos.map((a) => `<div>${esc(a)}</div>`).join('')}</div>` : ''}
        ${r.actual && t && pasosManuales(t).length ? `<div class="nota-caja"><strong>Antes de probar:</strong><ul>${pasosManuales(t).map((a) => `<li>${md(a).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul></div>` : ''}
      </article>`;
    }).join('');
}

// ---------- Pestaña Conocimiento (guías del negocio y de diseño, y lecciones) ----------

async function cargarLecciones() {
  const nombre = E.actual;
  try {
    const [lista, guia, manual] = await Promise.all([
      api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/lecciones`),
      api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/diseno`).catch(() => null),
      api('GET', `/api/proyectos/${encodeURIComponent(nombre)}/documentacion`).catch(() => null),
    ]);
    if (nombre !== E.actual) return;
    E.lecciones = lista;
    E.diseno = guia;
    E.documentacion = manual;
  } catch (e) {
    aviso(e.message, 'error');
    E.lecciones = [];
  }
  if (E.pestana === 'lecciones') renderContenido();
}

// Manual del sistema que usan los agentes: no hay nada que generar, sale del repo de documentación que pusiste
// en las Opciones del proyecto (y se actualiza solo cuando cambias el manual).
function tarjetaDocumentacion() {
  const d = E.documentacion;
  if (d === undefined) return '';
  if (!d) {
    return `<div class="tarjeta guia-diseno"><strong>Documentación del sistema</strong>
      <p class="nota">No encontré el manual de ${esc(E.actual)}. Si tienes uno (por ejemplo, un repo <code>docu-…</code> con una carpeta por módulo), agrégalo en <strong>Opciones</strong> como repo que la IA puede leer o editar: los agentes leerán las páginas del módulo que toca cada issue para entender cómo funciona y no romperlo.</p></div>`;
  }
  return `<details class="tarjeta guia-diseno">
    <summary><strong>Documentación del sistema</strong> <span class="meta">· <code>${esc(d.nombre)}</code> · ${d.modulos.length} módulos, ${d.total} páginas · la usan los agentes en cada tarea</span></summary>
    <p class="nota">El agente que analiza recibe el índice de este manual y lee las páginas del módulo que toca el issue; esas páginas pasan a todos los agentes de la tarea (implementar, revisar, ajustes). Si actualizas el manual, la próxima tarea ya lo usa.</p>
    <div class="meta">${d.modulos.map((m) => `${esc(m.etiqueta)} (${m.paginas})`).join(' · ')}</div>
  </details>`;
}

// Guía de diseño del proyecto: la escribe un agente con rol de diseñador y la reciben los agentes que
// analizan, implementan, ajustan y revisan.
function tarjetaDiseno() {
  const g = E.diseno;
  if (!g) return '';
  if (g.generando) {
    return `<div class="tarjeta guia-diseno"><strong>Guía de diseño</strong>
      <p class="nota pensando">Un agente con rol de diseñador está estudiando las pantallas de ${esc(E.actual)}… (2 a 5 minutos). Puedes seguir usando el panel.</p></div>`;
  }
  const error = g.error ? `<div class="error-caja">${esc(g.error)}</div>` : '';
  if (!g.texto) {
    return `<div class="tarjeta guia-diseno"><strong>Guía de diseño</strong>
      <p class="nota">Un agente con rol de <strong>diseñador con experiencia</strong> estudia las pantallas que ya tiene ${esc(E.actual)} (filtros, tablas, botones, diálogos, PDF y Excel, textos) y escribe cómo se hacen aquí. La reciben los agentes que implementan y ajustan, y el revisor la usa para revisar el diseño. Se hace una vez (2 a 5 minutos) y puedes editarla.</p>
      ${error}<div class="derecha"><button class="boton" data-accion="generar-diseno">Generar guía de diseño</button></div></div>`;
  }
  return `<details class="tarjeta guia-diseno" ${error ? 'open' : ''}>
    <summary><strong>Guía de diseño</strong> <span class="meta">· ${g.origen === 'ia' ? 'generada por IA' : 'editada por ti'} ${hace(g.actualizada)} · la usan los agentes en cada tarea</span></summary>
    ${error}
    <p class="nota">Corrígela o complétala como quieras: lo que digas aquí manda sobre lo que los agentes deduzcan del código.</p>
    <textarea id="texto-diseno" rows="18">${esc(g.texto)}</textarea>
    ${g.referencias && g.referencias.length ? `<p class="meta">Pantallas de referencia: ${g.referencias.map((r) => `<code>${esc(r)}</code>`).join(' ')}</p>` : ''}
    <div class="fila-botones derecha">
      <button class="boton secundario chico" data-accion="generar-diseno" title="Vuelve a estudiar las pantallas y reemplaza la guía">Regenerar con IA</button>
      <button class="boton chico" data-accion="guardar-diseno">Guardar cambios</button>
    </div>
  </details>`;
}

async function refrescarLecciones() {
  E.lecciones = null;
  if (E.pestana === 'lecciones') renderContenido();
  if (E.modal && E.modal.tipo === 'tarea') refrescarTareaAbierta();
  refrescarProyecto();
}

function renderLecciones(el) {
  if (E.lecciones === null) {
    el.innerHTML = '<p class="nota">Cargando lecciones…</p>';
    cargarLecciones();
    return;
  }
  const por = (estado) => E.lecciones.filter((l) => l.estado === estado);
  // Por revisar: las que esperan tu aprobación y las que la IA aprendió y ya usa.
  const propuestas = E.lecciones.filter((l) => l.estado === 'propuesta' || (l.estado === 'activa' && l.revisar));
  const activas = E.lecciones.filter((l) => l.estado === 'activa' && !l.revisar);
  const descartadas = por('descartada');
  el.innerHTML = `
    ${tarjetaDocumentacion()}
    ${tarjetaDiseno()}
    <h3 class="subtitulo">Lecciones</h3>
    <p class="nota">Reglas de ${esc(E.actual)}: las <strong>generales</strong> las reciben todos los agentes en cada tarea; las de un tema, solo las tareas cuyo análisis toca ese tema. Salen de los errores de tareas anteriores (revisiones, pruebas que fallaron, criterios mal planteados, cambios que pediste al probar) y tú decides cuáles se quedan. Se guardan en el panel, no en tu repositorio.</p>
    ${E.estado && E.estado.lecciones === false ? '<div class="aviso-caja">"Aprender de los errores" está apagado: las tareas no proponen lecciones nuevas (las activas se siguen usando). Actívalo en <button class="enlace" data-accion="configuracion">Configuración</button>.</div>' : ''}
    ${propuestas.length ? `<h3 class="subtitulo">Por revisar (${propuestas.length})</h3>${propuestas.map((l) => tarjetaLeccion(l)).join('')}` : ''}
    <h3 class="subtitulo">Activas (${activas.length})</h3>
    ${activas.length ? activas.map((l) => tarjetaLeccion(l)).join('') : '<p class="nota">Todavía no hay lecciones activas. Aparecerán propuestas cuando una tarea tenga errores que valga la pena no repetir.</p>'}
    <form id="form-leccion" class="tarjeta form-leccion">
      <strong>Agregar una regla a mano</strong>
      <textarea name="regla" rows="2" required placeholder="Ejemplo: Las consultas de documentos siempre filtran por la empresa del usuario autenticado."></textarea>
      <div class="derecha"><button class="boton">Agregar</button></div>
    </form>
    <div class="fila-botones derecha">
      <button class="boton secundario chico" data-accion="ver-mapa" title="Pantallas del menú, rutas y controladores que la IA consulta antes de decidir si crear algo nuevo">Ver el mapa de pantallas que usa la IA</button>
      ${activas.length ? '<button class="boton secundario chico" data-accion="lecciones-copiar">Copiar activas como Markdown (para CLAUDE.md)</button>' : ''}
    </div>
    ${descartadas.length ? `<details class="descartadas"><summary>Descartadas (${descartadas.length})</summary>${descartadas.map((l) => tarjetaLeccion(l)).join('')}</details>` : ''}`;
}

async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    const area = document.createElement('textarea');
    area.value = texto;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
}

// ---------- Modal: detalle de tarea ----------

function seccion(titulo, contenido, abierta = false) {
  return `<details class="seccion" ${abierta ? 'open' : ''}><summary>${titulo}</summary><div class="seccion-cuerpo">${contenido}</div></details>`;
}

function renderPlan(t) {
  const p = t.plan;
  if (!p) return '<p class="nota">Todavía no hay plan.</p>';
  const iconoPaso = (i) => ({ ok: '✔', en_curso: '…', pendiente: '○' }[(t.pasos[i] || {}).estado] || '○');
  return `<p>${esc(p.resumen)}</p>
    <ol class="pasos">${p.pasos.map((paso, i) => `<li><span class="icono-paso">${iconoPaso(i)}</span><div><strong>${esc(paso.titulo)}</strong>
      <div class="md">${md(paso.descripcion)}</div>
      ${paso.archivos.length ? `<div class="meta">Archivos: ${paso.archivos.map((a) => `<code>${esc(a)}</code>`).join(' ')}</div>` : ''}
      ${t.pasos[i] && t.pasos[i].resumen ? `<div class="meta">Hecho: ${esc(t.pasos[i].resumen)}${t.pasos[i].sha ? ` · <code>${esc(t.pasos[i].sha)}</code>` : ''}</div>` : ''}
      </div></li>`).join('')}</ol>
    <h4>Criterios de aceptación</h4>
    <ul class="lista-criterios">${p.criterios.map((c) => `<li>${esc(c.descripcion)}
      <div class="meta">${describirVerificacion(c)}</div>
      ${c.degradado ? `<div class="meta texto-ambar">Pasó a revisión manual: ${esc(c.degradado)}</div>` : ''}</li>`).join('')}</ul>
    ${p.riesgos.length ? `<h4>Riesgos</h4><ul>${p.riesgos.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}`;
}

const ENFOQUES = {
  modificar_existente: ['Modificar lo que ya existe', 'verde'],
  extender_existente: ['Extender lo que ya existe', 'verde'],
  crear_nuevo: ['Crear algo nuevo', 'ambar'],
  mixto: ['Extender y crear algo nuevo', 'ambar'],
};
const RELACIONES = {
  es_lo_que_se_pide: ['Es lo que se pide', 'acento'],
  se_puede_extender: ['Se puede extender', 'acento'],
  relacionado: ['Relacionado', 'gris'],
  no_sirve: ['No sirve para esto', 'gris'],
};

// Lo primero que hay que revisar al aprobar: si la IA entendió bien y si va a reutilizar o crear.
function renderInterpretacion(t) {
  const inv = t.investigacion || {};
  const p = t.plan;
  if (!p) return '';
  const partes = [];
  if (inv.interpretacion) {
    partes.push(`<div class="interp-bloque"><h4>Cómo entendió el pedido</h4><p>${esc(inv.interpretacion)}</p></div>`);
  }
  if ((inv.existente || []).length) {
    partes.push(`<div class="interp-bloque"><h4>Lo que ya existe en el sistema</h4><ul class="existente">${inv.existente.map((e) => {
      const [texto, color] = RELACIONES[e.relacion] || [e.relacion, 'gris'];
      return `<li><span class="badge ${color}">${esc(texto)}</span> <strong>${esc(e.que)}</strong><div class="meta">${esc(e.donde)}${e.nota ? ` · ${esc(e.nota)}` : ''}</div></li>`;
    }).join('')}</ul></div>`);
  }
  if (p.enfoque) {
    const [texto, color] = ENFOQUES[p.enfoque.tipo] || [p.enfoque.tipo, 'gris'];
    partes.push(`<div class="interp-bloque"><h4>Qué va a hacer</h4><p><span class="badge ${color}">${esc(texto)}</span> ${esc(p.enfoque.explicacion)}</p>
      ${p.enfoque.reutiliza.length ? `<div class="meta">Reutiliza o modifica: ${p.enfoque.reutiliza.map(esc).join(' · ')}</div>` : ''}
      ${p.enfoque.nuevos.length ? `<ul class="nuevos">${p.enfoque.nuevos.map((n) => `<li><strong>Nuevo:</strong> ${esc(n.que)} <span class="meta">— porque ${esc(n.por_que)}</span></li>`).join('')}</ul>` : ''}</div>`);
  }
  if (p.negocio) {
    const n = p.negocio;
    partes.push(`<div class="interp-bloque"><h4>Para el negocio</h4><p>${esc(n.objetivo)}</p>
      <div class="meta">Afecta a: ${esc(n.afecta)}</div>
      ${(n.reglas || []).length ? `<div class="meta">Reglas que respeta:</div><ul>${n.reglas.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
      ${String(n.recomendacion || '').trim() ? `<div class="aviso-caja">💡 ${esc(n.recomendacion)}</div>` : ''}</div>`);
  }
  if ((t.documentacion || []).length) {
    partes.push(`<div class="interp-bloque"><h4>Lo que leyó del manual</h4><ul>${t.documentacion.map((d) => `<li><code>${esc(d.ruta)}</code> <span class="meta">— ${esc(d.por_que)}</span></li>`).join('')}</ul></div>`);
  }
  if ((p.archivosNuevos || []).length) {
    partes.push(`<div class="interp-bloque"><h4>Archivos nuevos que se crearán (${p.archivosNuevos.length})</h4>
      <div class="archivos-nuevos">${p.archivosNuevos.map((a) => `<code class="${esc(a.tipo)}" title="${esc(a.tipo)}">${esc(a.ruta)}</code>`).join(' ')}</div></div>`);
  }
  if ((p.alertas || []).length) {
    partes.push(`<div class="aviso-caja">${p.alertas.map((a) => `<div>⚠ ${esc(a)}</div>`).join('')}</div>`);
  }
  return partes.length ? `<div class="interpretacion">${partes.join('')}</div>` : '';
}

function describirVerificacion(c) {
  if (c.tipo !== 'automatica') return `<span class="badge gris">Manual</span> ${esc(c.como_verificar || '')}`;
  const que = {
    existe: () => `existe <code>${esc(c.archivo)}</code>`,
    contiene: () => `<code>${esc(c.archivo)}</code> contiene <code>${esc(c.texto)}</code>`,
    no_contiene: () => `<code>${esc(c.archivo)}</code> no contiene <code>${esc(c.texto)}</code>`,
    comando: () => `<code>${esc(c.comando)}</code>${c.esperado ? ` debe mostrar <code>${esc(c.esperado)}</code>` : ' debe terminar sin error'}`,
  }[c.accion];
  return `<span class="badge acento">Automático</span> ${que ? que() : esc(c.accion)}`;
}

const urlAdjunto = (t, archivo) => `/api/tareas/${encodeURIComponent(t.id)}/adjuntos/${encodeURIComponent(archivo)}`;

const miniaturas = (t, archivos) => (archivos || []).map((archivo) =>
  `<a href="${urlAdjunto(t, archivo)}" target="_blank" rel="noopener"><img class="miniatura" src="${urlAdjunto(t, archivo)}" alt="Captura adjunta"></a>`).join('');

function itemAjuste(t, c) {
  const [texto, color] = RESPUESTAS[c.estado] || [c.estado, 'gris'];
  const capturas = miniaturas(t, c.imagenes);
  return `<li class="comentario-rev">
    <div class="fila"><div><span class="badge gris">Ajuste</span> <span class="badge ${color}">${esc(texto)}</span> ${esc(c.texto)}</div>
      ${c.estado === 'pendiente' && !ACTIVAS.includes(t.estado) ? `<button class="boton fantasma chico" data-accion="quitar-comentario" data-id="${t.id}" data-cid="${esc(c.id)}">Quitar</button>` : ''}</div>
    ${capturas ? `<div class="miniaturas">${capturas}</div>` : ''}
    ${c.respuesta ? `<div class="respuesta md"><div class="quien">IA${c.ronda ? ` · ajuste ${c.ronda}` : ''}</div>${md(c.respuesta)}</div>` : ''}
    ${(c.cambios || []).length ? `<details class="detalle-tecnico"><summary>Qué cambió en el código (${c.cambios.length})</summary>
      <div class="md">${md(c.cambios.map((x) => `- ${String(x).replace(/\s*\n\s*/g, ' ')}`).join('\n'))}</div></details>` : ''}
  </li>`;
}

// Lo que el usuario va a ver distinto después de un ajuste, en palabras sencillas.
function itemResumenAjuste(ronda, r) {
  return `<li class="resumen-ajuste"><div class="quien">Resumen del ajuste ${esc(ronda)}</div><div class="md">${md(r.texto)}</div></li>`;
}

function itemPregunta(t, p) {
  const capturas = miniaturas(t, p.imagenes);
  let respuesta = `<div class="respuesta md">${md(p.respuesta || '')}</div>`;
  if (p.estado === 'pensando') respuesta = '<div class="respuesta pensando">Leyendo el código de la rama para responder…</div>';
  else if (p.estado === 'error') respuesta = `<div class="respuesta texto-rojo">${esc(p.respuesta)}</div>`;
  return `<li class="comentario-rev pregunta">
    <div><span class="badge azul">Pregunta</span> ${esc(p.texto)}</div>
    ${capturas ? `<div class="miniaturas">${capturas}</div>` : ''}
    ${respuesta}
  </li>`;
}

// Preguntas y ajustes en el orden en que los hiciste.
function hiloComentarios(t) {
  const items = [
    ...(t.preguntas || []).map((p) => ({ fecha: p.fecha, html: itemPregunta(t, p) })),
    ...t.comentarios.map((c) => ({ fecha: c.fecha, html: itemAjuste(t, c) })),
    // El resumen tiene la hora en que terminó el ajuste: queda debajo de sus pedidos.
    ...Object.entries(t.resumenesAjuste || {}).map(([ronda, r]) => ({ fecha: r.fecha, html: itemResumenAjuste(ronda, r) })),
  ].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  return items.length ? `<ul class="hilo">${items.map((i) => i.html).join('')}</ul>` : '';
}

// Capturas pendientes de enviar, por zona: "ajuste" (detalle de una tarea) y "peticion" (petición propia).
function previaAdjuntos(zona) {
  return E.capturas[zona].map((a, i) => `<figure class="adjunto">
    <img src="${a.datos}" alt="${esc(a.nombre)}">
    <button type="button" class="quitar-adjunto" data-accion="quitar-adjunto" data-zona="${zona}" data-indice="${i}" title="Quitar" aria-label="Quitar ${esc(a.nombre)}">✕</button>
  </figure>`).join('');
}

// Conversación sobre la rama: preguntas (la IA lee el código y responde, sin tocar nada) y ajustes (la IA
// cambia el código en la misma rama). Texto libre y capturas.
function renderAjuste(t, puedeAjustar = true) {
  if (E.adjuntosDe !== t.id) {
    E.capturas.ajuste = [];
    E.adjuntosDe = t.id;
  }
  const pensando = (t.preguntas || []).some((p) => p.estado === 'pensando');
  return `<div class="ajuste-caja" id="ajuste-caja" data-zona="ajuste">
    <h3>Conversación sobre esta rama</h3>
    <p class="nota"><strong>Preguntar</strong>: la IA lee el código de <code>${esc(t.rama)}</code> y te responde (cómo funciona, qué pasa si…), sin cambiar nada; recuerda lo que ya le preguntaste.
      ${puedeAjustar ? '<strong>Pedir ajuste</strong>: corrige el código en la misma rama y deja un solo commit.' : ''}
      Puedes pegar capturas con <kbd>Ctrl</kbd>+<kbd>V</kbd> o arrastrarlas aquí. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> pregunta.</p>
    ${hiloComentarios(t)}
    <textarea id="nuevo-comentario" rows="4" placeholder="Ejemplo: ¿qué pasa si el cliente no tiene correo registrado? / Faltan las columnas Identificación y Saldo a favor como en la captura."></textarea>
    <div id="adjuntos-ajuste" class="adjuntos">${previaAdjuntos('ajuste')}</div>
    <div class="fila-botones derecha">
      <label class="boton secundario">Adjuntar imágenes<input type="file" accept="image/*" multiple hidden data-zona="ajuste"></label>
      <button class="boton secundario" id="boton-preguntar" data-accion="preguntar" data-id="${t.id}" ${pensando ? 'disabled title="Esperando la respuesta anterior"' : ''}>${pensando ? 'Respondiendo…' : 'Preguntar'}</button>
      ${puedeAjustar ? `<button class="boton" data-accion="pedir-ajuste" data-id="${t.id}">Pedir ajuste</button>` : ''}
    </div>
  </div>`;
}

// Resumen del ajuste más reciente, si lo hay (para verlo apenas abres la tarea).
function ultimoResumen(t) {
  const r = (t.resumenesAjuste || {})[t.rondasComentarios];
  return r ? r.texto : '';
}

function renderListaParaProbar(t) {
  const d = E.detalle;
  const probando = d && d.ramaActual === t.rama;
  return `<div class="lista-caja">
    <div><strong>Lista para probar</strong> en la rama <code>${esc(t.rama)}</code>${probando ? ` · el proyecto ya está en esta rama: ábrelo en <a href="${esc(d.url)}" target="_blank" rel="noopener">${esc(d.url.replace('http://', ''))}</a>` : ''}.</div>
    ${ultimoResumen(t) ? `<div class="resumen-ultimo"><div class="quien">Qué hizo en el último ajuste</div><div class="md">${md(ultimoResumen(t))}</div></div>` : ''}
    <div class="meta">Si está bien, <strong>Fusionar</strong> la deja en <code>${esc(t.ramaBase)}</code> como un solo commit «${esc(t.asuntoCommit || '')}», lista para <code>git push</code>. Si algo falla, pide un ajuste abajo.</div>
    <div class="fila-botones">${botonesRamaLista(t, false).filter((b) => !b.includes('data-accion="ajustar"')).join('')}</div>
  </div>`;
}

function renderFusion(t) {
  const f = t.fusion;
  const union = f.union ? `<div class="aviso-caja"><strong>La IA unió cambios al fusionar:</strong> ${esc(f.union.resumen || '')}
      <ul>${f.union.archivos.map((a) => `<li><code>${esc(a.ruta)}</code> — ${esc(a.como)}</li>`).join('')}</ul>
      ${(f.union.dudas || []).length ? `<div>Revisa al probar:</div><ul>${f.union.dudas.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}</div>` : '';
  return `<div class="fusion-caja">
    <div>${lineaFusion(f)}</div>
    ${union}
    ${pendientesDeSubir(f).length ? `<p class="meta">Súbela cuando quieras desde VS Code o con <code>${esc(pendientesDeSubir(f).join('; '))}</code>. Mientras no la subas, puedes deshacer la fusión y seguir ajustándola.</p>` : ''}
    <div class="fila-botones">${botonesRamaLista(t, false).join('')}</div>
  </div>`;
}

function tarjetaLeccion(l, conOrigen = true) {
  const origen = conOrigen && l.origen
    ? ` · de <button class="enlace" data-accion="ver-tarea" data-id="${esc(l.origen.tareaId)}">${esc(l.origen.issue)}</button>` : '';
  if (l.estado === 'propuesta') {
    return `<article class="tarjeta leccion propuesta">
      <textarea class="regla" data-id="${esc(l.id)}" rows="2" aria-label="Regla propuesta">${esc(l.regla)}</textarea>
      <div class="meta">${esc(l.motivo)}${origen}</div>
      <div class="acciones">
        <button class="boton chico" data-accion="leccion-aceptar" data-id="${esc(l.id)}">Aceptar</button>
        <button class="boton fantasma chico" data-accion="leccion-estado" data-estado="descartada" data-id="${esc(l.id)}">Descartar</button>
      </div>
    </article>`;
  }
  const etiqueta = l.estado !== 'activa' ? '<span class="badge gris">Descartada</span>'
    : l.revisar ? '<span class="badge ambar" title="La IA la aprendió y ya la usa; revísala cuando quieras">Aprendida sola</span>'
      : '<span class="badge verde">Activa</span>';
  const refuerzos = l.refuerzos ? ` · <span title="El mismo error volvió a pasar y la regla se reforzó">reforzada ${l.refuerzos} ${l.refuerzos === 1 ? 'vez' : 'veces'}</span>` : '';
  const tema = `<span class="badge gris" title="${l.tema && l.tema !== 'General' ? 'La reciben solo las tareas que tocan este tema' : 'La reciben todas las tareas'}">${esc(l.tema || 'General')}</span>`;
  return `<article class="tarjeta leccion ${l.estado}">
    <div class="fila"><div>${etiqueta} ${tema} ${esc(l.regla)}
      <div class="meta">${esc(l.motivo)}${origen}${refuerzos}</div></div>
      <div class="acciones">${l.estado === 'activa'
    ? `${l.revisar ? `<button class="boton secundario chico" data-accion="leccion-estado" data-estado="activa" data-id="${esc(l.id)}" title="Queda activa y deja de salir como por revisar">Está bien</button>` : ''}
       <button class="boton fantasma chico" data-accion="leccion-estado" data-estado="descartada" data-id="${esc(l.id)}">Desactivar</button>`
    : `<button class="boton secundario chico" data-accion="leccion-estado" data-estado="activa" data-id="${esc(l.id)}">Activar</button>
       <button class="boton fantasma chico" data-accion="leccion-eliminar" data-id="${esc(l.id)}">Eliminar</button>`}</div>
    </div>
  </article>`;
}

function renderCuerpoTarea(t) {
  const partes = [];
  const usoComentarios = t.etapas.comentarios && t.etapas.comentarios.estado !== 'pendiente';
  const visibles = usoComentarios ? [...ETAPAS, ['comentarios', 'Ajuste']] : ETAPAS;
  partes.push(`<div class="etapas">${visibles.map(([id, nombre]) =>
    `<span class="etapa ${(t.etapas[id] || {}).estado || 'pendiente'}">${esc(nombre)}</span>`).join('')}</div>`);
  if (t.error && !['completada', 'fusionada'].includes(t.estado)) partes.push(`<div class="error-caja">${esc(t.error)}</div>`);
  if ((t.antecedentes || []).length) {
    const donde = (a) => (a.repo ? `en ${esc(a.repo)}${a.rama ? `, rama <code>${esc(a.rama)}</code>` : ''}${a.commit ? ` (<code>${esc(a.commit)}</code>)` : ''}`
      : a.commit ? `en <code>${esc(a.base)}</code> (<code>${esc(a.commit)}</code>)` : esc(a.estado));
    partes.push(`<div class="nota-caja"><strong>${t.migrada ? `Se trabajó antes en ${esc(t.migrada.desde)}.` : 'Este issue ya se trabajó antes.'}</strong> La IA parte de eso:
      <ul>${t.antecedentes.map((a) => `<li>Tarea del ${esc(String(a.fecha).slice(0, 10))}: ${donde(a)}${a.resumen ? ` · ${esc(a.resumen)}` : ''}</li>`).join('')}</ul></div>`);
  }
  // Antes de que exista la rama de la IA se puede elegir otra rama de partida (por ejemplo, una rama tuya
  // donde está el código que hay que ajustar).
  const ramasLocales = (E.detalle && E.detalle.ramas) || [];
  if (!t.ramaCreada && (!ACTIVAS.includes(t.estado) || t.estado === 'en_cola') && ramasLocales.length > 1) {
    partes.push(`<div class="${esPrincipal(t.ramaBase) ? 'nota-caja' : 'aviso-caja'} rama-base-caja">
      <span>Esta tarea parte de <code>${esc(t.ramaBase)}</code>${marcaRama(t.ramaBase)}. Si debe partir de otra rama, elígela y se vuelve a analizar desde ahí:</span>
      <select id="nueva-rama-base">${ramasLocales.map((r) => `<option ${r === t.ramaBase ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select>
      <button class="boton chico" data-accion="cambiar-rama-base" data-id="${t.id}">Cambiar y analizar de nuevo</button>
    </div>`);
  }
  if (t.estado === 'completada' && t.ramaCreada) partes.push(renderListaParaProbar(t));
  if (t.estado === 'fusionada' && t.fusion) partes.push(renderFusion(t));
  const cajaApi = renderApi(t);
  if (cajaApi) partes.push(cajaApi);
  if (t.avisos.length) partes.push(`<div class="aviso-caja">${t.avisos.map((a) => `<div>${esc(a)}</div>`).join('')}</div>`);

  if (t.estado === 'esperando_aprobacion') {
    partes.push(`<div class="aprobacion">
      <h3>Revisa el plan antes de que la IA toque el código</h3>
      <p class="nota">Confirma sobre todo que entendió bien y que no crea algo que ya existe. Al aprobar se crea la rama <code>${esc(t.rama)}</code> desde <code>${esc(t.ramaBase)}</code> y empieza la implementación. Tu proyecto debe estar sin cambios pendientes.</p>
      ${renderInterpretacion(t)}
      <div class="fila-botones">
        <button class="boton" data-accion="aprobar" data-id="${t.id}">Aprobar y ejecutar</button>
        <button class="boton peligro" data-accion="cancelar" data-id="${t.id}">Cancelar tarea</button>
      </div>
      <textarea id="comentario-plan" rows="3" placeholder="¿Algo que cambiar? Escríbelo aquí y pulsa Pedir cambios. Se volverá a planificar."></textarea>
      <div class="derecha"><button class="boton secundario" data-accion="replanificar" data-id="${t.id}">Pedir cambios al plan</button></div>
    </div>`);
  }

  const tieneProgreso = Boolean(t.investigacion || t.plan || t.commits.length);
  if (RETOMABLES.includes(t.estado) && (tieneProgreso || t.pausaUsuario)) {
    const hechos = t.pasos.filter((p) => p && p.estado === 'ok').length;
    partes.push(`<div class="continuar-caja">
      ${t.actualizarContexto ? `<div><strong>En pausa para actualizar el contexto.</strong>
        Viene de ${esc(t.migrada ? t.migrada.desde : 'otro proyecto')}${t.migrada && t.migrada.issueAnterior ? ` (issue #${esc(t.migrada.issueAnterior)})` : ''}. Al continuar, la IA vuelve a analizar el pedido en ${esc(t.proyecto)}, toma lo que se hizo allá (con tus ajustes) como referencia y lo implementa aquí en la rama <code>${esc(t.rama)}</code>.</div>`
    : `<div><strong>${t.pausaUsuario ? 'La pausaste.' : t.estado === 'pausada' ? 'La tarea está en pausa.' : 'Esta tarea se puede continuar.'}</strong>
        ${t.pausaUsuario ? (t.pausaEnCola ? 'La pausaste antes de que empezara: las demás tareas de la cola siguen sin esperarla.' : 'Mientras tanto puedes probar otra rama de este proyecto: ninguna otra tarea arranca aquí hasta que la continúes o la canceles.') : ''}
        Sigue desde donde quedó y no repite lo hecho${t.plan ? ` (${hechos} de ${t.plan.pasos.length} paso(s) del plan ya implementados${t.commits.length ? `, ${t.commits.length} commit(s)` : ''})` : ''}.
        "Repetir" en cambio empieza de cero y vuelve a gastar todo.</div>`}
      <button class="boton" data-accion="continuar" data-id="${t.id}">${t.estado === 'pausada' && !t.pausaUsuario ? 'Continuar ahora' : 'Continuar'}</button>
    </div>`);
  }

  // Ajustes: el equivalente local de comentar el Merge Request, en un solo paso.
  // Preguntar se puede siempre que haya rama (también fusionada o mientras trabaja); ajustar, solo si terminó.
  const puedeAjustar = t.ramaCreada && t.plan && !ACTIVAS.includes(t.estado) && t.estado !== 'fusionada';
  if (t.ramaCreada || t.fusion) partes.push(renderAjuste(t, puedeAjustar));
  else if (t.comentarios.length || (t.preguntas || []).length) partes.push(seccion('Conversación sobre la rama', hiloComentarios(t), true));

  if (t.lecciones && t.lecciones.length) {
    const hayPropuestas = t.lecciones.some((l) => l.estado === 'propuesta' || l.revisar);
    partes.push(seccion(`Lecciones de esta tarea (${t.lecciones.length})`,
      `<p class="nota">Reglas que salen de los errores de esta tarea. Las que aceptes las recibirán todos los agentes de ${esc(t.proyecto)}.</p>
      ${t.lecciones.map((l) => tarjetaLeccion(l, false)).join('')}`, hayPropuestas));
  }

  if (t.estado === 'completada' || t.guia || t.antesDeProbar.length) {
    const manuales = pasosManuales(t);
    const antes = manuales.length
      ? `<div class="nota-caja"><strong>Antes de probar:</strong><ul>${manuales.map((a) => `<li>${md(a).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ul></div>`
      : (t.antesDeProbar.length ? '<div class="nota-caja">No tienes que instalar ni migrar nada: <strong>Probar en local</strong> lo hace solo (dependencias, .env, base de datos y pantallas).</div>' : '');
    const copiar = t.guia ? '<div class="derecha"><button class="boton secundario chico" data-accion="copiar" data-copia="guia" title="Para pegarla en el issue">Copiar guía</button></div>' : '';
    partes.push(seccion('Guía de prueba', `${antes}${t.guia ? `<div class="md">${md(t.guia)}</div>` : '<p class="nota">Sin guía.</p>'}${copiar}`, false));
  }

  if (t.entrega) {
    partes.push(seccion('Texto para un Merge Request o Pull Request (opcional)', `
      <p class="nota">Si en vez de fusionar aquí prefieres un Merge Request (GitLab) o un Pull Request (GitHub), sube la rama con
        <code>git push -u origin ${esc(t.rama)}</code> y créalo con este texto.</p>
      <div class="fila titulo-copia"><strong>Título</strong><button class="boton secundario chico" data-accion="copiar" data-copia="titulo">Copiar</button></div>
      <pre class="salida">${esc(t.entrega.titulo)}</pre>
      <div class="fila titulo-copia"><strong>Descripción</strong><button class="boton secundario chico" data-accion="copiar" data-copia="descripcion">Copiar</button></div>
      <pre class="salida">${esc(t.entrega.descripcion)}</pre>`));
  }

  // Mientras espera aprobación, la interpretación ya se ve arriba; después queda dentro del plan.
  const interpretacion = t.estado === 'esperando_aprobacion' ? '' : renderInterpretacion(t);
  partes.push(seccion('Plan', `${interpretacion}${renderPlan(t)}`, t.estado === 'esperando_aprobacion'));

  if (t.verificaciones.length) {
    const u = t.verificaciones[t.verificaciones.length - 1];
    const automaticos = (u.automaticos || []).map((a) => `<li class="${a.ok ? 'cumple' : 'no-cumple'}"><span>${a.ok ? '✔' : '✘'}</span>
      <div>${esc(a.descripcion)} <span class="badge acento">Automático</span>
      <details class="salida-det"><summary>ver resultado</summary><pre class="salida">${esc(a.salida)}</pre></details></div></li>`);
    const manuales = (u.criterios || []).map((c) => `<li class="${c.cumple ? 'cumple' : 'no-cumple'}"><span>${c.cumple ? '✔' : '✘'}</span>
      <div>${esc(c.descripcion)} <span class="badge gris">Revisado por IA</span><div class="meta">${esc(c.evidencia)}</div></div></li>`);
    partes.push(seccion(`QA de criterios (${esc(u.etiqueta || `ronda ${u.ronda || 1}`)})`,
      `<p>${esc(u.resumen)}</p><ul class="criterios">${[...automaticos, ...manuales].join('')}</ul>`));
  }

  const issue = t.issue;
  // Las imágenes del issue se ven desde la copia que descargó el panel (GitLab y GitHub piden sesión para verlas
  // en los repositorios privados). En GitLab el texto puede traerlas con la dirección completa: se compara la ruta.
  const imagenIssue = (url) => {
    const limpia = String(url).replace(/&amp;/g, '&');
    const m = limpia.match(/\/uploads\/([0-9a-f]{32})\/([^\s)]+)/);
    const clave = m ? `/uploads/${m[1]}/${m[2]}` : limpia;
    const img = (t.imagenesIssue || []).find((x) => x.url === clave);
    return img ? urlAdjunto(t, img.archivo) : null;
  };
  const nImagenes = (t.imagenesIssue || []).length;
  partes.push(seccion(`Issue${nImagenes ? ` (${nImagenes} imagen${nImagenes === 1 ? '' : 'es'}: la IA las ve)` : ''}`, `${issue.url ? `<p><a href="${esc(issue.url)}" target="_blank" rel="noopener">Abrir en ${sitioDe(issue.url)} ↗</a></p>` : ''}
    <div class="md">${md(issue.descripcion || '(sin descripción)', imagenIssue)}</div>
    ${issue.comentarios && issue.comentarios.length ? `<h4>Comentarios</h4>${issue.comentarios.map((c) => `<div class="comentario"><div class="meta">${esc(c.autor)} · ${esc(String(c.fecha).slice(0, 10))}</div><div class="md">${md(c.texto, imagenIssue)}</div></div>`).join('')}` : ''}
    ${issue.notaUsuario || (t.imagenesNota || []).length ? `<h4>Info adicional que agregaste</h4><div class="md">${md(issue.notaUsuario || '')}</div>
      <div class="miniaturas">${miniaturas(t, (t.imagenesNota || []).map((img) => img.archivo))}</div>` : ''}`, Boolean(issue.notaUsuario)));

  if (t.investigacion) {
    const inv = t.investigacion;
    partes.push(seccion('Investigación', `<p>${esc(inv.resumen)}</p>
      ${(inv.terminos || []).length ? `<h4>Palabras del cliente → nombres en el sistema</h4><ul>${inv.terminos.map((x) => `<li>«${esc(x.cliente)}» = ${esc(x.sistema)}</li>`).join('')}</ul>` : ''}
      ${inv.busquedas ? `<h4>Qué buscó</h4><p class="meta">${esc(inv.busquedas)}</p>` : ''}
      <h4>Archivos relevantes</h4>
      <ul>${inv.archivos.map((a) => `<li><code>${esc(a.ruta)}</code>: ${esc(a.motivo)}</li>`).join('')}</ul>
      <div class="md">${md(inv.notas)}</div>
      ${inv.dudas.length ? `<h4>Dudas</h4><ul>${inv.dudas.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`));
  }

  if (t.revisiones.length) {
    partes.push(seccion(`Revisión de código (${t.revisiones.length} ronda(s))`, t.revisiones.map((r) => `
      <h4>${esc(r.etiqueta || `Ronda ${r.ronda}`)}</h4><p>${esc(r.resumen)}</p>
      ${revisionIndependienteHtml(r.independiente)}
      ${r.problemas.length ? `<ul class="problemas">${r.problemas.map((p) => `<li><span class="badge ${p.gravedad === 'alta' ? 'rojo' : p.gravedad === 'media' ? 'ambar' : 'gris'}">${esc(p.gravedad)}</span>
        ${p.fuente === 'independiente' ? '<span class="badge gris" title="Lo encontró la revisión independiente (/code-review) y el revisor del panel lo confirmó">/code-review</span>' : ''}
        <code>${esc(p.archivo)}${p.linea ? `:${p.linea}` : ''}</code> ${esc(p.descripcion)}${p.sugerencia ? `<div class="meta">Sugerencia: ${esc(p.sugerencia)}</div>` : ''}</li>`).join('')}</ul>` : '<p class="texto-verde">Sin problemas.</p>'}`).join('')));
  }

  if (t.pruebas.length) {
    const ultima = t.pruebas[t.pruebas.length - 1];
    partes.push(seccion('Pruebas automáticas', `<p>${ultima.ok ? '<span class="texto-verde">Última ejecución correcta.</span>' : '<span class="texto-rojo">La última ejecución falló.</span>'} ${t.pruebas.length} ejecución(es).</p>
      ${ultima.fallos.map((f) => `<pre class="salida">${esc(f)}</pre>`).join('')}`));
  }

  // Prueba en el navegador: la última pasada con sus capturas; las anteriores, solo en números.
  if ((t.navegador || []).length) {
    const ultima = t.navegador[t.navegador.length - 1];
    const listaErrores = (errores, clase) => (errores || []).map((e) => `<li class="${clase}"><span class="badge gris">${esc(e.tipo)}</span> ${esc(e.texto)}</li>`).join('');
    const pantallasHtml = ultima.pantallas.map((p) => {
      const nuevos = p.errores.length;
      const estado = nuevos ? `<span class="badge rojo">${nuevos} error(es)</span>`
        : (p.sinComparar || []).length ? '<span class="badge ambar">Con errores sin comparar</span>' : '<span class="badge verde">Bien</span>';
      const capturas = [p.captura, p.capturaMovil].filter(Boolean);
      return `<li>
        <div>${estado} <code>${esc(p.ruta)}</code> <span class="meta">${esc(p.motivo || '')}${p.estado ? ` · respuesta ${p.estado}` : ''}${p.preexistentes ? ` · ${p.preexistentes} error(es) que ya estaban en la rama base` : ''}</span></div>
        ${nuevos || (p.informativos || []).length || (p.faltaMigrar || []).length || (p.sinComparar || []).length ? `<ul class="problemas">${listaErrores(p.errores, '')}${listaErrores(p.faltaMigrar, 'meta')}${listaErrores(p.informativos, 'meta')}${listaErrores(p.sinComparar, 'meta')}</ul>` : ''}
        ${capturas.length ? `<div class="miniaturas">${miniaturas(t, capturas)}</div>` : ''}
      </li>`;
    }).join('');
    const previas = t.navegador.slice(0, -1).map((n) => `${esc(n.etiqueta)}: ${n.pantallas.reduce((s, p) => s + p.errores.length, 0)} error(es)`).join(' · ');
    partes.push(seccion(`Prueba en el navegador (${esc(ultima.etiqueta)} · ${ultima.segundos} s)`, `
      <p class="meta">El panel abrió estas pantallas con el usuario de prueba del proyecto, sin guardar datos. Solo cuentan como errores los que no estaban en la rama base.${previas ? ` Antes: ${previas}.` : ''}</p>
      <ul class="pantallas-nav">${pantallasHtml}</ul>`));
  }

  if (t.commits.length) {
    const unidos = (t.commitsTrabajo || []).length;
    partes.push(seccion(`Commits (${t.commits.length})`, `<ul class="commits">${t.commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.mensaje)}</li>`).join('')}</ul>
      ${unidos ? `<p class="meta">Une ${unidos} commits de trabajo (uno por paso y por corrección). Se configura con COMMITS en .env.</p>` : ''}`));
  }

  // Tiempo y costo por agente: para ver qué etapa hace que la tarea tarde.
  const tiempos = t.tiempoEtapas || {};
  const costos = t.costoEtapas || {};
  const agentes = [...new Set([...Object.keys(tiempos), ...Object.keys(costos)])]
    .filter((a) => (tiempos[a] || 0) > 0 || (costos[a] || 0) > 0)
    .sort((a, b) => (tiempos[b] || 0) - (tiempos[a] || 0));
  if (agentes.length) {
    const totalSeg = agentes.reduce((s, a) => s + (tiempos[a] || 0), 0) || 1;
    const totalCosto = agentes.reduce((s, a) => s + (costos[a] || 0), 0);
    const tokens = t.tokensEtapas || {};
    const leidos = (x) => (x ? x.entrada + x.cacheEscritura + x.cacheLectura : 0);
    const totalLeidos = agentes.reduce((s, a) => s + leidos(tokens[a]), 0);
    const totalEscritos = agentes.reduce((s, a) => s + ((tokens[a] && tokens[a].salida) || 0), 0);
    const reparto = totalLeidos + totalEscritos
      ? `<p class="meta">Tokens: ${miles(totalLeidos)} leídos (código, contexto, capturas; la mayoría sale de la caché, que cuesta 10 veces menos) y ${miles(totalEscritos)} escritos (código, razonamiento y respuestas).</p>` : '';
    partes.push(seccion(`Tiempo y costo por agente (${duracion(totalSeg)} de trabajo · ${dinero(totalCosto)} estimado)`, `<ul class="costos">${agentes.map((a) => `
      <li><span>${esc(NOMBRE_AGENTE[a] || a)}</span><span class="barra-costo"><span style="width:${Math.max(2, Math.round((100 * (tiempos[a] || 0)) / totalSeg))}%"></span></span><span>${duracion(tiempos[a] || 0)} · ${dinero(costos[a] || 0)}${tokens[a] ? ` · ${miles(leidos(tokens[a]))} / ${miles(tokens[a].salida)} tokens` : ''}</span></li>`).join('')}</ul>${reparto}`));
  }
  return partes.join('');
}

const miles = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1000 ? `${Math.round(n / 1000)} k` : String(n || 0));

function duracion(segundos) {
  if (segundos < 60) return `${segundos} s`;
  const min = Math.round(segundos / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

// Lo que propuso la revisión independiente (/code-review) y qué descartó el revisor del panel, con el motivo.
function revisionIndependienteHtml(ind) {
  if (!ind) return '';
  const total = (ind.hallazgos || []).length;
  const descartados = ind.descartados || [];
  const resumen = total
    ? `${total} posible(s) problema(s): el revisor del panel confirmó ${ind.confirmados || 0} y descartó ${descartados.length}.`
    : 'No encontró problemas.';
  const lista = descartados.length ? `<details><summary>Ver los descartados</summary><ul>${descartados.map((d) => `<li>
    <code>${esc(d.archivo || '')}${d.linea ? `:${d.linea}` : ''}</code> ${esc(d.problema || '')}<div class="meta">Motivo: ${esc(d.motivo)}</div></li>`).join('')}</ul></details>` : '';
  return `<p class="meta">Revisión independiente con /code-review de Claude Code (nivel ${esc(ind.nivel || '')}, sin ver el issue ni el plan): ${resumen}</p>${lista}`;
}

const NOMBRE_AGENTE = {
  analizar: 'Investigar y planificar', investigar: 'Investigar', planificar: 'Planificar', implementar: 'Implementar', corregir: 'Corregir',
  revisar: 'Revisar código', revision_independiente: 'Revisión independiente', verificar: 'QA con IA', guia: 'Guía con IA', comentarios: 'Atender ajustes', lecciones: 'Lecciones', preguntar: 'Responder preguntas',
  conflictos: 'Unir cambios al fusionar', compilar: 'Compilar front (sin IA)',
  navegador: 'Prueba en el navegador (sin IA)', analisis: 'Blade y PHPStan (sin IA)',
};

function lineaLog(e) {
  const etapa = nombreEtapa(e.etapa);
  // Los informes largos del agente se pliegan para que la actividad se pueda seguir.
  let contenido = esc(e.texto);
  if (e.texto.length > 400) {
    const corte = e.texto.lastIndexOf('\n', 280) > 120 ? e.texto.lastIndexOf('\n', 280) : 280;
    contenido = `${esc(e.texto.slice(0, corte))}…<details class="log-mas"><summary>ver todo</summary>${esc(e.texto.slice(0, 6000))}</details>`;
  }
  return `<div class="log-linea ${esc(e.tipo)}"><span class="log-hora">${hora(e.t)}</span><span class="log-etapa">${esc(etapa)}</span><span class="log-texto">${contenido}</span></div>`;
}

function renderModal(nuevo) {
  const dlg = $('#modal');
  if (!E.modal) return;
  if (E.modal.tipo === 'config') {
    dlg.innerHTML = renderConfiguracion(E.modal.datos);
    if (!dlg.open) dlg.showModal();
    return;
  }
  if (E.modal.tipo === 'preparar') {
    dlg.innerHTML = renderPreparacion(E.modal.datos);
    if (!dlg.open) dlg.showModal();
    return;
  }
  if (E.modal.tipo === 'antes') {
    const d = E.modal.datos;
    dlg.innerHTML = `<div class="modal-cab">
        <div><h2>Antes de probar <code>${esc(d.rama)}</code></h2><div class="meta">El proyecto ya está en esa rama. Haz esto y luego abre ${esc(d.url)}.</div></div>
        <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button>
      </div>
      <div class="modal-cuerpo"><ol class="antes-lista">${d.antesDeProbar.map((a) => `<li>${md(a).replace(/^<p>|<\/p>$/g, '')}</li>`).join('')}</ol>
        <div class="fila-botones derecha"><a class="boton secundario" href="${esc(d.url)}" target="_blank" rel="noopener">Abrir ${esc(d.url.replace('http://', ''))} ↗</a>
        <button class="boton" data-accion="cerrar-modal">Entendido</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    return;
  }
  if (E.modal.tipo === 'mapa') {
    const d = E.modal.datos;
    dlg.innerHTML = `<div class="modal-cab">
        <div><h2>Mapa de pantallas de ${esc(E.actual)}</h2>
        <div class="meta">${d.pantallas} pantallas del menú · ${d.rutas} rutas con nombre · se genera solo, leyendo el menú y los archivos de rutas, antes de cada tarea</div></div>
        <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button>
      </div>
      <div class="modal-cuerpo"><div class="md">${md(d.texto)}</div></div>`;
    if (!dlg.open) dlg.showModal();
    return;
  }
  if (E.modal.tipo === 'diff') {
    const d = E.modal.datos;
    dlg.innerHTML = `<div class="modal-cab">
        <div><h2><code>${esc(d.rama)}</code></h2><div class="meta">Cambios respecto a <code>${esc(d.base)}</code> · ${d.commits.length} commit(s)</div></div>
        <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button>
      </div>
      <div class="modal-cuerpo">
        <ul class="commits">${d.commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.mensaje)} <span class="meta">${hace(c.fecha)}</span></li>`).join('')}</ul>
        <pre class="salida">${esc(d.stat)}</pre>
        ${d.recortado ? '<p class="aviso-caja">El diff es muy grande; se muestra solo el principio.</p>' : ''}
        <pre class="diff">${colorearDiff(d.diff)}</pre>
      </div>`;
  } else {
    const t = E.modal.datos;
    const comentario = $('#comentario-plan') ? $('#comentario-plan').value : '';
    const nuevoComentario = $('#nuevo-comentario') ? $('#nuevo-comentario').value : '';
    const cuerpo = $('#tarea-cuerpo');
    const scroll = cuerpo ? cuerpo.scrollTop : 0;
    const abiertas = [...dlg.querySelectorAll('details.seccion')].map((d) => d.open);
    dlg.innerHTML = `<div class="modal-cab">
        <div>
          <h2>${t.issue.iid ? `#${t.issue.iid} ` : ''}${esc(t.issue.titulo)} ${badgeEstado(t.estado, t.pausaUsuario, t.actualizarContexto)}</h2>
          <div class="meta">${esc(t.proyecto)} · rama <code>${esc(t.rama)}</code> desde <code>${esc(t.ramaBase)}</code> · costo estimado ${dinero(t.costoUsd)} · creada ${hace(t.creada)}</div>
        </div>
        <div class="cab-acciones">
          <button class="boton fantasma chico" data-accion="alternar-actividad" title="Más espacio para la conversación">${actividadOculta() ? 'Mostrar actividad' : 'Ocultar actividad'}</button>
          <button class="cerrar" data-accion="cerrar-modal" aria-label="Cerrar">✕</button>
        </div>
      </div>
      <div class="modal-rejilla${actividadOculta() ? ' sin-log' : ''}">
        <div id="tarea-cuerpo" class="modal-cuerpo">${renderCuerpoTarea(t)}</div>
        <aside class="log"><h3>Actividad</h3><div id="tarea-log" class="log-cuerpo">${t.log.map(lineaLog).join('')}</div></aside>
      </div>`;
    // El modal debe estar visible antes de medir y mover el scroll.
    if (!dlg.open) dlg.showModal();
    if (!nuevo) {
      const secciones = dlg.querySelectorAll('details.seccion');
      if (secciones.length === abiertas.length) secciones.forEach((d, i) => { d.open = abiertas[i]; });
      $('#tarea-cuerpo').scrollTop = scroll;
      if ($('#comentario-plan')) $('#comentario-plan').value = comentario;
      if ($('#nuevo-comentario')) $('#nuevo-comentario').value = nuevoComentario;
    }
    const log = $('#tarea-log');
    log.scrollTop = log.scrollHeight;
  }
  if (!dlg.open) dlg.showModal();
}

function colorearDiff(diff) {
  return diff.split('\n').map((l) => {
    let clase = '';
    if (l.startsWith('diff --git')) clase = 'd-archivo';
    else if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('index ')) clase = 'd-meta';
    else if (l.startsWith('@@')) clase = 'd-bloque';
    else if (l.startsWith('+')) clase = 'd-mas';
    else if (l.startsWith('-')) clase = 'd-menos';
    return clase ? `<span class="${clase}">${esc(l)}</span>` : esc(l);
  }).join('\n');
}

// Columna de actividad del detalle de la tarea: se puede ocultar para tener más espacio (se recuerda).
const actividadOculta = () => leerPreferencia('actividad-oculta') === 'si';

function cerrarModal() {
  E.modal = null;
  const dlg = $('#modal');
  if (dlg.open) dlg.close();
  dlg.innerHTML = '';
  actualizarDireccion();
}

// ---------- Acciones ----------

async function accion(nombre, el) {
  const id = el.dataset.id;
  const proyecto = E.actual ? encodeURIComponent(E.actual) : '';
  switch (nombre) {
    case 'proyecto':
      return seleccionarProyecto(el.dataset.nombre);
    case 'preparar-proyecto': {
      const nombreProyecto = el.dataset.nombre;
      if (!confirm(`¿Preparar "${nombreProyecto}" para usarlo con el panel?

Se guarda cómo está ahora como "versión inicial", para que la IA trabaje aparte y siempre puedas volver atrás. Tus archivos no cambian.`)) return undefined;
      await api('POST', `/api/proyectos/${encodeURIComponent(nombreProyecto)}/preparar`);
      await cargarProyectos();
      return seleccionarProyecto(nombreProyecto);
    }
    case 'configuracion':
    case 'comprobar-configuracion':
      return abrirConfiguracion();
    case 'guardar-configuracion':
    case 'quitar-token': {
      const f = $('#form-config');
      if (!f) return undefined;
      let cuerpo;
      if (nombre === 'quitar-token') {
        const proveedor = el.dataset.proveedor === 'github' ? 'github' : 'gitlab';
        if (!confirm(`¿Quitar el token de ${FUENTES[proveedor]}? Sus issues no se podrán leer hasta que pongas otro (las peticiones propias siguen funcionando).`)) return undefined;
        cuerpo = { quitarToken: proveedor };
      } else {
        const valores = {};
        for (const campo of f.querySelectorAll('[name]')) valores[campo.name] = campo.value;
        cuerpo = { valores, excluir: [...f.querySelectorAll('.carpeta-oculta:checked')].map((c) => c.value) };
      }
      const avanzadoAbierto = Boolean(f.querySelector('.avanzado[open]'));
      el.disabled = true;
      try {
        E.modal = { tipo: 'config', datos: await api('POST', '/api/configuracion', cuerpo) };
      } finally {
        el.disabled = false;
      }
      renderModal();
      if (avanzadoAbierto && $('#form-config .avanzado')) $('#form-config .avanzado').open = true;
      aviso(nombre === 'quitar-token' ? 'Token quitado.' : 'Configuración guardada.', 'ok');
      await cargarEstado();
      cargarProyectos();
      if (!E.actual) renderPrincipal();
      else if (E.pestana === 'issues') { E.issues = null; E.errorIssues = null; renderContenido(); } // con el token nuevo
      return undefined;
    }
    case 'alternar-actividad': {
      const ocultar = !actividadOculta();
      guardarPreferencia('actividad-oculta', ocultar ? 'si' : 'no');
      const rejilla = $('#modal .modal-rejilla');
      if (rejilla) rejilla.classList.toggle('sin-log', ocultar);
      el.textContent = ocultar ? 'Mostrar actividad' : 'Ocultar actividad';
      return undefined;
    }
    case 'crear-token-manual': {
      // "https://git.empresa.com/grupo" -> "git.empresa.com"
      const host = $('#gitlab-manual').value.trim().replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]*@/, '').split('/')[0];
      if (!host) return aviso('Escribe la dirección de tu GitLab, por ejemplo gitlab.com.', 'error');
      window.open(`https://${host}/-/user_settings/personal_access_tokens?name=Panel%20IA&scopes=read_api`, '_blank', 'noopener');
      return undefined;
    }
    case 'usar-sugerencia': {
      const f = $('#form-proyecto');
      if (!f) return undefined;
      const campo = f.elements.namedItem(el.dataset.campo);
      if (!campo) return undefined;
      if (campo.multiple) {
        for (const o of campo.options) if (o.value === el.dataset.valor) o.selected = true;
      } else {
        campo.value = el.dataset.valor;
      }
      campo.focus();
      el.disabled = true;
      return aviso('Listo. Pulsa "Guardar opciones" para aplicarlo.', 'ok');
    }
    case 'guardar-config-proyecto': {
      const f = $('#form-proyecto');
      if (!f) return undefined;
      const campo = (n) => f.elements.namedItem(n);
      const cuerpo = {
        php: campo('php').value,
        node: campo('node').value,
        compilar: campo('compilar').value,
        pruebas: campo('pruebas').value,
        instrucciones: campo('instrucciones').value,
        motor: campo('motor').value,
        modelo: campo('modelo').value,
        copia: campo('copia').checked,
        paralelo: Number(campo('paralelo').value),
        relacionados: [...campo('relacionados').selectedOptions].map((o) => o.value),
        editables: [...campo('editables').selectedOptions].map((o) => o.value),
        api: { repo: campo('api_repo').value, local: campo('api_local').value },
      };
      E.configProyecto = await api('POST', `/api/proyectos/${proyecto}/configuracion`, cuerpo);
      renderContenido();
      aviso(E.configProyecto.totalSubido
        ? `Opciones guardadas. El total de tareas a la vez del panel subió a ${E.configProyecto.totalSubido} para que este proyecto pueda usarlas.`
        : 'Opciones del proyecto guardadas.', 'ok');
      cargarDetalle();
      return undefined;
    }
    case 'pestana':
      E.pestana = el.dataset.id;
      if (E.pestana === 'ramas') E.ramasFusionadas = null;
      guardarPreferencia('pestana', E.pestana);
      actualizarDireccion();
      renderPestanas();
      renderContenido();
      if (E.pestana === 'ramas') cargarDetalle();
      if (E.pestana === 'tareas') cargarTareas();
      return undefined;
    case 'marcar': {
      const iid = Number(el.dataset.iid);
      if (el.checked) E.seleccion.add(iid); else E.seleccion.delete(iid);
      el.closest('.issue').classList.toggle('marcado', el.checked);
      return renderPieSeleccion();
    }
    case 'limpiar-seleccion':
      E.seleccion.clear();
      return renderListaIssues();
    case 'filtrar-etiqueta':
      return cambiarFiltrosIssues({ etiqueta: el.dataset.etiqueta, excluir: E.filtrosIssues.excluir.filter((x) => x !== el.dataset.etiqueta) });
    case 'filtrar-autor':
      return cambiarFiltrosIssues({ autor: el.dataset.autor });
    case 'quitar-exclusion':
      return cambiarFiltrosIssues({ excluir: E.filtrosIssues.excluir.filter((x) => x !== el.dataset.etiqueta) });
    case 'limpiar-filtros':
      return cambiarFiltrosIssues({ ...FILTROS_POR_DEFECTO, excluir: [] });
    case 'mas-issues':
      el.disabled = true;
      el.textContent = 'Cargando…';
      return cargarMasIssues();
    case 'ejecutar': {
      if (!confirmarRama(E.ramaBase)) return undefined;
      const iids = [...E.seleccion];
      // La info adicional (texto y capturas) de cada issue marcado.
      const notas = {};
      for (const iid of iids) {
        const texto = String(E.notas[iid] || '').trim();
        const imagenes = (E.capturas[`issue-${iid}`] || []).map((a) => ({ nombre: a.nombre, datos: a.datos }));
        if (texto || imagenes.length) notas[iid] = { texto, imagenes };
      }
      el.disabled = true;
      try {
        const r = await api('POST', '/api/tareas', { proyecto: E.actual, ramaBase: E.ramaBase, iids, notas });
        for (const iid of iids) {
          delete E.notas[iid];
          delete E.capturas[`issue-${iid}`];
        }
        E.seleccion.clear();
        E.issues = null; // se recargan al volver a la pestaña, ya con el estado de sus tareas
        aviso(`${r.creadas.length} tarea(s) en cola.${r.omitidas.length ? ` Omitidas: ${r.omitidas.join('; ')}` : ''}`, 'ok');
        E.pestana = 'tareas';
        guardarPreferencia('pestana', 'tareas');
        actualizarDireccion();
        renderPestanas();
        renderContenido();
        cargarTareas();
        cargarProyectos();
      } finally {
        el.disabled = false;
      }
      return undefined;
    }
    case 'ver-tarea':
      return abrirTarea(id);
    case 'aprobar':
      await api('POST', `/api/tareas/${id}/aprobar`);
      aviso('Plan aprobado. La IA empieza a implementar.', 'ok');
      return abrirTarea(id);
    case 'replanificar': {
      const comentario = $('#comentario-plan').value.trim();
      if (!comentario) return aviso('Escribe qué quieres cambiar del plan.', 'error');
      await api('POST', `/api/tareas/${id}/replanificar`, { comentario });
      aviso('Se volverá a planificar con tus comentarios.', 'ok');
      return abrirTarea(id);
    }
    case 'cancelar':
      if (!confirm('¿Cancelar esta tarea? Si ya empezó a implementar, lo hecho queda guardado en su rama.')) return undefined;
      await api('POST', `/api/tareas/${id}/cancelar`);
      return aviso('Cancelando…');
    case 'pausar':
      await api('POST', `/api/tareas/${id}/pausar`);
      aviso('Pausando: se guarda lo hecho y el proyecto vuelve a tu rama. Si está compilando el front, espera a que termine esa compilación.', 'ok');
      cargarTareas();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    case 'priorizar':
      await api('POST', `/api/tareas/${id}/priorizar`);
      aviso('Pasó al frente de la cola.', 'ok');
      return cargarTareas();
    case 'continuar':
      await api('POST', `/api/tareas/${id}/continuar`);
      aviso('La tarea sigue desde donde quedó.', 'ok');
      cargarTareas();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    case 'reintentar': {
      const commits = Number(el.dataset.commits || 0);
      const costo = Number(el.dataset.costo || 0);
      if (!confirm(`"Repetir" empieza de cero: una tarea nueva reemplaza a esta, que se borra junto con su rama${commits ? ` (hizo ${commits} commit(s) y gastó unos ${dinero(costo)})` : ''}.\n\nSi solo quieres terminarla, usa "Continuar". ¿Repetir de todos modos?`)) return undefined;
      const r = await api('POST', `/api/tareas/${id}/reintentar`);
      aviso(r.creadas.length ? 'Nueva tarea en cola: reemplaza a la anterior.' : (r.omitidas.join('; ') || 'No se creó la tarea.'), r.creadas.length ? 'ok' : 'error');
      if (r.reemplazada && E.modal && E.modal.tipo === 'tarea' && E.modal.id === r.reemplazada) cerrarModal();
      return cargarTareas();
    }
    case 'archivar': {
      const r = await api('POST', `/api/tareas/${id}/archivar`);
      aviso(r.ramaBorrada ? 'Marcada como terminada. Su rama se borró porque ya está en tu rama base.' : 'Marcada como terminada.', 'ok');
      cargarTareas();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    }
    case 'desarchivar':
      await api('POST', `/api/tareas/${id}/desarchivar`);
      aviso('La tarea volvió a la lista.', 'ok');
      return cargarTareas();
    case 'limpiar-ramas': {
      if (!confirm(`¿Borrar ${el.dataset.n} rama(s) ia/ que ya están enteras en tu rama base? No se pierde nada: su contenido ya está ahí.`)) return undefined;
      const r = await api('POST', `/api/proyectos/${proyecto}/limpiar-ramas`);
      aviso(`Se borraron ${r.borradas.length} rama(s).`, 'ok');
      E.ramasFusionadas = null;
      cargarDetalle();
      return cargarTareas();
    }
    case 'restaurar':
      await api('POST', `/api/tareas/${id}/restaurar`);
      aviso('Listo: el proyecto volvió a tu rama.', 'ok');
      await cargarTareas();
      return refrescarProyecto();
    case 'borrar-tarea':
      if (!confirm('¿Borrar el registro de esta tarea? La rama no se borra.')) return undefined;
      await api('POST', `/api/tareas/${id}/eliminar`);
      return cargarTareas();
    case 'probar': {
      const r = await api('POST', `/api/proyectos/${proyecto}/probar`, { rama: el.dataset.rama });
      const preparando = r.preparacion && r.preparacion.pasos.length;
      aviso(`${E.actual} ahora está en ${r.rama}${r.otros && r.otros.length ? ` (y ${r.otros.join(', ')} también)` : ''}. ${preparando ? 'El panel la está preparando para probar.' : `Ábrelo en ${r.url}.`}`, 'ok');
      if (preparando) {
        E.modal = { tipo: 'preparar', datos: r.preparacion };
        renderModal(true);
      } else if (r.antesDeProbar && r.antesDeProbar.length) {
        // Si hay que hacer algo antes de probar (migrar, compilar...), se muestra en grande para que no se pase.
        E.modal = { tipo: 'antes', datos: r };
        renderModal(true);
      }
      await cargarDetalle();
      if (E.modal && E.modal.tipo === 'tarea') refrescarTareaAbierta();
      return cargarProyectos();
    }
    case 'ajustar': {
      await abrirTarea(id);
      const caja = $('#ajuste-caja');
      if (caja) {
        caja.scrollIntoView({ block: 'start' });
        $('#nuevo-comentario').focus();
      }
      return undefined;
    }
    case 'quitar-adjunto':
      E.capturas[el.dataset.zona].splice(Number(el.dataset.indice), 1);
      return pintarAdjuntos(el.dataset.zona);
    case 'pedir-ajuste': {
      const campo = $('#nuevo-comentario');
      const textoAjuste = campo ? campo.value.trim() : '';
      if (!textoAjuste && !E.capturas.ajuste.length) return aviso('Escribe qué está mal o qué falta, o adjunta una captura.', 'error');
      el.disabled = true;
      try {
        await api('POST', `/api/tareas/${id}/ajuste`, { texto: textoAjuste, imagenes: E.capturas.ajuste.map((a) => ({ nombre: a.nombre, datos: a.datos })) });
      } finally {
        el.disabled = false;
      }
      if (campo) campo.value = '';
      E.capturas.ajuste = [];
      aviso('La IA ya está trabajando en tu ajuste, en la misma rama. Te aviso cuando esté.', 'ok');
      cargarTareas();
      return abrirTarea(id);
    }
    case 'preguntar': {
      const campo = $('#nuevo-comentario');
      const textoPregunta = campo ? campo.value.trim() : '';
      if (!textoPregunta && !E.capturas.ajuste.length) return aviso('Escribe tu pregunta.', 'error');
      el.disabled = true;
      try {
        await api('POST', `/api/tareas/${id}/preguntar`, { texto: textoPregunta, imagenes: E.capturas.ajuste.map((a) => ({ nombre: a.nombre, datos: a.datos })) });
      } finally {
        el.disabled = false;
      }
      if (campo) campo.value = '';
      E.capturas.ajuste = [];
      await abrirTarea(id);
      const caja = $('#ajuste-caja');
      if (caja) caja.scrollIntoView({ block: 'end' });
      return undefined;
    }
    case 'al-dia': {
      const base = el.dataset.base || 'tu rama';
      if (!confirm(`¿Poner la rama al día con ${base}?\n\nSe pone encima de lo nuevo de ${base} (si los dos cambiaron las mismas líneas, la IA une los cambios) y se recompila el front. No se fusiona nada. Si ${base} cambió de versión de Laravel desde que se hizo la tarea, la IA además adapta el cambio a la versión nueva.`)) return undefined;
      el.disabled = true;
      el.textContent = 'Poniendo al día…';
      const reloj = setTimeout(() => aviso('Sigue poniéndola al día: si la IA está uniendo cambios o se está compilando el front, puede tardar unos minutos. El avance está en la actividad de la tarea.'), 10000);
      try {
        const r = await api('POST', `/api/tareas/${id}/al-dia`);
        aviso(r.mensaje, 'ok');
      } finally {
        clearTimeout(reloj);
        el.disabled = false;
      }
      cargarTareas();
      cargarDetalle();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    }
    case 'fusionar': {
      const base = el.dataset.base || 'tu rama';
      const otros = el.dataset.otros ? `\n\nTambién se fusiona en ${el.dataset.otros}: cada uno queda en su rama como un solo commit sin el número del issue.` : '';
      if (!confirm(`¿Fusionar en ${base}?\n\nLa rama queda en ${base} como un solo commit con tu formato de commit. Si ${base} avanzó, se pone al día y se recompila el front si hace falta; si los dos cambiaron las mismas líneas, la IA une los cambios.${otros} No se sube nada: después haces git push.`)) return undefined;
      el.disabled = true;
      el.textContent = 'Fusionando…';
      // Si tarda es porque compila o porque la IA está uniendo cambios: el avance se ve en la actividad de la tarea.
      const reloj = setTimeout(() => aviso('Sigue fusionando: si tu rama cambió lo mismo que la de la IA, un agente está uniendo los cambios (puede tardar unos minutos). El avance está en la actividad de la tarea.'), 10000);
      try {
        const r = await api('POST', `/api/tareas/${id}/fusionar`);
        await copiarTexto(r.comando).catch(() => {});
        aviso(r.union
          ? `${r.mensaje} La IA unió cambios en ${r.union.archivos.map((a) => a.ruta).join(', ')}: pruébalo antes de subir. Para subirla: ${r.comando} (ya está copiado).`
          : `${r.mensaje} Para subirla: ${r.comando} (ya está copiado).`, r.fallos && r.fallos.length ? 'info' : 'ok');
      } finally {
        clearTimeout(reloj);
        el.disabled = false;
      }
      cargarTareas();
      cargarDetalle();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    }
    case 'deshacer-fusion': {
      if (!confirm('¿Deshacer la fusión? Tu rama vuelve a como estaba y el proyecto queda en la rama de la IA, para que puedas pedir más ajustes.')) return undefined;
      const r = await api('POST', `/api/tareas/${id}/deshacer-fusion`);
      aviso(`Fusión deshecha: ${r.base} volvió a como estaba; el proyecto está en ${r.rama}.`, 'ok');
      cargarTareas();
      cargarDetalle();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    }
    case 'quitar-api': {
      if (!confirm('¿Quitar los cambios de esta tarea en otros repos?\n\nSe borra la rama de la tarea en cada uno (tu rama no se tocó). En tareas de antes, los archivos vuelven a como estaban; los que cambiaste después no se tocan.')) return undefined;
      const r = await api('POST', `/api/tareas/${id}/quitar-api`);
      aviso(`${r.revertidos.length ? `Se quitaron: ${r.revertidos.join(', ')}` : 'No se quitó nada'}${r.omitidos.length ? `; no se tocaron ${r.omitidos.join(', ')}` : ''}.`, r.omitidos.length ? 'info' : 'ok');
      cargarTareas();
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === id) refrescarTareaAbierta();
      return undefined;
    }
    case 'copiar-push':
      await copiarTexto(el.dataset.comando || `git push origin ${el.dataset.base}`);
      return aviso('Copiado. Pégalo en la terminal de VS Code (en la carpeta del proyecto).', 'ok');
    case 'volver': {
      const r = await api('POST', `/api/proyectos/${proyecto}/volver`);
      aviso(`${E.actual} volvió a ${r.rama}.${r.otros && r.otros.length ? ` También volvió ${r.otros.join(', ')}.` : ''}${r.preparacion && r.preparacion.pasos.length ? ' El panel la deja lista (base de datos y pantallas).' : ''}`, 'ok');
      await cargarDetalle();
      return cargarProyectos();
    }
    case 'probar-ver': {
      const datos = await api('GET', `/api/proyectos/${proyecto}/preparacion`);
      if (!datos) return aviso('Todavía no se preparó este proyecto: pulsa «Probar en local» en una rama.', 'info');
      E.modal = { tipo: 'preparar', datos };
      return renderModal(true);
    }
    case 'probar-reintentar':
    case 'probar-datos': {
      if (nombre === 'probar-datos' && !confirm('¿Cargar de nuevo los datos de prueba (seeders)? Si el proyecto no está preparado para repetirlos, pueden quedar registros duplicados.')) return undefined;
      const datos = await api('POST', `/api/proyectos/${proyecto}/preparacion`, { soloDatos: nombre === 'probar-datos' });
      E.modal = { tipo: 'preparar', datos };
      renderModal(true);
      return cargarDetalle();
    }
    case 'probar-arreglar': {
      const r = await api('POST', `/api/proyectos/${proyecto}/preparacion/arreglar`);
      aviso('La IA está arreglando la rama con ese error. Cuando termine, el panel la vuelve a preparar solo.', 'ok');
      await cargarTareas();
      return abrirTarea(r.tareaId);
    }
    case 'diff': {
      const base = el.dataset.base ? `&base=${encodeURIComponent(el.dataset.base)}` : '';
      const datos = await api('GET', `/api/proyectos/${proyecto}/diff?rama=${encodeURIComponent(el.dataset.rama)}${base}`);
      E.modal = { tipo: 'diff', datos };
      return renderModal(true);
    }
    case 'borrar-rama':
      if (!confirm(`¿Borrar la rama ${el.dataset.rama}? Sus commits se pierden.`)) return undefined;
      await api('POST', `/api/proyectos/${proyecto}/eliminar-rama`, { rama: el.dataset.rama });
      aviso('Rama borrada.', 'ok');
      return cargarDetalle();
    case 'cerrar-modal':
      return cerrarModal();
    case 'ver-mapa': {
      const datos = await api('GET', `/api/proyectos/${proyecto}/mapa`);
      E.modal = { tipo: 'mapa', datos };
      return renderModal(true);
    }
    case 'recargar':
      location.reload();
      return undefined;
    case 'probar-aviso':
      await api('POST', '/api/avisos/prueba');
      return aviso('Aviso de prueba enviado: debería aparecer en la esquina de tu pantalla.', 'ok');
    case 'copiar': {
      const t = E.modal && E.modal.tipo === 'tarea' ? E.modal.datos : null;
      if (!t) return undefined;
      const antes = t.antesDeProbar.length ? `Antes de probar:\n${t.antesDeProbar.map((a) => `- ${a}`).join('\n')}\n\n` : '';
      const textos = {
        guia: t.guia ? `${antes}${t.guia}` : '',
        titulo: t.entrega && t.entrega.titulo,
        descripcion: t.entrega && t.entrega.descripcion,
        comando: t.entrega && t.entrega.comandos,
      };
      if (!textos[el.dataset.copia]) return undefined;
      await copiarTexto(textos[el.dataset.copia]);
      return aviso('Copiado al portapapeles.', 'ok');
    }
    case 'agregar-comentario': {
      const campo = $('#nuevo-comentario');
      const textoComentario = campo ? campo.value.trim() : '';
      if (!textoComentario) return aviso('Escribe el comentario.', 'error');
      await api('POST', `/api/tareas/${id}/comentarios`, { texto: textoComentario });
      campo.value = '';
      return abrirTarea(id);
    }
    case 'quitar-comentario':
      await api('POST', `/api/tareas/${id}/comentarios/${encodeURIComponent(el.dataset.cid)}/eliminar`);
      return abrirTarea(id);
    case 'atender': {
      // Si quedó un comentario escrito sin agregar, se incluye.
      const campo = $('#nuevo-comentario');
      if (campo && campo.value.trim()) {
        await api('POST', `/api/tareas/${id}/comentarios`, { texto: campo.value.trim() });
        campo.value = '';
      }
      await api('POST', `/api/tareas/${id}/atender`);
      aviso('La IA va a aplicar tus comentarios en la misma rama. Te aviso cuando termine.', 'ok');
      cargarTareas();
      return abrirTarea(id);
    }
    case 'leccion-aceptar': {
      const campo = [...document.querySelectorAll('textarea.regla')].find((x) => x.dataset.id === id);
      await api('POST', `/api/proyectos/${proyecto}/lecciones/${encodeURIComponent(id)}`, { estado: 'activa', regla: campo ? campo.value : undefined });
      aviso('Lección activada: los agentes la recibirán desde la próxima tarea.', 'ok');
      return refrescarLecciones();
    }
    case 'leccion-estado':
      await api('POST', `/api/proyectos/${proyecto}/lecciones/${encodeURIComponent(id)}`, { estado: el.dataset.estado });
      return refrescarLecciones();
    case 'leccion-eliminar':
      if (!confirm('¿Eliminar esta lección?')) return undefined;
      await api('POST', `/api/proyectos/${proyecto}/lecciones/${encodeURIComponent(id)}/eliminar`);
      return refrescarLecciones();
    case 'cambiar-rama-base': {
      const rama = $('#nueva-rama-base') ? $('#nueva-rama-base').value : '';
      const r = await api('POST', `/api/tareas/${id}/rama-base`, { rama });
      aviso(`La tarea ahora parte de ${r.ramaBase} y se vuelve a analizar.`, 'ok');
      cargarTareas();
      return abrirTarea(id);
    }
    case 'generar-diseno': {
      if (E.diseno && E.diseno.texto && !confirm('¿Regenerar la guía de diseño? Reemplaza la actual (incluidos tus cambios).')) return undefined;
      await api('POST', `/api/proyectos/${proyecto}/diseno/generar`);
      aviso('El agente diseñador está estudiando las pantallas. Tarda de 2 a 5 minutos.', 'ok');
      return refrescarLecciones();
    }
    case 'guardar-diseno': {
      const campo = $('#texto-diseno');
      await api('POST', `/api/proyectos/${proyecto}/diseno`, { texto: campo ? campo.value : '' });
      aviso('Guía de diseño guardada: los agentes la usan desde la próxima tarea.', 'ok');
      return refrescarLecciones();
    }
    case 'lecciones-copiar': {
      const activas = (E.lecciones || []).filter((l) => l.estado === 'activa');
      await copiarTexto(`## Lecciones aprendidas (Panel IA)\n${activas.map((l) => `- ${l.regla}`).join('\n')}\n`);
      return aviso('Copiado. Pégalo en el CLAUDE.md del proyecto si quieres que también lo usen tus sesiones de Claude Code.', 'ok');
    }
    default:
      return undefined;
  }
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-accion]');
  if (!el || el.disabled) return;
  // Los checkbox manejan su estado solos; el resto no debe navegar.
  if (el.tagName !== 'INPUT' && el.tagName !== 'A') ev.preventDefault();
  Promise.resolve(accion(el.dataset.accion, el)).catch((e) => aviso(e.message, 'error'));
});

document.addEventListener('toggle', (ev) => {
  if (ev.target.matches && ev.target.matches('details.terminadas')) E.verTerminadas = ev.target.open;
}, true);

document.addEventListener('change', (ev) => {
  const filtro = { 'filtro-etiqueta': 'etiqueta', 'filtro-orden': 'orden', 'filtro-asignado': 'asignado', 'filtro-autor': 'autor' }[ev.target.id];
  if (filtro) {
    const cambios = { [filtro]: ev.target.value };
    // Mostrar solo una etiqueta y a la vez ocultarla no tiene sentido: gana lo último que elegiste.
    if (filtro === 'etiqueta') cambios.excluir = E.filtrosIssues.excluir.filter((x) => x !== ev.target.value);
    cambiarFiltrosIssues(cambios);
  } else if (ev.target.id === 'filtro-ocultar') {
    if (ev.target.value) {
      cambiarFiltrosIssues({
        excluir: [...E.filtrosIssues.excluir, ev.target.value],
        etiqueta: E.filtrosIssues.etiqueta === ev.target.value ? '' : E.filtrosIssues.etiqueta,
      });
    }
  } else if (ev.target.id === 'filtro-sin-tarea') {
    // No hace falta volver a pedir a GitLab: se filtra lo que ya está cargado.
    E.filtrosIssues = { ...E.filtrosIssues, sinTarea: ev.target.checked };
    guardarPreferencia(`filtros:${E.actual}`, JSON.stringify(E.filtrosIssues));
    const barra = $('#filtros-issues');
    if (barra) barra.innerHTML = barraFiltros();
    renderListaIssues();
  } else if (ev.target.closest('#form-proyecto') && ['paralelo', 'copia'].includes(ev.target.name)) {
    // Varias tareas a la vez necesitan la copia aparte; sin copia trabajan de a una en tu carpeta.
    const f = ev.target.form;
    if (ev.target.name === 'paralelo' && Number(ev.target.value) > 1) f.elements.namedItem('copia').checked = true;
    if (ev.target.name === 'copia' && !ev.target.checked) f.elements.namedItem('paralelo').value = '1';
  } else if (ev.target.id === 'rama-base') {
    E.ramaBase = ev.target.value;
    renderPieSeleccion();
  } else if (ev.target.matches('input[type="file"][data-zona]')) {
    agregarAdjuntos([...ev.target.files], ev.target.dataset.zona);
    ev.target.value = '';
  }
});

// La info adicional de cada issue se guarda mientras escribes (sobrevive a que se repinte la lista).
document.addEventListener('input', (ev) => {
  if (ev.target.matches('textarea[data-nota]')) E.notas[ev.target.dataset.nota] = ev.target.value;
  // Configuración: cómo queda el commit mientras escribes el formato.
  const vista = ev.target.name && $(`[data-vista="${ev.target.name}"]`);
  if (vista) vista.textContent = vistaCommit(ev.target.value.trim() || ev.target.dataset.defecto, ev.target.name === 'FORMATO_COMMIT_ISSUE');
});

// ---------- Capturas del ajuste y de la petición propia: pegar, arrastrar o adjuntar ----------

function pintarAdjuntos(zona) {
  const el = $(`#adjuntos-${zona}`);
  if (el) el.innerHTML = previaAdjuntos(zona);
}

// Zona de capturas donde cae lo que pegas o sueltas: la del elemento donde estás o, con el detalle de una
// tarea abierto, la del ajuste.
function zonaDe(el) {
  const caja = el && el.closest ? el.closest('[data-zona]') : null;
  if (caja && caja.tagName !== 'INPUT') return caja;
  return $('#modal[open] #ajuste-caja');
}

// Se reducen en el navegador a 1568 px de lado (lo que Claude aprovecha): pesan menos y gastan menos tokens.
async function prepararImagen(archivo) {
  const datos = await new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(lector.result);
    lector.onerror = () => reject(new Error(`No se pudo leer ${archivo.name}`));
    lector.readAsDataURL(archivo);
  });
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(`${archivo.name || 'La imagen'} no es una imagen válida`));
    i.src = datos;
  });
  const max = 1568;
  const escala = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const nombre = archivo.name || 'captura.png';
  if (escala === 1 && archivo.size <= 1.5 * 1024 * 1024 && /^image\/(png|jpeg|gif|webp)$/.test(archivo.type)) return { nombre, datos };
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.round(img.naturalWidth * escala);
  lienzo.height = Math.round(img.naturalHeight * escala);
  const c = lienzo.getContext('2d');
  c.fillStyle = '#fff'; // las transparencias quedarían negras en JPG
  c.fillRect(0, 0, lienzo.width, lienzo.height);
  c.drawImage(img, 0, 0, lienzo.width, lienzo.height);
  return { nombre, datos: lienzo.toDataURL('image/jpeg', 0.9) };
}

async function agregarAdjuntos(archivos, zona) {
  const imagenes = archivos.filter((a) => a && a.type && a.type.startsWith('image/'));
  if (!imagenes.length || !E.capturas[zona]) return;
  for (const archivo of imagenes) {
    try {
      E.capturas[zona].push(await prepararImagen(archivo));
    } catch (e) {
      aviso(e.message, 'error');
    }
  }
  pintarAdjuntos(zona);
}

document.addEventListener('paste', (ev) => {
  const caja = zonaDe(ev.target);
  if (!caja || !ev.clipboardData) return;
  const archivos = [...ev.clipboardData.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile());
  if (!archivos.some((a) => a && a.type.startsWith('image/'))) return; // texto normal: se pega como siempre
  ev.preventDefault();
  agregarAdjuntos(archivos, caja.dataset.zona);
});

const cajaDeArrastre = (ev) => (ev.target.closest ? ev.target.closest('[data-zona]:not(input)') : null);
document.addEventListener('dragover', (ev) => {
  const caja = cajaDeArrastre(ev);
  if (!caja) return;
  ev.preventDefault();
  caja.classList.add('soltando');
});
document.addEventListener('dragleave', (ev) => {
  const caja = cajaDeArrastre(ev);
  if (caja && !caja.contains(ev.relatedTarget)) caja.classList.remove('soltando');
});
document.addEventListener('drop', (ev) => {
  const caja = cajaDeArrastre(ev);
  if (!caja) return;
  ev.preventDefault();
  caja.classList.remove('soltando');
  agregarAdjuntos([...ev.dataTransfer.files], caja.dataset.zona);
});

document.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (ev.target.id === 'form-buscar') {
    E.buscar = $('#buscar-issues').value.trim();
    cargarIssues();
  } else if (ev.target.id === 'form-leccion') {
    const form = ev.target;
    try {
      await api('POST', `/api/proyectos/${encodeURIComponent(E.actual)}/lecciones`, { regla: form.regla.value });
      form.reset();
      aviso('Regla agregada: los agentes la recibirán desde la próxima tarea.', 'ok');
      refrescarLecciones();
    } catch (e) {
      aviso(e.message, 'error');
    }
  } else if (ev.target.id === 'form-manual') {
    if (!confirmarRama(E.ramaBase)) return;
    const form = ev.target;
    const boton = form.querySelector('#enviar-peticion');
    boton.disabled = true;
    try {
      await api('POST', '/api/tareas', {
        proyecto: E.actual,
        ramaBase: E.ramaBase,
        manual: {
          titulo: form.titulo.value,
          descripcion: form.descripcion.value,
          tipo: form.tipo.value,
          imagenes: E.capturas.peticion.map((a) => ({ nombre: a.nombre, datos: a.datos })),
        },
      });
      form.reset();
      E.capturas.peticion = [];
      pintarAdjuntos('peticion');
      aviso('Petición en cola: la IA la hace sola y te avisa con la rama.', 'ok');
      E.pestana = 'tareas';
      guardarPreferencia('pestana', 'tareas');
      actualizarDireccion();
      renderPestanas();
      renderContenido();
      cargarTareas();
    } catch (e) {
      aviso(e.message, 'error');
    } finally {
      boton.disabled = false;
    }
  }
});

// Ctrl+Enter en la conversación de una rama: pregunta.
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey) || ev.target.id !== 'nuevo-comentario') return;
  const boton = $('#boton-preguntar');
  if (boton && !boton.disabled) {
    ev.preventDefault();
    boton.click();
  }
});

$('#filtro').addEventListener('input', (ev) => {
  E.filtro = ev.target.value;
  renderLista();
});

$('#modal').addEventListener('close', () => {
  E.modal = null;
  actualizarDireccion();
});
$('#modal').addEventListener('click', (ev) => { if (ev.target.id === 'modal') cerrarModal(); });

// ---------- Eventos en vivo ----------

function conectarEventos() {
  const fuente = new EventSource('/api/eventos');
  fuente.onopen = () => cargarEstado();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') cargarEstado(); });
  fuente.onerror = () => { E.estado = null; renderEstadoGlobal(); };
  fuente.onmessage = (mensaje) => {
    const ev = JSON.parse(mensaje.data);
    if (ev.tipo === 'log') {
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === ev.id) {
        E.modal.datos.log.push(ev.entrada);
        const log = $('#tarea-log');
        if (log) {
          const alFinal = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
          log.insertAdjacentHTML('beforeend', lineaLog(ev.entrada));
          if (alFinal) log.scrollTop = log.scrollHeight;
        }
      }
      return;
    }
    if (ev.tipo === 'preparacion') {
      if (ev.proyecto !== E.actual) return;
      const e = ev.datos;
      if (E.detalle) {
        E.detalle.preparacion = e;
        if (e && e.url) E.detalle.url = e.url;
        renderCabecera();
      }
      if (E.modal && E.modal.tipo === 'preparar') {
        E.modal.datos = e;
        renderModal();
      } else if (e && e.fin && E.avisoPreparacion !== e.fin) {
        E.avisoPreparacion = e.fin;
        if (e.estado === 'listo' && e.url) aviso(`${ev.proyecto} está lista para probar: ${e.url}`, 'ok');
        if (e.estado === 'error') aviso(`No se pudo preparar ${ev.proyecto} para probar. Pulsa «No se pudo preparar» arriba para ver qué pasó.`, 'error');
      }
      if (e && e.fin) refrescarProyecto();
      return;
    }
    if (ev.tipo === 'tarea') {
      const t = ev.tarea;
      if (t.proyecto === E.actual) {
        const i = E.tareas.findIndex((x) => x.id === t.id);
        const anterior = i >= 0 ? E.tareas[i] : null;
        if (i >= 0) E.tareas[i] = t; else E.tareas.unshift(t);
        renderPestanas();
        if (E.pestana === 'tareas') renderContenido();
        if (!anterior || anterior.estado !== t.estado || anterior.etapaActual !== t.etapaActual) refrescarProyecto();
      } else {
        refrescarLista();
      }
      if (E.modal && E.modal.tipo === 'tarea' && E.modal.id === t.id) {
        const actual = E.modal.datos;
        const preguntando = (actual.preguntas || []).some((p) => p.estado === 'pensando');
        if (actual.estado !== t.estado || actual.etapaActual !== t.etapaActual || actual.commits.length !== t.commits
          || actual.costoUsd !== t.costoUsd || preguntando !== Boolean(t.preguntando)) {
          refrescarTareaAbierta();
        }
      }
    }
    if (ev.tipo === 'pausa') {
      cargarEstado();
      refrescarLista();
    }
    if (ev.tipo === 'lecciones' || ev.tipo === 'diseno') {
      if (ev.proyecto === E.actual) {
        // No repintar si estás editando el texto de una lección o de la guía de diseño.
        const editando = document.activeElement && document.activeElement.matches('textarea.regla, #form-leccion textarea, #texto-diseno');
        if (E.pestana === 'lecciones' && !editando) {
          E.lecciones = null;
          renderContenido();
        }
        refrescarProyecto();
      } else {
        refrescarLista();
      }
    }
    if (ev.tipo === 'tarea_eliminada') {
      E.tareas = E.tareas.filter((x) => x.id !== ev.id);
      if (E.pestana === 'tareas') renderContenido();
      renderPestanas();
    }
  };
}

// ---------- Inicio ----------

(async function iniciar() {
  renderPrincipal();
  await cargarEstado();
  await cargarProyectos();
  const direccion = leerDireccion();
  if (direccion.pestana) E.pestana = direccion.pestana;
  const inicial = direccion.proyecto || leerPreferencia('proyecto');
  if (inicial && E.proyectos.some((p) => p.nombre === inicial && p.git)) {
    seleccionarProyecto(inicial);
    if (direccion.tarea) abrirTarea(direccion.tarea);
  } else {
    renderPrincipal(); // con el estado ya cargado: la primera vez muestra cómo configurarlo
  }
  conectarEventos();
  if (E.estado && E.estado.primeraVez) abrirConfiguracion().catch((e) => aviso(e.message, 'error'));
})();
