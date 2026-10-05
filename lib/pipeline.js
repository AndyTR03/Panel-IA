// Orquestador: lleva cada tarea por sus etapas. Como la IA trabaja en la carpeta real del proyecto,
// solo corre una tarea a la vez por proyecto. Todo queda en ramas locales: nada se envía a GitLab.
const fs = require('fs');
const path = require('path');
const { config, configProyecto } = require('./config');
const { ejecutar, entornoConRuta, recortar, slug, ErrorHttp } = require('./util');
const proyectos = require('./proyectos');
const git = require('./git');
const gitlab = require('./gitlab');
const tareas = require('./tareas');
const lecciones = require('./lecciones');
const criterios = require('./criterios');
const mapa = require('./mapa');
const adjuntos = require('./adjuntos');
const diseno = require('./diseno');
const apiPdf = require('./api');
const { notificar } = require('./avisos');
const { ejecutarAgente, CONSULTAR_BD } = require('./claude');
const { elegirPhp, dirNodeLaragon } = require('./php');
const crypto = require('crypto');

class ErrorTarea extends Error {}
class Cancelado extends Error {}
// Claude no responde (sin internet, DNS, caída de la API) ni después de reintentar: la tarea se pausa y sigue sola.
class SinConexion extends Error {}
const PAUSA_CONEXION = 10 * 60 * 1000;
const MAX_PAUSAS_CONEXION = 6; // unas dos horas intentando antes de darla por fallida
// Se acabó el límite de uso de la suscripción de Claude: no es un fallo del trabajo, hay que esperar al reinicio.
class LimiteUso extends Error {
  constructor(hasta, mensaje) {
    super(mensaje);
    this.hasta = hasta;
  }
}

const activos = new Map(); // proyecto -> { id, controlador, motivo }
let deteniendo = false;
let pausaHasta = 0; // mientras dure el límite de uso no arranca ninguna tarea (todas usan la misma suscripción)
const MARGEN_REINICIO = 90 * 1000;

const ESTADOS_ACTIVOS = [...tareas.ACTIVOS, 'esperando_aprobacion', 'pausada'];

// "a las 14:20", "mañana a las 14:20" o "el 30/9/2026 a las 14:20"
function horaLocal(ms) {
  const d = new Date(ms);
  const hora = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  const hoy = new Date();
  if (d.toDateString() === hoy.toDateString()) return `a las ${hora}`;
  if (d.toDateString() === new Date(hoy.getTime() + 86400000).toDateString()) return `mañana a las ${hora}`;
  return `el ${d.toLocaleDateString('es')} a las ${hora}`;
}
const ocupado = (proyecto) => activos.has(proyecto);
const tareaActiva = (proyecto) => (activos.has(proyecto) ? activos.get(proyecto).id : null);
const ahora = () => new Date().toISOString();
const urlLocal = (proyecto) => `http://${proyecto.toLowerCase()}.test`;
const urlPanel = (t) => `http://localhost:${config.puerto}/#${encodeURIComponent(t.proyecto)}/tareas/${t.id}`;
const referencia = (t) => (t.issue.iid ? `#${t.issue.iid}` : 'manual');
// Explicación breve del commit: la que propuso el análisis (estilo del equipo) o, si no hay, el título del issue.
// A veces el agente la escribe con el prefijo ("Issue | #12 | ..."): se quita para que no quede repetido.
function explicacionBreve(t) {
  const prefijos = [config.formatoCommitIssue, config.formatoCommitPeticion].map(prefijoDeFormato).filter(Boolean);
  const limpiar = (s) => {
    let r = String(s || '').replace(/\s+/g, ' ').trim();
    for (const re of prefijos) r = r.replace(re, '');
    return r
      .replace(/^(issue\s*\|\s*[^|]*\|\s*)+/i, '')
      .replace(/^((feature|fix)\s*\|\s*)+/i, '')
      .replace(/^#?\d+\s*[|:–-]\s*/, '')
      .replace(/[.\s]+$/, '');
  };
  return (limpiar(t.plan && t.plan.titulo_commit) || limpiar(t.issue.titulo) || t.issue.titulo).slice(0, 120);
}
// Lo que va antes de {texto} en un formato, como expresión: "Issue | #{numero} | " -> /^Issue \| #\d+ \| /i
function prefijoDeFormato(formato) {
  const antes = String(formato || '').split('{texto}')[0];
  if (!antes.trim()) return null;
  const re = antes.replace(/\s+/g, ' ').trim().replace(/[.*+?^$()|[\]\\]/g, '\\$&')
    .replace(/\\?\{numero\\?\}/g, '\\d+').replace(/\\?\{tipo\\?\}/g, '(feature|fix)').replace(/ /g, '\\s*');
  return new RegExp(`^(${re}\\s*)+`, 'i');
}
// Formato de los commits (FORMATO_COMMIT_ISSUE y FORMATO_COMMIT_PETICION en .env). Por defecto
// "Issue | #123 | explicación breve" para issues de GitLab y "Feature | ..." o "Fix | ..." para una petición
// propia (y "| detalle" en los commits de trabajo).
const PREFIJO_PETICION = { feature: 'Feature', fix: 'Fix' };
const tipoPeticion = (t) => (PREFIJO_PETICION[t.issue.tipoCommit] ? t.issue.tipoCommit
  : (t.plan && PREFIJO_PETICION[t.plan.tipo_commit] ? t.plan.tipo_commit : 'feature'));
const aplicarFormato = (formato, valores) => String(formato).replace(/\{(numero|tipo|texto)\}/g, (_, clave) => valores[clave] || '').trim();
const asuntoIssue = (t) => (t.issue.iid
  ? aplicarFormato(config.formatoCommitIssue, { numero: t.issue.iid, texto: explicacionBreve(t) })
  : aplicarFormato(config.formatoCommitPeticion, { tipo: PREFIJO_PETICION[tipoPeticion(t)], texto: explicacionBreve(t) }));
const mensajeCommit = (t, detalle) => `${asuntoIssue(t)} | ${detalle}`;
const nombreEtapa = (id) => (tareas.ETAPAS.find((e) => e.id === id) || { nombre: id }).nombre;

// ---------- Esquemas de salida de cada agente ----------

const lista = (items, extra = {}) => ({ type: 'array', items, ...extra });
const texto = { type: 'string' };
const ESQUEMAS = {
  investigar: {
    type: 'object',
    properties: {
      resumen: texto,
      interpretacion: texto,
      existente: lista({
        type: 'object',
        properties: {
          que: texto,
          donde: texto,
          relacion: { type: 'string', enum: ['es_lo_que_se_pide', 'se_puede_extender', 'relacionado', 'no_sirve'] },
          nota: texto,
        },
        required: ['que', 'donde', 'relacion', 'nota'],
      }),
      tipo_de_cambio: { type: 'string', enum: ['modificar_existente', 'extender_existente', 'crear_nuevo', 'mixto'] },
      terminos: lista({ type: 'object', properties: { cliente: texto, sistema: texto }, required: ['cliente', 'sistema'] }, { maxItems: 5 }),
      busquedas: texto,
      archivos: lista({ type: 'object', properties: { ruta: texto, motivo: texto }, required: ['ruta', 'motivo'] }),
      notas: texto,
      dudas: lista(texto),
      bloqueante: { type: 'boolean' },
      motivo_bloqueo: texto,
      rama_base_sugerida: texto,
    },
    required: ['resumen', 'interpretacion', 'existente', 'tipo_de_cambio', 'busquedas', 'archivos', 'notas', 'dudas', 'bloqueante'],
  },
  planificar: {
    type: 'object',
    properties: {
      resumen: texto,
      titulo_commit: texto,
      tipo_commit: { type: 'string', enum: ['feature', 'fix'] },
      enfoque: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: ['modificar_existente', 'extender_existente', 'crear_nuevo', 'mixto'] },
          explicacion: texto,
          reutiliza: lista(texto),
          nuevos: lista({ type: 'object', properties: { que: texto, por_que: texto }, required: ['que', 'por_que'] }),
        },
        required: ['tipo', 'explicacion', 'reutiliza', 'nuevos'],
      },
      pasos: lista({
        type: 'object',
        properties: { titulo: texto, descripcion: texto, archivos: lista(texto) },
        required: ['titulo', 'descripcion', 'archivos'],
      }, { minItems: 1, maxItems: 8 }),
      criterios: lista({
        type: 'object',
        properties: {
          descripcion: texto,
          tipo: { type: 'string', enum: ['automatica', 'manual'] },
          accion: { type: 'string', enum: ['existe', 'contiene', 'no_contiene', 'comando', 'ninguna'] },
          archivo: texto,
          texto,
          comando: texto,
          esperado: texto,
          como_verificar: texto,
        },
        required: ['descripcion', 'tipo', 'accion', 'como_verificar'],
      }, { minItems: 1 }),
      riesgos: lista(texto),
    },
    required: ['resumen', 'titulo_commit', 'tipo_commit', 'enfoque', 'pasos', 'criterios', 'riesgos'],
  },
  implementar: {
    type: 'object',
    properties: { resumen: texto, archivos: lista(texto), notas: texto, eliminar: lista(texto) },
    required: ['resumen', 'archivos'],
  },
  corregir: {
    type: 'object',
    properties: {
      resumen: texto,
      corregidos: lista(texto),
      no_corregidos: lista({ type: 'object', properties: { problema: texto, motivo: texto }, required: ['problema', 'motivo'] }),
      eliminar: lista(texto),
    },
    required: ['resumen', 'corregidos', 'no_corregidos'],
  },
  revisar: {
    type: 'object',
    properties: {
      resumen: texto,
      problemas: lista({
        type: 'object',
        properties: {
          gravedad: { type: 'string', enum: ['alta', 'media', 'baja'] },
          archivo: texto, linea: { type: 'integer' }, descripcion: texto, sugerencia: texto,
        },
        required: ['gravedad', 'archivo', 'descripcion'],
      }),
    },
    required: ['resumen', 'problemas'],
  },
  verificar: {
    type: 'object',
    properties: {
      resumen: texto,
      criterios: lista({ type: 'object', properties: { descripcion: texto, cumple: { type: 'boolean' }, evidencia: texto }, required: ['descripcion', 'cumple', 'evidencia'] }),
    },
    required: ['resumen', 'criterios'],
  },
  guia: { type: 'object', properties: { guia: texto }, required: ['guia'] },
  comentarios: {
    type: 'object',
    properties: {
      resumen: texto,
      respuestas: lista({
        type: 'object',
        properties: { id: texto, accion: { type: 'string', enum: ['aplicado', 'no_aplicado', 'pregunta'] }, respuesta: texto },
        required: ['id', 'accion', 'respuesta'],
      }),
      eliminar: lista(texto),
    },
    required: ['resumen', 'respuestas'],
  },
  lecciones: {
    type: 'object',
    properties: {
      lecciones: lista({ type: 'object', properties: { regla: texto, motivo: texto }, required: ['regla', 'motivo'] }, { maxItems: 5 }),
    },
    required: ['lecciones'],
  },
};

// Modo rápido: un solo agente investiga y planifica, y otro implementa el plan completo.
ESQUEMAS.analizar = {
  type: 'object',
  properties: { ...ESQUEMAS.investigar.properties, plan: ESQUEMAS.planificar },
  required: [...ESQUEMAS.investigar.required, 'plan'],
};
ESQUEMAS.implementarTodo = {
  type: 'object',
  properties: {
    resumen: texto,
    pasos: lista({ type: 'object', properties: { numero: { type: 'integer' }, hecho: { type: 'boolean' }, resumen: texto }, required: ['numero', 'hecho', 'resumen'] }),
    archivos: lista(texto),
    notas: texto,
    eliminar: lista(texto),
  },
  required: ['resumen', 'pasos', 'archivos'],
};

// ---------- Prompts ----------

// Se leen en cada uso para poder mejorarlos sin reiniciar el panel.
function plantilla(nombre, valores = {}) {
  const contenido = fs.readFileSync(path.join(config.raiz, 'prompts', `${nombre}.md`), 'utf8');
  return contenido.replace(/\{\{(\w+)\}\}/g, (_, clave) => (valores[clave] != null ? String(valores[clave]) : ''));
}

function contextoTarea(t, ctx, modo) {
  const i = t.issue;
  const lineas = [
    '## Proyecto',
    `- Nombre: ${t.proyecto} (${ctx.proyecto.tipos.join(', ') || 'tipo no detectado'})`,
    `- Carpeta: ${ctx.proyecto.dir}`,
    ctx.php ? `- PHP: ${ctx.php.version}${ctx.php.restriccion ? ` (composer.json pide ${ctx.php.restriccion})` : ''}. El comando \`php\` ya apunta a esa versión.` : null,
    `- Rama base: ${t.ramaBase}`,
  ];
  if (ctx.cfg.compilar) {
    lineas.push(`- Front: el panel compila (\`${ctx.cfg.compilar}\`) después de tus cambios y lo incluye en el commit. No intentes compilar ni le pidas al usuario que lo haga.`);
  }
  if (ctx.cfg.instrucciones) lineas.push('', '## Instrucciones del proyecto', ctx.cfg.instrucciones);
  const activas = lecciones.activas(t.proyecto);
  if (activas.length) {
    lineas.push('', '## Lecciones de este proyecto (aprendidas en tareas anteriores; síguelas)', ...activas.map((l) => `- ${l.regla}`));
  }
  if (ctx.relacionados.length) {
    lineas.push('', '## Repos relacionados (solo lectura)', ...ctx.relacionados.map((r) => `- ${r.nombre}: ${r.dir}`));
    lineas.push(modo === 'lectura'
      ? 'Puedes leerlos para entender cómo se conectan con este proyecto, pero no los modifiques.'
      : 'Tú no tienes acceso a ellos; lo que importa de esos repos ya está en el plan.');
  }
  if (ctx.api && ctx.api.repo) lineas.push('', textoApi(t, ctx, modo));
  lineas.push('', i.iid ? `## Issue #${i.iid}: ${i.titulo}` : `## Petición del usuario (sin issue de GitLab): ${i.titulo}`, i.descripcion || '(sin descripción)');
  if (i.comentarios && i.comentarios.length) {
    lineas.push('', '### Comentarios del issue');
    for (const c of i.comentarios) lineas.push(`- **${c.autor}** (${String(c.fecha).slice(0, 10)}): ${c.texto}`);
  }
  if ((t.imagenesIssue || []).length) {
    lineas.push('', `### Imágenes del pedido (${t.imagenesIssue.length}, van adjuntas a este mensaje)`,
      'Son la referencia del cliente: lo que se implemente debe coincidir con ellas (columnas, textos, orden, totales, diseño). Si algo de la imagen no se puede hacer en este sistema, dilo.',
      ...t.imagenesIssue.map((img) => `- ${img.nombre}`));
  }
  // Lo que el desarrollador agregó al elegir el issue: sabe más que el texto del cliente.
  if (i.notaUsuario || (t.imagenesNota || []).length) {
    lineas.push('', '### Información adicional del desarrollador',
      'La agregó quien te asignó el issue, que conoce el sistema y al cliente. Si difiere de lo que dice el issue, manda esto.',
      i.notaUsuario || '(sin texto)');
    if ((t.imagenesNota || []).length) lineas.push(`(Adjuntó ${t.imagenesNota.length} captura(s); van al final de este mensaje.)`);
  }
  // Lo que el usuario pidió al probar la rama manda sobre el plan: nadie debe revertirlo.
  const pedidos = t.comentarios.filter((c) => c.estado === 'aplicado');
  if (pedidos.length) {
    lineas.push('', '## Cambios que pidió el usuario al probar la rama',
      'Son requisitos con prioridad sobre el plan y sus criterios. No los reportes como problema ni los reviertas, aunque contradigan el plan.',
      ...pedidos.map((c) => `- ${c.texto}`));
  }
  // Cómo se ven y se comportan las pantallas de este proyecto: todo lo visual nuevo debe seguirla.
  const guiaDiseno = diseno.paraAgentes(t.proyecto);
  if (guiaDiseno) {
    lineas.push('', '## Guía de diseño del proyecto',
      'Todo lo visual que crees o cambies (pantallas, filtros, tablas, botones, diálogos, PDF, Excel, textos) debe seguirla y verse igual que las pantallas existentes. Parte de la pantalla de referencia más parecida.',
      guiaDiseno);
  }
  return lineas.filter((l) => l !== null).join('\n');
}

// El proyecto manda los documentos al API y el API arma los PDF: un cambio de PDF se hace en el API.
function textoApi(t, ctx, modo) {
  const { repo, local } = ctx.api;
  const lineas = [
    `## API que genera los PDF (${repo.nombre}${local ? ` y ${local.nombre}` : ''})`,
    'Este proyecto envía los documentos al API y el API genera los PDF que se muestran aquí. Solo si lo que se pide toca un PDF, una plantilla (`resources/views/pdfs/...`) o algo que calcula el API, el cambio va en el API. Si no, no lo toques.',
    `- ${repo.nombre} (${repo.dir}): el API que se sube al repositorio.`,
  ];
  if (local) lineas.push(`- ${local.nombre} (${local.dir}): copia del API con la que este proyecto se prueba en local. Sus archivos pueden diferir de ${repo.nombre}.`);
  lineas.push(`Para leerlos usa Read, Grep y Glob con la ruta completa. En la terminal, git del API solo así: \`${apiPdf.comandoGit(repo.dir)} log|diff|show|status ...\`${local ? ` (o \`${apiPdf.comandoGit(local.dir)} ...\`)` : ''}; \`cd\` a esas carpetas no está permitido.`);
  if (modo === 'lectura') {
    lineas.push(`Puedes leer ambos. Si el cambio va en el API, nombra sus archivos en el plan con la carpeta delante (por ejemplo \`${repo.nombre}/resources/views/pdfs/invoice/template1.blade.php\`): solo así se habilita editarlo.`);
  } else if (ctx.api.escritura) {
    lineas.push(`Edita el archivo en ${repo.nombre}${local ? ` y aplica exactamente el mismo cambio en ${local.nombre} para poder probarlo (si su versión del archivo es distinta, adapta el cambio sin tocar nada más)` : ''}. Usa rutas completas. Ambos pueden tener cambios sin commitear del usuario: trabaja encima, no los reviertas. No hagas commits ni cambies de rama allí: el commit del API lo hace el usuario.`);
  } else {
    lineas.push(`En esta ejecución no puedes editar el API (${ctx.api.motivo || 'no está disponible'}). Si hace falta cambiarlo, dilo en tus notas.`);
  }
  return lineas.join('\n');
}

// Imágenes que ve cada agente: las del issue y, en un ajuste, las que adjuntaste en esa ronda.
function imagenesDelAgente(t, tipo) {
  if (['lecciones', 'guia', 'verificar'].includes(tipo)) return { imagenes: [], omitidas: [] };
  const lista = [
    ...(t.imagenesIssue || []).map((img) => ({ archivo: img.archivo, etiqueta: `imagen del issue (${img.nombre})` })),
    ...(t.imagenesNota || []).map((img) => ({ archivo: img.archivo, etiqueta: `captura que agregó el desarrollador al elegir el issue (${img.nombre})` })),
  ];
  if (tipo === 'preguntar') {
    // Las de la pregunta que se está respondiendo (las anteriores ya están en la conversación).
    for (const p of t.preguntas.filter((x) => x.estado === 'pensando')) {
      (p.imagenes || []).forEach((archivo, n) => lista.push({ archivo, etiqueta: `captura que adjuntó el usuario con su pregunta (${n + 1} de ${p.imagenes.length})` }));
    }
    return adjuntos.paraAgente(t.id, lista);
  }
  const deAjustes = t.comentarios.filter((c) => (c.imagenes || []).length && (tipo === 'comentarios'
    ? c.estado === 'pendiente'
    : t.fase === 'comentarios' && c.ronda === t.rondasComentarios));
  for (const c of deAjustes) {
    c.imagenes.forEach((archivo, n) => lista.push({ archivo, etiqueta: `captura que adjuntó el usuario en el ajuste ${c.id} (${n + 1} de ${c.imagenes.length})` }));
  }
  return adjuntos.paraAgente(t.id, lista);
}

// Descarga una sola vez las imágenes del issue (capturas del cliente) para que los agentes las vean.
async function asegurarImagenesIssue(t, ctx) {
  if (Array.isArray(t.imagenesIssue)) return;
  t.imagenesIssue = [];
  const subidas = t.origen === 'gitlab' && ctx.proyecto.remoto ? adjuntos.subidasDelIssue(t.issue) : [];
  for (const [n, s] of subidas.entries()) {
    try {
      const buf = await gitlab.descargarSubida(ctx.proyecto.remoto, s.secreto, s.nombre);
      const archivo = adjuntos.guardar(t.id, `issue-${n + 1}`, buf);
      t.imagenesIssue.push({ archivo, nombre: adjuntos.decodificar(s.nombre), url: s.url });
    } catch (e) {
      avisar(t, `No se pudo descargar la imagen "${adjuntos.decodificar(s.nombre)}" del issue (${e.message}); los agentes no la verán.`);
    }
  }
  if (t.imagenesIssue.length) {
    tareas.registrar(t.id, t.etapaActual || (t.fase === 'comentarios' ? 'comentarios' : 'investigar'), 'info', `${t.imagenesIssue.length} imagen(es) del issue descargada(s): los agentes las ven.`);
  }
  tareas.guardar(t);
}

function describirVerificacion(c) {
  if (c.tipo !== 'automatica') return `manual: ${c.como_verificar}`;
  switch (c.accion) {
    case 'existe': return `automática: existe ${c.archivo}`;
    case 'contiene': return `automática: ${c.archivo} contiene "${c.texto}"`;
    case 'no_contiene': return `automática: ${c.archivo} no contiene "${c.texto}"`;
    case 'comando': return `automática: \`${c.comando}\`${c.esperado ? ` debe mostrar "${c.esperado}"` : ' debe terminar sin error'}`;
    default: return `automática: ${c.accion}`;
  }
}

function criteriosMarkdown(listaCriterios) {
  return listaCriterios.map((c, i) => `${i + 1}. ${c.descripcion}\n   Verificación ${describirVerificacion(c)}`).join('\n') || '(ninguno)';
}

const NOMBRE_ENFOQUE = {
  modificar_existente: 'modificar lo que ya existe',
  extender_existente: 'extender lo que ya existe',
  crear_nuevo: 'crear algo nuevo',
  mixto: 'extender lo existente y crear algo nuevo',
};
const NOMBRE_RELACION = {
  es_lo_que_se_pide: 'ya es lo que se pide: hay que modificarlo',
  se_puede_extender: 'se puede extender para esto',
  relacionado: 'relacionado (ejemplo o fuente de datos)',
  no_sirve: 'no sirve para esto',
};

function enfoqueMarkdown(enfoque) {
  if (!enfoque) return '';
  const lineas = [`**Enfoque: ${NOMBRE_ENFOQUE[enfoque.tipo] || enfoque.tipo}.** ${enfoque.explicacion}`];
  if (enfoque.reutiliza.length) lineas.push(`Reutiliza o modifica: ${enfoque.reutiliza.join('; ')}`);
  if (enfoque.nuevos.length) lineas.push(`Crea nuevo: ${enfoque.nuevos.map((n) => `${n.que} (porque ${n.por_que})`).join('; ')}`);
  return lineas.join('\n');
}

function planMarkdown(plan) {
  if (!plan) return '';
  const pasos = plan.pasos.map((p, i) =>
    `${i + 1}. **${p.titulo}**\n   ${p.descripcion.replace(/\n/g, '\n   ')}\n   Archivos: ${p.archivos.join(', ') || '(no indicados)'}`);
  const partes = [plan.resumen, ''];
  if (plan.enfoque) partes.push(enfoqueMarkdown(plan.enfoque), '');
  return [...partes, ...pasos, '', '### Criterios de aceptación', criteriosMarkdown(plan.criterios)].join('\n');
}

function investigacionMarkdown(inv) {
  const partes = [`**Resumen:** ${inv.resumen}`];
  if (inv.interpretacion) partes.push('', `**Qué pide, en términos del sistema:** ${inv.interpretacion}`);
  if (inv.tipo_de_cambio) partes.push(`**Tipo de cambio que sugiere la investigación:** ${NOMBRE_ENFOQUE[inv.tipo_de_cambio] || inv.tipo_de_cambio}`);
  if ((inv.existente || []).length) {
    partes.push('', '**Lo que ya existe y se relaciona con el pedido:**',
      ...inv.existente.map((e) => `- ${e.que} — ${NOMBRE_RELACION[e.relacion] || e.relacion}. Dónde: ${e.donde}. ${e.nota}`));
  }
  if ((inv.terminos || []).length) {
    partes.push('', '**Palabras del cliente → nombres en el sistema:**', ...inv.terminos.map((x) => `- «${x.cliente}» = ${x.sistema}`));
  }
  partes.push('', '**Archivos relevantes:**', ...inv.archivos.map((a) => `- ${a.ruta}: ${a.motivo}`), '', inv.notas);
  if (inv.dudas.length) partes.push('', '**Dudas:**', ...inv.dudas.map((d) => `- ${d}`));
  return partes.join('\n');
}

// Archivos que el plan va a crear (no existen hoy en la rama base) y de qué tipo son.
function archivosNuevosDelPlan(plan, cwd) {
  const rutas = [...new Set(plan.pasos.flatMap((p) => p.archivos).map((a) => String(a).trim().replace(/\\/g, '/').replace(/^\.\//, '')))];
  return rutas
    // Los archivos del API se nombran con su carpeta (<carpeta-del-api>/...) o con la ruta completa.
    .filter((ruta) => ruta && !fs.existsSync(path.resolve(cwd, ruta)) && !fs.existsSync(path.join(path.dirname(cwd), ruta)))
    .map((ruta) => {
      let tipo = 'otro';
      if (/\.vue$|\.blade\.php$|[\\/]views?[\\/].*\.(php|xml)$/i.test(ruta)) tipo = 'pantalla';
      else if (/Controller\.php$/i.test(ruta)) tipo = 'controlador';
      else if (/[\\/]migrations[\\/]/i.test(ruta)) tipo = 'migracion';
      return { ruta, tipo };
    });
}

// Avisos para el usuario cuando lo que propone el plan no cuadra con lo que ya existe.
function alertasDeEnfoque(inv, plan) {
  const alertas = [];
  const tipo = plan.enfoque ? plan.enfoque.tipo : null;
  const aprovechables = ((inv && inv.existente) || []).filter((e) => ['es_lo_que_se_pide', 'se_puede_extender'].includes(e.relacion));
  const pantallasNuevas = (plan.archivosNuevos || []).filter((a) => a.tipo === 'pantalla' || a.tipo === 'controlador');
  if (['crear_nuevo', 'mixto'].includes(tipo) && aprovechables.length) {
    alertas.push(`Ya existe ${aprovechables.map((e) => `«${e.que}»`).join(', ')}, y la investigación dice que ${aprovechables.length === 1 ? 'sirve' : 'sirven'} para esto, pero el plan crea algo nuevo. Si prefieres que se agregue a lo existente, pídelo en "Pedir cambios al plan".`);
  }
  if (['modificar_existente', 'extender_existente'].includes(tipo) && pantallasNuevas.length) {
    alertas.push(`El plan dice que extiende lo existente, pero crea ${pantallasNuevas.map((a) => a.ruta).join(', ')}. Revisa si de verdad hace falta.`);
  }
  if (inv && inv.tipo_de_cambio && tipo && inv.tipo_de_cambio !== tipo) {
    alertas.push(`La investigación sugería «${NOMBRE_ENFOQUE[inv.tipo_de_cambio]}» y el plan eligió «${NOMBRE_ENFOQUE[tipo]}».`);
  }
  return alertas;
}

function textoMapa(ctx, completo) {
  if (!ctx.mapa || !ctx.mapa.resumen) {
    return '(No se pudo generar el mapa de pantallas de este proyecto: ubica lo que ya existe buscando en rutas, controladores y vistas.)';
  }
  const archivos = `Mapa completo: ${path.join(ctx.mapa.dir, 'mapa.md')}. Todas las rutas con nombre (nombre | método uri | controlador | archivo): ${path.join(ctx.mapa.dir, 'rutas.txt')}. Búscalos con Grep.`;
  return completo ? `${ctx.mapa.resumen}\n\n${archivos}` : archivos;
}

// ---------- Ayudantes de ejecución ----------

function prepararContexto(t) {
  const proyecto = proyectos.obtener(t.proyecto);
  const cfg = configProyecto(t.proyecto);
  const php = elegirPhp(proyecto.dir, cfg.php);
  const valido = php && !php.error ? php : null;
  const todos = proyectos.listar();
  const pedidos = Array.isArray(cfg.relacionados) ? cfg.relacionados : [];
  const relacionados = pedidos
    .map((nombre) => todos.find((p) => p.nombre === nombre && p.nombre !== proyecto.nombre))
    .filter(Boolean)
    .map((p) => ({ nombre: p.nombre, dir: p.dir }));
  const faltantes = pedidos.filter((n) => !relacionados.some((r) => r.nombre === n));
  const api = apiPdf.resolver(cfg);
  if (api) faltantes.push(...api.faltantes);
  let mapaProyecto = null;
  try {
    mapaProyecto = mapa.generar(proyecto);
  } catch (e) {
    console.error(`No se pudo generar el mapa de ${proyecto.nombre}: ${e.message}`);
  }
  return {
    proyecto,
    cfg,
    cwd: proyecto.dir,
    mapa: mapaProyecto,
    php: valido,
    avisos: [
      php && php.error ? php.error : null,
      faltantes.length ? `No encontré estos repos relacionados en ${config.www}: ${faltantes.join(', ')}.` : null,
    ].filter(Boolean),
    relacionados,
    api: api && api.repo ? api : null,
    // El agente, las pruebas, las verificaciones y la compilación ven primero el PHP que corresponde al
    // proyecto y el Node que tiene activo Laragon.
    // PANEL_PROYECTO_DIR: la herramienta de consultas a la base usa los datos de conexión de este proyecto.
    env: { ...entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), valido ? valido.dir : null), PANEL_PROYECTO_DIR: proyecto.dir, PANEL_LARAGON_DIR: config.laragon },
    permitidasExtra: [...(cfg.pruebas ? [`Bash(${cfg.pruebas}:*)`] : []), ...apiPdf.permitidas(api && api.repo ? api : null)],
  };
}

function avisar(t, mensaje) {
  if (!t.avisos.includes(mensaje)) t.avisos.push(mensaje);
  tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', mensaje);
  tareas.guardar(t);
}

async function etapa(t, id, fn) {
  const previo = t.etapas[id] || {};
  t.etapaActual = id;
  t.etapas[id] = { ...previo, estado: 'en_curso', inicio: previo.inicio || ahora() };
  tareas.guardar(t);
  tareas.registrar(t.id, id, 'etapa', nombreEtapa(id));
  try {
    const resultado = await fn();
    t.etapas[id].estado = 'ok';
    t.etapas[id].fin = ahora();
    tareas.guardar(t);
    return resultado;
  } catch (e) {
    t.etapas[id].estado = e instanceof Cancelado ? 'cancelada' : (e instanceof LimiteUso || e instanceof SinConexion) ? 'pausada' : 'error';
    t.etapas[id].fin = ahora();
    tareas.guardar(t);
    throw e;
  }
}

// "cd "C:\...\proyecto" && php -r "echo 1;"" -> "php -r"; una lectura fuera del proyecto -> "Read fuera del proyecto".
function normalizarIntento(d) {
  const entrada = d.tool_input || {};
  if (!entrada.command) return d.tool_name ? `${d.tool_name} fuera del proyecto` : null;
  const comando = String(entrada.command).trim().replace(/^cd\s+("[^"]*"|\S+)\s*&&\s*/i, '');
  const [programa, opcion] = comando.split(/\s+/);
  return opcion && opcion.startsWith('-') ? `${programa} ${opcion}` : String(programa || comando).slice(0, 60);
}

// Lo que el agente puede usar, dicho de antemano: cada intento bloqueado le cuesta un turno (tiempo y tokens).
// Base de datos del proyecto según su .env (DB_DATABASE), para decírsela al agente.
function baseDelProyecto(dir) {
  try {
    const m = fs.readFileSync(path.join(dir, '.env'), 'utf8').match(/^\s*DB_DATABASE\s*=\s*["']?([^"'\r\n]+)/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function textoHerramientas(ctx) {
  const codigo = config.permitirCodigo
    ? 'Para comprobar un cálculo o una sintaxis puedes usar `php -r` o `node -e` (solo para leer y calcular; nunca para escribir en la base de datos ni en archivos).'
    : 'No puedes ejecutar código (`php -r`, `node -e`, scripts, `php artisan tinker`) ni borrar archivos: no lo intentes.';
  const base = ctx && ctx.cwd ? baseDelProyecto(ctx.cwd) : null;
  const bd = config.bdLectura
    ? `Para ver datos reales (por ejemplo, un registro que el usuario creó al probar) consulta la base de datos con \`${CONSULTAR_BD} "SELECT ..."\` (en la base del proyecto${base ? `, \`${base}\`` : ''}) o \`${CONSULTAR_BD} <base> "SELECT ..."\` (otra base; en los sistemas multiempresa cada empresa suele tener la suya); sin argumentos lista las bases. Acepta SELECT, SHOW, DESCRIBE y EXPLAIN, máximo 200 filas. **Es solo para leer: nunca modifiques ni borres datos** (la sesión es de solo lectura y cualquier otra instrucción se rechaza). No uses \`mysql\` directo.`
    : 'No tienes acceso a la base de datos: guíate por las migraciones y los modelos.';
  return `Herramientas: para leer y buscar usa Read, Grep y Glob; en la terminal también tienes \`git log/diff/show/status\`, \`grep\`, \`cat\`, \`sed -n\`, \`head\`, \`tail\`, \`ls\`, \`wc\` y \`php -l\`. ${bd} ${codigo} Cada intento bloqueado es un turno perdido.`;
}

// Tarea chica: hasta 2 pasos y 4 archivos. Ahí implementar, corregir y ajustar no necesitan esfuerzo alto.
const TIPOS_SEGUN_TAMANO = ['implementar', 'corregir', 'comentarios'];
function tareaChica(t) {
  if (!t.plan) return false;
  const archivos = new Set(t.plan.pasos.flatMap((p) => p.archivos || []));
  return t.plan.pasos.length <= 2 && archivos.size <= 4;
}
function esfuerzoDe(t, tipo) {
  if (config.esfuerzoSegunTamano && !config.esfuerzoFijo[tipo] && TIPOS_SEGUN_TAMANO.includes(tipo) && tareaChica(t)) return 'medium';
  return config.esfuerzos[tipo] || undefined;
}
// La conversación del análisis ya no existe (por ejemplo, se limpiaron las sesiones de Claude Code).
const SIN_SESION = /No conversation found|session.{0,40}(not found|no existe)|could not (find|resume)/i;

// guardarSesion: la conversación se guarda para que otro agente la continúe; su id queda en t[guardarSesion]
//   (true = 't.sesionAnalisis').
// continuar: id de una conversación guardada que este agente continúa en vez de empezar de cero.
// seguir: al continuar, lo nuevo también se guarda (la conversación de preguntas crece pregunta a pregunta).
async function agente(t, ctx, idEtapa, { plantillaNombre, valores = {}, modo = 'lectura', esquema, senal, guardarSesion = false, continuar = null, seguir = false }) {
  const claveSesion = guardarSesion === true ? 'sesionAnalisis' : guardarSesion;
  const prompt = plantilla(plantillaNombre, {
    contexto: contextoTarea(t, ctx, modo),
    reglas: plantilla('_reglas', { herramientas: textoHerramientas(ctx) }),
    base: t.ramaBase,
    rama: t.rama,
    mapa: textoMapa(ctx, true),
    mapa_archivos: textoMapa(ctx, false),
    ...valores,
  });
  // Tipo de agente para modelo, esfuerzo, costo y tiempo ("implementar_todo" cuenta como "implementar").
  const tipo = plantillaNombre === 'implementar_todo' ? 'implementar' : plantillaNombre;
  const { imagenes, omitidas } = imagenesDelAgente(t, tipo);
  for (const o of omitidas) avisar(t, `No se envió a la IA la ${o}: pesa más de lo que acepta Claude. Adjúntala más pequeña.`);
  // Un agente que edita también puede editar el API si esta tarea lo necesita: se anota lo que cambie.
  const editaApi = modo === 'escritura' && ctx.api && ctx.api.escritura;
  const fotosApi = editaApi ? await apiPdf.fotos(ctx) : null;
  let r;
  let continuarId = continuar;
  // Un corte de conexión o una sobrecarga de la API no es un fallo del trabajo: se reintenta solo. Lo que el
  // agente ya editó sigue en la carpeta y el siguiente intento lo completa.
  for (let intento = 0; ; intento++) {
    const inicio = Date.now();
    const nuevaSesion = claveSesion && !continuarId ? crypto.randomUUID() : null;
    r = await ejecutarAgente({
      cwd: ctx.cwd,
      prompt: intento ? `${prompt}\n\n${NOTA_REINTENTO}` : prompt,
      modo,
      esquema,
      imagenes,
      sesion: continuarId ? { id: continuarId, reanudar: true, seguir } : (nuevaSesion ? { id: nuevaSesion } : undefined),
      modelo: config.modelos[tipo] || undefined,
      esfuerzo: esfuerzoDe(t, tipo),
      permitidasExtra: ctx.permitidasExtra,
      // Los agentes de solo lectura pueden consultar los repos relacionados, el API y el mapa del sistema.
      carpetasLectura: [...ctx.relacionados.map((x) => x.dir), ...apiPdf.carpetas(ctx.api), ...(ctx.mapa ? [ctx.mapa.dir] : [])],
      carpetasEscritura: editaApi ? apiPdf.carpetas(ctx.api) : [],
      env: ctx.env,
      senal,
      alEvento: (ev) => {
        // El aviso de "queda poco límite" llega en cada llamada: se registra una vez por ventana de uso.
        if (ev.tipo === 'limite') {
          const clave = String(ev.hasta || 'sin-hora');
          if (t.avisoLimite === clave) return;
          t.avisoLimite = clave;
          tareas.registrar(t.id, idEtapa, 'aviso', `${ev.texto}${ev.hasta ? `; se reinicia ${horaLocal(ev.hasta)}` : ''}.`);
          return;
        }
        tareas.registrar(t.id, idEtapa, ev.tipo, ev.texto);
      },
    });
    t.costoUsd = Math.round((t.costoUsd + (r.costo || 0)) * 10000) / 10000;
    // Costo y tiempo por tipo de agente, para ver dónde se van los tokens y los minutos.
    t.costoEtapas[tipo] = Math.round(((t.costoEtapas[tipo] || 0) + (r.costo || 0)) * 10000) / 10000;
    t.tiempoEtapas[tipo] = (t.tiempoEtapas[tipo] || 0) + Math.round((Date.now() - inicio) / 1000);
    // Tokens por agente: cuánto se va en leer (código, prompt) y cuánto en escribir (código, razonamiento, respuestas).
    if (r.uso) {
      const acumulado = t.tokensEtapas[tipo] || { entrada: 0, cacheEscritura: 0, cacheLectura: 0, salida: 0 };
      for (const clave of Object.keys(acumulado)) acumulado[clave] += r.uso[clave] || 0;
      t.tokensEtapas[tipo] = acumulado;
    }
    // Lo que los permisos bloquearon sirve después para proponer lecciones (agrupado: "php -r", "Read").
    for (const d of r.denegaciones || []) {
      const intentado = normalizarIntento(d);
      if (intentado && !t.denegaciones.includes(intentado) && t.denegaciones.length < 30) t.denegaciones.push(intentado);
    }
    if (r.ok) t.pausasConexion = 0;
    if (r.ok && nuevaSesion) t[claveSesion] = nuevaSesion;
    tareas.guardar(t);
    if (!r.ok && continuarId && !r.cancelado && !r.limiteUso && SIN_SESION.test(String(r.error || ''))) {
      tareas.registrar(t.id, idEtapa, 'info', 'No se pudo continuar la conversación del análisis: el agente lee el código de nuevo.');
      continuarId = null;
      intento--; // no cuenta como reintento
      continue;
    }
    if (r.ok || r.cancelado || r.limiteUso || (senal && senal.aborted)) break;
    if (!ERROR_PASAJERO.test(String(r.error || '')) || intento >= ESPERAS_REINTENTO.length) break;
    const espera = ESPERAS_REINTENTO[intento];
    tareas.registrar(t.id, idEtapa, 'aviso', `Error pasajero de Claude (${recortar(String(r.error), 160).replace(/\s+/g, ' ')}). Se reintenta solo en ${espera} s (intento ${intento + 2} de ${ESPERAS_REINTENTO.length + 1}); lo que ya hizo se conserva.`);
    await pausa(espera * 1000, senal);
  }
  if (fotosApi) {
    const c = await apiPdf.registrar(t, ctx, fotosApi);
    if (c.repo.length) tareas.registrar(t.id, idEtapa, 'info', `Cambios en ${t.api.repo.nombre} (sin commit; el commit lo haces tú): ${c.repo.join(', ')}`);
    if (c.local.length) tareas.registrar(t.id, idEtapa, 'info', `Cambios en ${t.api.local.nombre} (para probar en local): ${c.local.join(', ')}`);
    if (c.replicados.length) tareas.registrar(t.id, idEtapa, 'info', `Se copió lo mismo a ${t.api.local.nombre} (el archivo era igual en los dos): ${c.replicados.join(', ')}`);
    if (c.faltantes.length) avisar(t, `En ${t.api.local.nombre} no se aplicó el cambio de ${c.faltantes.join(', ')} (su versión es distinta). Aplícalo a mano para probar en local o pide un ajuste.`);
    tareas.guardar(t);
  }
  if (r.cancelado || (senal && senal.aborted)) throw new Cancelado('Cancelada por el usuario.');
  if (r.limiteUso) throw new LimiteUso(r.limiteUso.hasta, r.error);
  if (!r.ok && ERROR_PASAJERO.test(String(r.error || ''))) throw new SinConexion(String(r.error));
  if (!r.ok) throw new ErrorTarea(`El agente de "${nombreEtapa(idEtapa)}" falló: ${r.error}`);
  return esquema ? r.estructurado : r.texto;
}

// Errores de la API o de la conexión que se arreglan solos al rato (no del trabajo ni del límite de uso).
const ERROR_PASAJERO = /API Error|Connection (closed|error|reset|refused)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|overloaded|Internal server error|Service Unavailable|Bad Gateway|Gateway Time-?out|\b(500|502|503|504|529)\b|terminó sin resultado/i;
const ESPERAS_REINTENTO = [20, 60, 180]; // segundos entre intentos
const NOTA_REINTENTO = '**Aviso:** un intento anterior de este mismo trabajo se cortó por un error de conexión. Puede haber cambios a medias sin commitear en la carpeta: revísalos con `git status` y `git diff` y complétalos en lugar de empezar de cero.';

// Espera que se corta si cancelas la tarea.
function pausa(ms, senal) {
  return new Promise((resolve) => {
    const reloj = setTimeout(resolve, ms);
    if (senal) senal.addEventListener('abort', () => { clearTimeout(reloj); resolve(); }, { once: true });
  });
}

// Ejecuta fn con el proyecto en `rama` y luego vuelve a donde estaba.
async function enRama(cwd, rama, fn) {
  const actual = await git.ramaActual(cwd);
  if (actual === rama) return fn();
  const { cambios } = await git.estado(cwd);
  if (cambios.length) {
    throw new ErrorTarea(`Para analizar hay que pasar a la rama ${rama}, pero el proyecto tiene ${cambios.length} archivo(s) con cambios sin commitear.`);
  }
  const volverA = actual === 'HEAD' ? await git.shaActual(cwd) : actual;
  await git.cambiar(cwd, rama);
  try {
    return await fn();
  } finally {
    await git.cambiar(cwd, volverA).catch(() => {});
  }
}

// Pone el proyecto en la rama de la tarea (que ya existe) para seguir trabajando en ella.
// Archivos que genera la compilación del front (algunos proyectos los versionan).
function salidasCompilacion(ctx) {
  return ctx.cfg.salidasCompilacion || ['public/js/', 'public/css/', 'public/mix-manifest.json'];
}

// Si lo único sin commitear son archivos compilados (por ejemplo, porque compilaste para probar), se
// descartan: el panel vuelve a compilar. Cualquier otro cambio tuyo sigue bloqueando, para no perderlo.
async function limpiarCompilados(t, ctx) {
  if (!ctx.cfg.compilar) return;
  const { cambios } = await git.estado(ctx.cwd);
  if (!cambios.length) return;
  const salidas = salidasCompilacion(ctx);
  if (!cambios.every((f) => salidas.some((s) => f === s || f.startsWith(s)))) return;
  await git.descartar(ctx.cwd, cambios);
  tareas.registrar(t.id, t.etapaActual || 'preparar', 'info',
    `Se descartaron archivos compilados sin commitear (${cambios.join(', ')}): el panel vuelve a compilar.`);
}

async function entrarEnRama(t, ctx) {
  await limpiarCompilados(t, ctx);
  const { cambios, sinSeguimiento } = await git.estado(ctx.cwd);
  if (cambios.length) {
    throw new ErrorTarea(`${t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 5).join(', ')}${cambios.length > 5 ? '…' : ''}). Haz commit o stash y vuelve a intentar.`);
  }
  const actual = await git.ramaActual(ctx.cwd);
  if (actual === 'HEAD') throw new ErrorTarea('El proyecto está en un commit suelto (detached HEAD). Cambia a una rama y vuelve a intentar.');
  if (!(await git.existeRama(ctx.cwd, t.rama))) throw new ErrorTarea(`La rama ${t.rama} ya no existe.`);
  tareas.guardarPrevios(t.id, sinSeguimiento);
  t.ramaOriginal = actual;
  if (actual !== t.rama) await git.cambiar(ctx.cwd, t.rama);
  ctx.enRama = true; // desde aquí, lo que quede sin commitear en la rama es trabajo de la IA
  await entrarApi(t, ctx, t.etapaActual || 'preparar');
}

// Commit de lo que cambió desde el último commit, sin tocar los archivos que ya estaban sin seguimiento.
// Lo que cambie en el API no se commitea: eso lo haces tú.
function crearCommit(t, ctx) {
  const previos = tareas.leerPrevios(t.id);
  return async (mensaje, idEtapa) => {
    const sha = await git.confirmar(ctx.cwd, mensaje, previos);
    if (sha) {
      t.commits.push({ sha, mensaje, etapa: idEtapa, fecha: ahora() });
      tareas.registrar(t.id, idEtapa, 'commit', `${sha} ${mensaje}`);
    } else {
      tareas.registrar(t.id, idEtapa, apiPdf.tieneCambios(t) ? 'info' : 'aviso', 'No hubo cambios para commitear en el proyecto.');
    }
    tareas.guardar(t);
    return sha;
  };
}

// El API solo se puede editar si el plan lo toca, si la tarea ya lo cambió o en un ajuste que pides tú.
async function entrarApi(t, ctx, idEtapa) {
  if (!ctx.api) return;
  const permitir = t.fase === 'comentarios' || apiPdf.planTocaApi(t.plan, ctx.api) || apiPdf.tieneCambios(t);
  const motivo = apiPdf.entrar(t, ctx, permitir);
  if (motivo) {
    ctx.api.motivo = motivo;
    if (permitir) avisar(t, `${motivo}: en esta ejecución la IA solo puede leer el API.`);
    else tareas.registrar(t.id, idEtapa, 'info', `El plan no toca el API (${ctx.api.repo.nombre}): la IA no lo puede editar en esta tarea.`);
  } else {
    tareas.registrar(t.id, idEtapa, 'info', `La IA puede editar ${ctx.api.repo.nombre}${ctx.api.local ? ` y ${ctx.api.local.nombre}` : ''} (sin commits).`);
  }
  tareas.guardar(t);
}

// ---------- Etapas: análisis ----------

async function faseAnalisis(t, ctx, senal) {
  await enRama(ctx.cwd, t.ramaBase, async () => {
    // El mapa se arma sobre la rama base: es lo que existe hoy, antes de cualquier cambio.
    try {
      ctx.mapa = mapa.generar(ctx.proyecto);
      tareas.registrar(t.id, 'investigar', 'info', `Mapa del sistema: ${ctx.mapa.pantallas.length} pantallas del menú y ${ctx.mapa.totalRutas} rutas con nombre.`);
    } catch (e) {
      tareas.registrar(t.id, 'investigar', 'aviso', `No se pudo armar el mapa del sistema: ${e.message}`);
    }
    // Modo rápido: un solo agente lee el código una vez y entrega la investigación y el plan juntos.
    if (!t.investigacion && config.analisis === 'un_agente') {
      await etapa(t, 'investigar', async () => {
        const r = await agente(t, ctx, 'investigar', {
          plantillaNombre: 'analizar',
          esquema: ESQUEMAS.analizar,
          senal,
          guardarSesion: config.continuarSesion, // la implementación sigue desde aquí, sin volver a leer
          valores: { acciones_permitidas: criterios.accionesPermitidas(ctx) },
        });
        const { plan, ...investigacion } = r;
        const cambioDeBase = await adoptarRamaSugerida(t, ctx, investigacion);
        aceptarInvestigacion(t, investigacion);
        aceptarPlan(t, ctx, plan);
        if (cambioDeBase) await recalcularArchivosNuevos(t, ctx);
      });
      t.etapas.planificar = { estado: 'ok', inicio: ahora(), fin: ahora() };
      tareas.registrar(t.id, 'planificar', 'info', 'El plan se hizo junto con la investigación (un solo agente).');
      tareas.guardar(t);
      return;
    }
    if (!t.investigacion) {
      await etapa(t, 'investigar', async () => {
        const r = await agente(t, ctx, 'investigar', { plantillaNombre: 'investigar', esquema: ESQUEMAS.investigar, senal });
        await adoptarRamaSugerida(t, ctx, r);
        aceptarInvestigacion(t, r);
      });
    }
    await etapa(t, 'planificar', async () => {
      const comentario = t.comentarioPlan && t.plan
        ? `## Cambios que pidió el usuario al plan anterior\n${t.comentarioPlan}\n\n### Plan anterior\n${planMarkdown(t.plan)}`
        : '';
      const r = await agente(t, ctx, 'planificar', {
        plantillaNombre: 'planificar',
        esquema: ESQUEMAS.planificar,
        senal,
        valores: {
          investigacion: investigacionMarkdown(t.investigacion),
          comentario_plan: comentario,
          acciones_permitidas: criterios.accionesPermitidas(ctx),
        },
      });
      aceptarPlan(t, ctx, r);
    });
  });
}

// Si el análisis encontró que lo que hay que ajustar solo existe en otra rama local (por ejemplo, una rama de
// trabajo tuya que aún no está en master), la tarea pasa a partir de esa rama en vez de bloquearse o de
// rehacer el código. Solo antes de crear la rama de la IA.
async function adoptarRamaSugerida(t, ctx, inv) {
  const sugerida = String(inv.rama_base_sugerida || '').trim().replace(/^origin\//, '');
  if (!sugerida || sugerida === t.ramaBase || t.ramaCreada || sugerida.startsWith('ia/')) return false;
  if (!(await git.existeRama(ctx.cwd, sugerida))) {
    avisar(t, `El análisis sugiere partir de la rama ${sugerida}, pero no existe en tu equipo: se mantiene ${t.ramaBase}.`);
    return false;
  }
  const anterior = t.ramaBase;
  t.ramaBase = sugerida;
  inv.bloqueante = false; // la falta de código en la rama base queda resuelta
  avisar(t, `Rama base cambiada de ${anterior} a ${sugerida}: el código que hay que ajustar está ahí (lo detectó el análisis). Al fusionar, el commit irá a ${sugerida}.`);
  return true;
}

// Los archivos "nuevos" del plan se calcularon mirando la carpeta (que estaba en la rama anterior):
// con la rama base nueva se vuelven a calcular contra ella.
async function recalcularArchivosNuevos(t, ctx) {
  const nuevos = [];
  for (const a of t.plan.archivosNuevos || []) {
    if ((await git.contenidoEn(ctx.cwd, t.ramaBase, a.ruta)) === null) nuevos.push(a);
  }
  t.plan.archivosNuevos = nuevos;
  t.plan.alertas = alertasDeEnfoque(t.investigacion, t.plan);
  tareas.guardar(t);
}

function aceptarInvestigacion(t, r) {
  t.investigacion = r;
  // Las palabras del cliente que en el sistema se llaman distinto se proponen como glosario del proyecto
  // (solo con LECCIONES=si).
  if (config.lecciones) {
    const terminos = (r.terminos || []).slice(0, 3).map((x) => ({
      regla: `Glosario: cuando el cliente dice «${x.cliente}», se refiere a ${x.sistema}.`,
      motivo: `Lo encontró la investigación de ${t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo}.`,
    }));
    const agregadas = lecciones.proponer(t.proyecto, terminos, { tareaId: t.id, issue: t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo });
    t.leccionesPropuestas.push(...agregadas.map((l) => l.id));
  }
  if (r.bloqueante) {
    throw new ErrorTarea(`El issue no tiene información suficiente: ${r.motivo_bloqueo || r.dudas.join('; ')}`);
  }
}

function aceptarPlan(t, ctx, r) {
  // Coherencia: un criterio sin acción ejecutable es manual, y uno manual no tiene acción.
  for (const c of r.criterios) {
    if (c.tipo === 'automatica' && c.accion === 'ninguna') c.tipo = 'manual';
    if (c.tipo === 'manual') c.accion = 'ninguna';
  }
  // Lo nuevo se calcula mirando el disco (no se confía en lo que dice el agente) y se contrasta con lo existente.
  r.archivosNuevos = archivosNuevosDelPlan(r, ctx.cwd);
  r.alertas = alertasDeEnfoque(t.investigacion, r);
  t.plan = r;
  t.pasos = r.pasos.map(() => ({ estado: 'pendiente' }));
  for (const alerta of r.alertas) tareas.registrar(t.id, 'planificar', 'aviso', alerta);
}

// ---------- Etapas: calidad ----------

// ---------- Compilación del front (config/proyectos.json → "compilar") ----------

const ES_FUENTE_FRONT = /\.(vue|jsx?|tsx?|s[ac]ss|less|css)$/i;
const ES_ESTILO = /\.(s[ac]ss|less|css)$/i;
// Errores del entorno (falta Node o dependencias), no del código: no tiene sentido pedirle a la IA que los arregle.
const ERROR_ENTORNO_COMPILAR = /Cannot find module '(?:laravel-mix|webpack|cross-env)|ERR_OSSL|no se reconoce como un comando|is not recognized as an internal|missing script|spawn \S+ ENOENT/i;

const esSalida = (ctx, ruta) => salidasCompilacion(ctx).some((s) => ruta === s || ruta.startsWith(s));

function firmaFuentes(cwd, rutas) {
  const hash = crypto.createHash('sha1');
  for (const ruta of [...rutas].sort()) {
    hash.update(ruta);
    try { hash.update(fs.readFileSync(path.join(cwd, ruta))); } catch { hash.update('(sin archivo)'); }
  }
  return hash.digest('hex');
}

// De la salida de webpack, la parte que sirve para corregir: desde el primer error.
function erroresDeCompilacion(salida) {
  const texto = String(salida).replace(/\u001b\[[0-9;]*m/g, '');
  const i = texto.search(/ERROR in|Module build failed|SyntaxError/);
  return (i >= 0 ? texto.slice(i, i + 5000) : texto.slice(-5000)).trim();
}

// Fuentes del front que cambió la rama (lo que obliga a recompilar).
const fuentesFront = (ctx, cambiados) => cambiados.filter((f) => ES_FUENTE_FRONT.test(f.ruta) && !esSalida(ctx, f.ruta)).map((f) => f.ruta);

// Corre el comando de compilación del proyecto. El CSS compilado cambia entre máquinas aunque nadie toque
// estilos: solo se conserva si entre las fuentes hay estilos.
async function ejecutarCompilacion(ctx, fuentes) {
  const inicio = Date.now();
  const r = await ejecutar(ctx.cfg.compilar, [], { cwd: ctx.cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
  const salida = `${r.stdout}\n${r.stderr}`;
  if (r.codigo === 0 && !fuentes.some((f) => ES_ESTILO.test(f))) {
    const { cambios } = await git.estado(ctx.cwd);
    const estilos = cambios.filter((f) => esSalida(ctx, f) && /(^|\/)css\//i.test(f));
    if (estilos.length) await git.descartar(ctx.cwd, estilos);
  }
  return { ok: r.codigo === 0, salida, segundos: Math.round((Date.now() - inicio) / 1000), deEntorno: r.codigo !== 0 && ERROR_ENTORNO_COMPILAR.test(salida) };
}

// Compila solo si la IA tocó archivos del front desde la última compilación. Si funciona, el resultado
// (lo que el proyecto versiona, como public/js/app.js) queda listo para el commit.
async function compilarFront(t, ctx, cambiados, fallos) {
  if (!ctx.cfg.compilar || t.compilacionDesactivada) return;
  const fuentes = fuentesFront(ctx, cambiados);
  if (!fuentes.length) return;
  const firma = firmaFuentes(ctx.cwd, fuentes);
  if (firma === t.firmaCompilada) return;
  tareas.registrar(t.id, 'probar', 'herramienta', `$ ${ctx.cfg.compilar}`);
  const r = await ejecutarCompilacion(ctx, fuentes);
  t.tiempoEtapas.compilar = (t.tiempoEtapas.compilar || 0) + r.segundos;
  if (r.ok) {
    t.firmaCompilada = firma;
    ctx.compiladoPendiente = true;
    tareas.registrar(t.id, 'probar', 'info', `Front compilado en ${r.segundos} s.`);
    return;
  }
  if (r.deEntorno) {
    t.compilacionDesactivada = true;
    avisar(t, `No se pudo compilar el front en tu entorno ("${ctx.cfg.compilar}"): ${erroresDeCompilacion(r.salida).slice(0, 300)}. Compílalo tú antes de probar.`);
    return;
  }
  fallos.push(`La compilación del front ("${ctx.cfg.compilar}") falló:\n${erroresDeCompilacion(r.salida)}`);
}

// compilar: false cuando la compilación del front corre aparte, a la vez que la revisión con IA.
async function verificacionesAutomaticas(t, ctx, { compilar = true } = {}) {
  const cwd = ctx.cwd;
  const fallos = [];
  const cambiados = await git.archivosCambiados(cwd, t.ramaBase, 'HEAD');
  const phpExe = ctx.php ? ctx.php.exe : 'php';
  let phpDisponible = true;
  for (const f of cambiados) {
    if (f.estado === 'D') continue;
    if (f.ruta.endsWith('.php') && phpDisponible) {
      const r = await ejecutar(phpExe, ['-l', f.ruta], { cwd, timeoutMs: 30000 });
      if (r.codigo === -1) {
        avisar(t, `No se pudo ejecutar PHP para revisar la sintaxis (${r.stderr.trim()}).`);
        phpDisponible = false;
      } else if (r.codigo !== 0) {
        fallos.push(`php -l ${f.ruta}\n${(r.stdout + r.stderr).trim()}`);
      }
    } else if (f.ruta.endsWith('.json')) {
      // Solo si el archivo era JSON válido antes (algunos .json admiten comentarios).
      const antes = f.estado === 'A' ? '{}' : await git.contenidoEn(cwd, t.ramaBase, f.ruta);
      const esJson = (s) => { try { JSON.parse(String(s).replace(/^﻿/, '')); return true; } catch { return false; } };
      if (antes !== null && esJson(antes)) {
        try {
          JSON.parse(fs.readFileSync(path.join(cwd, f.ruta), 'utf8').replace(/^﻿/, ''));
        } catch (e) {
          fallos.push(`JSON inválido en ${f.ruta}: ${e.message}`);
        }
      }
    }
  }
  if (compilar) await compilarFront(t, ctx, cambiados, fallos);
  if (ctx.cfg.pruebas && !t.pruebasDesactivadas) {
    tareas.registrar(t.id, 'probar', 'herramienta', `$ ${ctx.cfg.pruebas}`);
    const r = await ejecutar(ctx.cfg.pruebas, [], { cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
    if (r.codigo !== 0) {
      fallos.push(`El comando de pruebas "${ctx.cfg.pruebas}" falló (código ${r.codigo}):\n${recortar(`${r.stdout}\n${r.stderr}`, 6000)}`);
    }
  }
  return fallos;
}

// Los agentes no pueden borrar archivos. Cuando piden quitar uno, el panel lo hace solo si la IA lo
// agregó en esta rama (nuevo respecto de la rama base, o creado ahora y sin seguimiento): nunca uno tuyo.
async function quitarArchivosNuevos(t, ctx, rutas, idEtapa) {
  if (!rutas || !rutas.length) return;
  const agregados = new Set((await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD')).filter((f) => f.estado === 'A').map((f) => f.ruta));
  const previos = new Set(tareas.leerPrevios(t.id));
  const { sinSeguimiento } = await git.estado(ctx.cwd);
  const creadosAhora = new Set(sinSeguimiento.filter((f) => !previos.has(f)));
  for (const pedida of rutas) {
    const ruta = String(pedida).replace(/\\/g, '/').replace(/^\.\//, '');
    const completa = path.resolve(ctx.cwd, ruta);
    const relativa = path.relative(ctx.cwd, completa).replace(/\\/g, '/');
    if (!relativa || relativa.startsWith('..') || !(agregados.has(relativa) || creadosAhora.has(relativa))) {
      tareas.registrar(t.id, idEtapa, 'aviso', `No se quitó ${ruta}: solo se pueden quitar archivos que la IA agregó en esta rama.`);
      continue;
    }
    try {
      fs.unlinkSync(completa);
      tareas.registrar(t.id, idEtapa, 'info', `Se quitó ${relativa} (archivo agregado por error).`);
    } catch (e) {
      tareas.registrar(t.id, idEtapa, 'aviso', `No se pudo quitar ${relativa}: ${e.message}`);
    }
  }
}

async function corregir(t, ctx, senal, origen, problemas, idEtapa) {
  tareas.registrar(t.id, idEtapa, 'info', `Corrigiendo problemas de ${origen}…`);
  const r = await agente(t, ctx, idEtapa, {
    plantillaNombre: 'corregir',
    modo: 'escritura',
    esquema: ESQUEMAS.corregir,
    senal,
    valores: { plan: planMarkdown(t.plan), origen, problemas },
  });
  for (const nc of r.no_corregidos || []) {
    tareas.registrar(t.id, idEtapa, 'aviso', `No corregido: ${nc.problema}. Motivo: ${nc.motivo}`);
  }
  await quitarArchivosNuevos(t, ctx, r.eliminar, idEtapa);
  return r;
}

// QA de criterios: el panel ejecuta las verificaciones automáticas y un agente revisa solo las manuales.
async function verificarCriterios(t, ctx, senal, etiqueta) {
  const listaCriterios = t.plan.criterios;
  const resultados = await criterios.verificar(listaCriterios, ctx);
  for (const r of resultados.filter((x) => x.invalido)) {
    const c = listaCriterios[r.indice];
    c.tipo = 'manual';
    c.accion = 'ninguna';
    c.degradado = r.salida;
    avisar(t, `El criterio "${c.descripcion}" tenía una verificación automática inválida (${r.salida}); se revisará a mano.`);
  }
  const automaticos = resultados.filter((x) => !x.invalido);
  for (const a of automaticos) tareas.registrar(t.id, 'verificar', a.ok ? 'info' : 'aviso', `${a.ok ? '✔' : '✘'} ${a.descripcion}`);

  const manuales = listaCriterios.filter((c) => c.tipo !== 'automatica');
  let revisionManual = { resumen: '', criterios: [] };
  // Con QA_IA=no los criterios manuales no los revisa un agente: van a la guía para tu prueba
  // (la revisión de código ya controla que no falte nada de lo pedido).
  if (manuales.length && config.qaIa) {
    revisionManual = await agente(t, ctx, 'verificar', {
      plantillaNombre: 'verificar',
      esquema: ESQUEMAS.verificar,
      senal,
      valores: {
        criterios: criteriosMarkdown(manuales),
        automaticos: automaticos.map((a) => `- ${a.ok ? 'Cumple' : 'NO cumple'}: ${a.descripcion}`).join('\n') || '(ninguno)',
      },
    });
  }
  const cumplidos = automaticos.filter((a) => a.ok).length;
  const partesResumen = [];
  if (automaticos.length) partesResumen.push(`${cumplidos} de ${automaticos.length} criterios automáticos se cumplen.`);
  if (manuales.length && !config.qaIa) partesResumen.push(`${manuales.length} criterio(s) quedan para tu prueba manual (están en la guía).`);
  const registro = {
    etiqueta,
    automaticos: automaticos.map((a) => ({ indice: a.indice, descripcion: a.descripcion, ok: a.ok, salida: a.salida })),
    resumen: revisionManual.resumen || partesResumen.join(' '),
    criterios: revisionManual.criterios,
  };
  t.verificaciones.push(registro);
  tareas.guardar(t);
  return registro;
}

// Lo que la revisión y el QA de una ronda dejaron pendiente, como lista para el agente de corrección.
function pendientesDeRonda(t, revision, qa) {
  const problemas = (revision.problemas || []).filter((p) => p.gravedad !== 'baja');
  const autoFallidos = (qa.automaticos || []).filter((a) => !a.ok);
  const manualesFallidos = (qa.criterios || []).filter((c) => !c.cumple);
  const texto = [
    ...problemas.map((p) => `- [revisión, gravedad ${p.gravedad}] ${p.archivo}${p.linea ? `:${p.linea}` : ''}: ${p.descripcion}${p.sugerencia ? ` Sugerencia: ${p.sugerencia}` : ''}`),
    ...autoFallidos.map((a) => {
      const c = t.plan.criterios[a.indice];
      return `- [criterio automático no cumplido] ${c ? c.descripcion : a.descripcion}. ${c ? `Verificación ${describirVerificacion(c)}. ` : ''}Resultado: ${String(a.salida).replace(/\s+/g, ' ').slice(0, 600)}`;
    }),
    ...manualesFallidos.map((c) => `- [criterio no cumplido] ${c.descripcion}. Evidencia: ${c.evidencia}`),
  ].join('\n');
  return { problemas, autoFallidos, manualesFallidos, texto };
}

// Ciclo de calidad: probar → revisar → QA de criterios → corregir, hasta que pase o se acaben las rondas.
async function cicloCalidad(t, ctx, senal, commit, ref) {
  let prefijo = 'Ronda';
  if (t.fase === 'comentarios') prefijo = `Ajuste ${t.rondasComentarios}, ronda`;
  else if (t.reanudaciones) prefijo = `Continuación ${t.reanudaciones}, ronda`;

  // Al continuar una tarea que se cortó corrigiendo, primero se termina esa corrección (sin volver a revisar).
  if (t.correccionPendiente) {
    const { etiqueta, pendientes } = t.correccionPendiente;
    await etapa(t, 'revisar', async () => {
      await corregir(t, ctx, senal, `revisión y QA de "${etiqueta}" (se retoma una corrección que quedó a medias; mira lo que ya está hecho con git log)`, pendientes, 'revisar');
      await commit(mensajeCommit(t, `corregir observaciones (${etiqueta.toLowerCase()}, continuación)`), 'revisar');
    });
    t.correccionPendiente = null;
    tareas.guardar(t);
  }

  for (let ronda = 1; ; ronda++) {
    const etiqueta = `${prefijo} ${ronda}`;
    // Revisión con IA solo en las primeras rondas y, en un ajuste, solo si REVISAR_AJUSTES=si (el revisor
    // del ajuste eres tú, que acabas de probar). Cuando hay revisión, el front se compila a la vez.
    const conRevision = ronda <= config.maxRondasRevision && (t.fase !== 'comentarios' || config.revisarAjustes);
    await etapa(t, 'probar', async () => {
      for (let intento = 1; ; intento++) {
        const fallos = await verificacionesAutomaticas(t, ctx, { compilar: !conRevision });
        t.pruebas.push({ etiqueta, intento, ok: !fallos.length, fallos, fecha: ahora() });
        tareas.guardar(t);
        if (!fallos.length) {
          // Lo compilado (public/js/app.js...) va en su propio commit, como hace el equipo en cada issue.
          if (ctx.compiladoPendiente) {
            await commit(mensajeCommit(t, 'compilar front'), 'probar');
            ctx.compiladoPendiente = false;
          }
          tareas.registrar(t.id, 'probar', 'info', 'Verificaciones automáticas correctas.');
          return;
        }
        tareas.registrar(t.id, 'probar', 'aviso', `Fallaron ${fallos.length} verificación(es).`);
        if (intento > config.maxReintentosPruebas) {
          throw new ErrorTarea(`Las verificaciones siguen fallando después de ${config.maxReintentosPruebas} intento(s) de corrección. La rama ${t.rama} queda con el trabajo para que la revises.`);
        }
        await corregir(t, ctx, senal, 'pruebas automáticas', fallos.map((f) => `- ${f}`).join('\n'), 'probar');
        await commit(mensajeCommit(t, 'corregir pruebas'), 'probar');
        ctx.compiladoPendiente = false; // si había algo compilado, entró en este commit
      }
    });

    // Tras la última corrección (o en un ajuste) solo se repiten las verificaciones automáticas.
    if (!conRevision) {
      if (t.fase === 'comentarios' && ronda === 1) {
        for (const id of ['revisar', 'verificar']) t.etapas[id] = { estado: 'omitida' };
        tareas.registrar(t.id, 'probar', 'info', 'Ajuste listo: sin revisión con IA (la haces tú al probar). Se activa con REVISAR_AJUSTES=si.');
        tareas.guardar(t);
      }
      return;
    }

    // El front se compila mientras la IA revisa el código: ninguna de las dos necesita a la otra.
    const fallosCompilacion = [];
    const compilacion = (async () => {
      const cambiados = await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD');
      await compilarFront(t, ctx, cambiados, fallosCompilacion);
    })();
    let revision;
    try {
      revision = await etapa(t, 'revisar', async () => {
        const previstos = new Set((t.plan.archivosNuevos || []).map((a) => a.ruta));
        const agregados = (await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD')).filter((f) => f.estado === 'A').map((f) => f.ruta);
        const archivosNuevos = agregados.map((a) => `- ${a}${previstos.has(a) ? '' : ' (NO previsto en el plan)'}`).join('\n') || '(ninguno)';
        const r = await agente(t, ctx, 'revisar', {
          plantillaNombre: 'revisar', esquema: ESQUEMAS.revisar, senal,
          valores: { plan: planMarkdown(t.plan), archivos_nuevos: archivosNuevos, cambios_api: await apiPdf.textoCambios(t) },
        });
        // Lo compilado lo genera y commitea el panel (a veces mientras se revisa): no es trabajo de corrección.
        const sobreCompilado = (r.problemas || []).filter((p) => ctx.cfg.compilar && esSalida(ctx, String(p.archivo || '').replace(/\\/g, '/').replace(/^\.\//, '')));
        if (sobreCompilado.length) {
          r.problemas = r.problemas.filter((p) => !sobreCompilado.includes(p));
          tareas.registrar(t.id, 'revisar', 'info', `Se ignoraron ${sobreCompilado.length} observación(es) sobre archivos compilados: los genera el panel.`);
        }
        t.revisiones.push({ etiqueta, ...r });
        return r;
      });
    } finally {
      await compilacion.catch(() => {}); // nunca dejar una compilación corriendo sola
    }
    await compilacion;
    // Lo compilado (public/js/app.js...) va en su propio commit, como hace el equipo en cada issue.
    if (ctx.compiladoPendiente) {
      await commit(mensajeCommit(t, 'compilar front'), 'probar');
      ctx.compiladoPendiente = false;
    }
    const qa = await etapa(t, 'verificar', () => verificarCriterios(t, ctx, senal, etiqueta));

    const deRonda = pendientesDeRonda(t, revision, qa);
    const { problemas, autoFallidos, manualesFallidos } = deRonda;
    const pendientes = [deRonda.texto, ...fallosCompilacion.map((f) => `- [compilación del front] ${f}`)].filter(Boolean).join('\n');
    tareas.registrar(t.id, 'verificar', 'info',
      `${etiqueta}: ${problemas.length} problema(s) de revisión, ${autoFallidos.length} criterio(s) automáticos y ${manualesFallidos.length} manual(es) sin cumplir${fallosCompilacion.length ? '; el front no compila' : ''}.`);
    if (!pendientes) return;
    // Se guarda antes de corregir: si algo corta la corrección, "Continuar" la retoma sin volver a revisar.
    t.correccionPendiente = { etiqueta, pendientes };
    tareas.guardar(t);
    await etapa(t, 'revisar', async () => {
      await corregir(t, ctx, senal, 'revisión y QA', pendientes, 'revisar');
      await commit(mensajeCommit(t, `corregir observaciones (${etiqueta.toLowerCase()})`), 'revisar');
    });
    t.correccionPendiente = null;
    tareas.guardar(t);
  }
}

// ---------- Etapas: cierre (guía y entrega, lecciones, volver a la rama del usuario) ----------

// compilado: el panel ya compiló el front de esta rama, así que no hace falta pedírtelo.
function pasosAntesDeProbar(cambiados, proyecto, compilado = false) {
  const rutas = cambiados.map((c) => c.ruta);
  const hay = (re) => rutas.some((r) => re.test(r));
  const laravel = proyecto.tipos.includes('laravel');
  const pasos = [];
  if (hay(/^composer\.(json|lock)$/)) pasos.push('Instala las dependencias de PHP: `composer install`');
  if (hay(/(^|\/)(package(-lock)?\.json|yarn\.lock)$/)) pasos.push('Instala las dependencias del front: `npm install`');
  if (hay(/(^|\/)database\/migrations\//)) pasos.push(laravel ? 'Ejecuta las migraciones nuevas: `php artisan migrate`' : 'Hay migraciones nuevas: aplícalas en tu base de datos local');
  if (hay(/(^|\/)database\/(seeds|seeders)\//)) pasos.push('Hay seeders nuevos o modificados: ejecútalos si necesitas esos datos (`php artisan db:seed --class=...`)');
  if (!compilado && rutas.some((r) => ES_FUENTE_FRONT.test(r) && !r.startsWith('public/'))) {
    pasos.push('**Compila el front antes de probar** (`npm run prod` o `npm run dev`): la rama cambió pantallas Vue/JS y sin compilar no se ven.');
  }
  if (laravel && hay(/^config\//)) pasos.push('Cambió la configuración: `php artisan config:clear`');
  if (laravel && hay(/^routes\//)) pasos.push('Si usas caché de rutas: `php artisan route:clear`');
  if (hay(/(^|\/)\.env\.example$/)) pasos.push('Cambió .env.example: copia las variables nuevas a tu .env');
  if (proyecto.tipos.includes('odoo') && hay(/\.(py|xml)$/)) pasos.push('Reinicia Odoo y actualiza el módulo modificado');
  return pasos;
}

// Texto listo para el Merge Request, para cuando decidas subir la rama (el panel no sube nada).
function construirEntrega(t) {
  const ultima = t.verificaciones[t.verificaciones.length - 1];
  const lineasCriterios = (t.plan ? t.plan.criterios : []).map((c, i) => {
    const auto = ultima && (ultima.automaticos || []).find((a) => a.indice === i);
    if (auto) return `- [${auto.ok ? 'x' : ' '}] ${c.descripcion} (verificado automáticamente)`;
    return `- [ ] ${c.descripcion} (prueba manual)`;
  });
  const partes = [
    '## Qué se hizo', t.plan ? t.plan.resumen : '', '',
    '## Commits', ...t.commits.map((c) => `- ${c.sha} ${c.mensaje}`), '',
    '## Criterios de aceptación', ...lineasCriterios, '',
  ];
  if (t.antesDeProbar.length) partes.push('## Antes de probar', ...t.antesDeProbar.map((a) => `- ${a}`), '');
  if (t.guia) partes.push('## Cómo probar', t.guia.trim(), '');
  if (t.issue.iid) partes.push(`Closes #${t.issue.iid}`);
  return {
    titulo: t.issue.iid ? `${t.issue.titulo} (#${t.issue.iid})` : t.issue.titulo,
    descripcion: partes.join('\n').trim(),
    comandos: `git push -u origin ${t.rama}`,
  };
}

function senalesDeAprendizaje(t) {
  const s = [];
  for (const c of t.historialPlan) s.push(`- El usuario pidió cambiar el plan: "${c}"`);
  for (const r of t.revisiones) {
    for (const p of r.problemas) if (p.gravedad !== 'baja') s.push(`- La revisión de código encontró (${p.gravedad}) en ${p.archivo}: ${p.descripcion}`);
  }
  for (const p of t.pruebas) for (const f of p.fallos || []) s.push(`- Falló una verificación automática: ${f.split('\n').slice(0, 3).join(' ').slice(0, 300)}`);
  for (const v of t.verificaciones) {
    for (const a of v.automaticos || []) if (!a.ok) s.push(`- No se cumplió el criterio "${a.descripcion}": ${String(a.salida).replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  for (const d of t.denegaciones) s.push(`- Un agente intentó algo que el panel bloquea: ${d}`);
  for (const c of t.comentarios) if (c.estado !== 'pendiente') s.push(`- Al probar la rama, el usuario pidió: "${c.texto}"`);
  return [...new Set(s)];
}

// "Una corrección = una lección": convierte los errores de esta tarea en reglas que tú apruebas.
async function proponerLecciones(t, ctx, senal) {
  const nuevas = senalesDeAprendizaje(t).filter((s) => !t.senalesVistas.includes(s));
  if (!nuevas.length) {
    tareas.registrar(t.id, 'lecciones', 'info', 'No hubo errores nuevos de los que aprender.');
    return;
  }
  try {
    const r = await agente(t, ctx, 'lecciones', {
      plantillaNombre: 'lecciones',
      modo: 'ninguna',
      esquema: ESQUEMAS.lecciones,
      senal,
      valores: {
        proyecto: `${t.proyecto} (${ctx.proyecto.tipos.join(', ') || 'tipo no detectado'})`,
        tarea: `${t.issue.iid ? `#${t.issue.iid} ` : ''}${t.issue.titulo}\n\n${t.plan ? t.plan.resumen : ''}`,
        senales: nuevas.slice(0, 40).join('\n'),
        actuales: lecciones.listar(t.proyecto).filter((l) => l.estado !== 'descartada').map((l) => `- ${l.regla}`).join('\n') || '(ninguna)',
      },
    });
    t.senalesVistas.push(...nuevas);
    const agregadas = lecciones.proponer(t.proyecto, r.lecciones || [], { tareaId: t.id, issue: t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo });
    t.leccionesPropuestas.push(...agregadas.map((l) => l.id));
    tareas.registrar(t.id, 'lecciones', 'info', agregadas.length
      ? `${agregadas.length} lección(es) propuesta(s). Revísalas en la pestaña Lecciones.`
      : 'El agente no propuso lecciones nuevas.');
  } catch (e) {
    if (e instanceof Cancelado || e instanceof LimiteUso) throw e;
    avisar(t, `No se pudieron proponer lecciones: ${e.message}`);
  }
}

// Deja el proyecto en la rama donde estaba el usuario. Si quedó trabajo sin commitear en la rama de la IA,
// lo guarda en un commit para no perderlo. Si la rama quedó vacía, la borra.
// Solo toca la carpeta si el panel entró a trabajar en la rama en esta ejecución (ctx.enRama): si falló
// antes (por ejemplo, porque tenías cambios sin commitear), esos cambios son tuyos y no se tocan.
async function restaurar(t, ctx) {
  if (!t.ramaCreada) return;
  const cwd = ctx.cwd;
  // El API queda libre para otras tareas; sus cambios siguen sin commitear para que los revises y commitees tú.
  apiPdf.salir(t, ctx);
  const actual = await git.ramaActual(cwd);
  if (actual === t.rama && ctx.enRama) {
    const sha = await git.confirmar(cwd, mensajeCommit(t, 'trabajo sin terminar'), tareas.leerPrevios(t.id));
    if (sha) {
      t.commits.push({ sha, mensaje: 'trabajo sin terminar', etapa: 'finalizar', fecha: ahora() });
      tareas.registrar(t.id, 'finalizar', 'commit', `${sha} trabajo sin terminar`);
    }
    if (t.ramaOriginal && t.ramaOriginal !== t.rama) {
      await git.cambiar(cwd, t.ramaOriginal);
      tareas.registrar(t.id, 'finalizar', 'info', `El proyecto volvió a tu rama ${t.ramaOriginal}.`);
    } else {
      tareas.registrar(t.id, 'finalizar', 'info', `El proyecto sigue en ${t.rama}, que estabas probando.`);
    }
  }
  // Si la tarea solo cambió el API, la rama del proyecto se queda (vacía) para poder preguntar y pedir ajustes.
  if ((await git.contarCommits(cwd, t.ramaBase, t.rama)) === 0 && !apiPdf.tieneCambios(t)) {
    await git.eliminarRama(cwd, t.rama).catch(() => {});
    t.ramaCreada = false;
    tareas.registrar(t.id, 'finalizar', 'info', `La rama ${t.rama} quedó sin cambios y se eliminó.`);
  }
  tareas.guardar(t);
}

// Guía de prueba sin gastar tokens: lo que hay que probar a mano sale de los criterios manuales del plan.
function guiaBasica(t) {
  const manuales = t.plan.criterios.filter((c) => c.tipo !== 'automatica');
  const automaticos = t.plan.criterios.filter((c) => c.tipo === 'automatica');
  const partes = ['## Dónde probar', urlLocal(t.proyecto), ''];
  if (manuales.length) {
    partes.push('## Qué probar', ...manuales.map((c, i) => `${i + 1}. **${c.descripcion}**\n   ${c.como_verificar}`), '');
  }
  if (automaticos.length) partes.push('## Ya verificado automáticamente', ...automaticos.map((c) => `- ${c.descripcion}`));
  return partes.join('\n').trim();
}

// El commit de cada issue es solo la línea "Issue | #123 | explicación breve", sin descripción:
// así lo escribe el usuario. El detalle queda en el panel (plan, ajustes y actividad).
const cuerpoCommit = () => '';

// COMMITS=uno: los commits de trabajo de la rama se juntan en uno solo "Issue | #123 | título".
async function unificarCommitsTarea(t, ctx) {
  if ((await git.ramaActual(ctx.cwd)) !== t.rama) return;
  const cantidad = await git.contarCommits(ctx.cwd, t.ramaBase, 'HEAD');
  if (!cantidad) return;
  const asunto = asuntoIssue(t);
  try {
    const sha = await git.unificar(ctx.cwd, t.ramaBase, asunto, cuerpoCommit(t));
    t.commitsTrabajo.push(...t.commits);
    t.commits = [{ sha, mensaje: asunto, etapa: 'finalizar', fecha: ahora() }];
    for (const p of t.pasos) if (p) p.sha = null;
    tareas.registrar(t.id, 'finalizar', 'commit', `${sha} ${asunto}${cantidad > 1 ? ` (une ${cantidad} commits de trabajo)` : ''}`);
  } catch (e) {
    avisar(t, `No se pudieron unificar los commits; la rama queda con ${cantidad}: ${e.message}`);
  }
}

async function cierre(t, ctx, senal) {
  await etapa(t, 'guia', async () => {
    const cambiados = await git.archivosCambiados(ctx.cwd, t.ramaBase, 'HEAD');
    t.antesDeProbar = pasosAntesDeProbar(cambiados, ctx.proyecto, Boolean(ctx.cfg.compilar && t.firmaCompilada && !t.compilacionDesactivada));
    t.guia = guiaBasica(t);
    if (config.guiaIa) {
      try {
        const r = await agente(t, ctx, 'guia', {
          plantillaNombre: 'guia',
          esquema: ESQUEMAS.guia,
          senal,
          valores: {
            plan: planMarkdown(t.plan),
            criterios_manuales: criteriosMarkdown(t.plan.criterios.filter((c) => c.tipo !== 'automatica')),
            antes: t.antesDeProbar.map((a) => `- ${a}`).join('\n') || '- Nada especial.',
            url: urlLocal(t.proyecto),
          },
        });
        t.guia = r.guia;
      } catch (e) {
        if (e instanceof Cancelado || e instanceof LimiteUso) throw e;
        // El código ya está hecho; una guía fallida no debe tumbar la tarea (queda la guía básica).
        avisar(t, `No se pudo generar la guía de prueba con IA: ${e.message}`);
      }
    }
    t.entrega = construirEntrega(t);
    tareas.guardar(t);
  });
  // Proponer lecciones es un agente más: solo con LECCIONES=si. Las lecciones ya activas se usan siempre.
  if (config.lecciones) await etapa(t, 'lecciones', () => proponerLecciones(t, ctx, senal));
  else t.etapas.lecciones = { estado: 'omitida' };
  await etapa(t, 'finalizar', async () => {
    if (config.commits === 'uno') await unificarCommitsTarea(t, ctx);
    t.entrega = construirEntrega(t);
    await restaurar(t, ctx);
  });
}

// ---------- Etapas: implementación ----------

async function faseImplementacion(t, ctx, senal) {
  const cwd = ctx.cwd;
  const ref = referencia(t);

  await etapa(t, 'preparar', async () => {
    // Al continuar una tarea, la rama ya existe: se retoma sin repetir lo que ya estaba hecho.
    if (t.ramaCreada && await git.existeRama(cwd, t.rama)) {
      await entrarEnRama(t, ctx);
      const hechos = t.pasos.filter((p) => p && p.estado === 'ok').length;
      tareas.registrar(t.id, 'preparar', 'info',
        `Se retoma la rama ${t.rama}: ${t.commits.length} commit(s) y ${hechos} de ${t.plan.pasos.length} paso(s) ya hechos. No se repite nada de eso.`);
      return;
    }
    if (t.ramaCreada) {
      // Alguien borró la rama: lo hecho se perdió y hay que empezar la implementación de nuevo.
      t.ramaCreada = false;
      t.commits = [];
      t.pasos = t.plan.pasos.map(() => ({ estado: 'pendiente' }));
      avisar(t, `La rama ${t.rama} ya no existe; se vuelve a crear desde ${t.ramaBase}.`);
    }
    await limpiarCompilados(t, ctx);
    const { cambios, sinSeguimiento } = await git.estado(cwd);
    if (cambios.length) {
      throw new ErrorTarea(`El proyecto tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 5).join(', ')}${cambios.length > 5 ? '…' : ''}). Haz commit o stash y vuelve a intentar.`);
    }
    const actual = await git.ramaActual(cwd);
    if (actual === 'HEAD') throw new ErrorTarea('El proyecto está en un commit suelto (detached HEAD). Cambia a una rama y vuelve a intentar.');
    tareas.guardarPrevios(t.id, sinSeguimiento);
    t.ramaOriginal = actual;
    let nombre = t.rama;
    for (let n = 2; await git.existeRama(cwd, nombre); n++) nombre = `${t.rama}-${n}`;
    await git.crearRama(cwd, nombre, t.ramaBase);
    t.rama = nombre;
    t.ramaCreada = true;
    ctx.enRama = true;
    tareas.registrar(t.id, 'preparar', 'info', `Rama ${nombre} creada desde ${t.ramaBase}. Tu rama era ${actual}.`);
    await entrarApi(t, ctx, 'preparar');

    // Si las pruebas ya fallan antes de tocar nada, no tiene sentido pedirle a la IA que las arregle.
    if (ctx.cfg.pruebas) {
      tareas.registrar(t.id, 'preparar', 'herramienta', `$ ${ctx.cfg.pruebas} (estado inicial)`);
      const r = await ejecutar(ctx.cfg.pruebas, [], { cwd, shell: true, env: ctx.env, timeoutMs: 20 * 60000 });
      if (r.codigo !== 0) {
        t.pruebasDesactivadas = true;
        avisar(t, `Las pruebas ("${ctx.cfg.pruebas}") ya fallaban en ${t.ramaBase} antes de empezar; no se usarán en esta tarea.`);
      }
    }
    // Lo mismo con los comandos de los criterios que arrancan la aplicación.
    for (const x of await criterios.comprobarEntorno(t.plan.criterios, ctx)) {
      const c = t.plan.criterios[x.indice];
      c.tipo = 'manual';
      c.accion = 'ninguna';
      c.degradado = `El comando no funciona en tu entorno: ${x.salida}`;
      avisar(t, `La verificación de "${c.descripcion}" (\`${c.comando}\`) falla en tu entorno antes de tocar el código; ese criterio se revisará a mano.`);
    }
  });

  const commit = crearCommit(t, ctx);
  await etapa(t, 'implementar', async () => {
    const pasos = t.plan.pasos;
    if (config.implementacion === 'un_agente') {
      await implementarDeCorrido(t, ctx, senal, commit);
      return;
    }
    for (let i = 0; i < pasos.length; i++) {
      const paso = pasos[i];
      if (t.pasos[i] && t.pasos[i].estado === 'ok') {
        tareas.registrar(t.id, 'implementar', 'info', `Paso ${i + 1} de ${pasos.length} ya estaba hecho${t.pasos[i].sha ? ` (${t.pasos[i].sha})` : ''}: se omite.`);
        continue;
      }
      const retomado = Boolean(t.pasos[i] && t.pasos[i].estado === 'en_curso');
      t.pasos[i] = { estado: 'en_curso' };
      tareas.guardar(t);
      tareas.registrar(t.id, 'implementar', 'info', `Paso ${i + 1} de ${pasos.length}: ${paso.titulo}${retomado ? ' (se retoma)' : ''}`);
      const hechos = pasos.slice(0, i)
        .map((p, j) => `${j + 1}. ${p.titulo}: ${t.pasos[j].resumen || ''}${t.pasos[j].notas ? ` (notas: ${t.pasos[j].notas})` : ''}`)
        .join('\n') || 'Ninguno; eres el primero.';
      const r = await agente(t, ctx, 'implementar', {
        plantillaNombre: 'implementar',
        modo: 'escritura',
        esquema: ESQUEMAS.implementar,
        senal,
        valores: {
          total: pasos.length, numero: i + 1, titulo: paso.titulo, descripcion: paso.descripcion,
          archivos: paso.archivos.join(', ') || '(no indicados)', plan: planMarkdown(t.plan), hechos,
          nota_reanudacion: retomado
            ? '**Este paso se cortó antes de terminar.** Puede haber trabajo parcial en la rama (mira `git log` y el último commit "trabajo sin terminar"). Revísalo y complétalo en lugar de empezar de cero.'
            : '',
        },
      });
      await quitarArchivosNuevos(t, ctx, r.eliminar, 'implementar');
      const sha = await commit(mensajeCommit(t, `paso ${i + 1}/${pasos.length}: ${paso.titulo}`), 'implementar');
      t.pasos[i] = { estado: 'ok', resumen: r.resumen, notas: r.notas || '', sha };
      tareas.guardar(t);
    }
  });
  if (!t.commits.length && !apiPdf.tieneCambios(t)) throw new ErrorTarea('Los agentes no hicieron ningún cambio en el código.');

  await cicloCalidad(t, ctx, senal, commit, ref);
  await cierre(t, ctx, senal);
}

// Modo rápido: un solo agente implementa todos los pasos pendientes en una sesión (lee el código una vez,
// como cuando trabajas en VS Code), en vez de un agente nuevo por paso que vuelve a leer todo.
async function implementarDeCorrido(t, ctx, senal, commit) {
  const pasos = t.plan.pasos;
  const pendientes = pasos.map((_, i) => i).filter((i) => !(t.pasos[i] && t.pasos[i].estado === 'ok'));
  if (!pendientes.length) {
    tareas.registrar(t.id, 'implementar', 'info', 'Todos los pasos ya estaban hechos: se omite.');
    return;
  }
  const retomado = pendientes.some((i) => t.pasos[i] && t.pasos[i].estado === 'en_curso');
  for (const i of pendientes) t.pasos[i] = { estado: 'en_curso' };
  tareas.guardar(t);
  tareas.registrar(t.id, 'implementar', 'info', `Un agente implementa ${pendientes.length} paso(s) de corrido${retomado ? ' (se retoma)' : ''}.`);
  const hechos = pasos.map((p, i) => (t.pasos[i] && t.pasos[i].estado === 'ok' ? `${i + 1}. ${p.titulo}` : null)).filter(Boolean).join('\n') || 'Ninguno.';
  // Si es la primera implementación y el análisis dejó su conversación, se continúa desde ahí.
  const continuar = config.continuarSesion && !retomado && t.sesionAnalisis ? t.sesionAnalisis : null;
  if (continuar) tareas.registrar(t.id, 'implementar', 'info', 'Continúa la conversación del análisis: no vuelve a leer lo que ya leyó.');
  const r = await agente(t, ctx, 'implementar', {
    plantillaNombre: 'implementar_todo',
    modo: 'escritura',
    esquema: ESQUEMAS.implementarTodo,
    senal,
    continuar,
    valores: {
      plan: planMarkdown(t.plan),
      pasos: pendientes.map((i) => `${i + 1}. ${pasos[i].titulo}`).join('\n'),
      hechos,
      nota_reanudacion: retomado
        ? '**El trabajo se cortó antes de terminar.** Puede haber cambios parciales en la rama (mira `git log` y el último commit "trabajo sin terminar"). Revísalos y complétalos en lugar de empezar de cero.'
        : (continuar ? '**Esta es la misma conversación en la que analizaste el issue y escribiste el plan.** Ya leíste el código relevante: úsalo y no vuelvas a explorar lo mismo; lee de nuevo solo lo que vayas a editar si no lo tienes presente.' : ''),
    },
  });
  // La conversación del análisis ya se usó (y esta no se guarda): no se vuelve a continuar.
  t.sesionAnalisis = null;
  await quitarArchivosNuevos(t, ctx, r.eliminar, 'implementar');
  const sha = await commit(mensajeCommit(t, `implementar plan (${pendientes.length} paso${pendientes.length === 1 ? '' : 's'})`), 'implementar');
  for (const i of pendientes) {
    const informe = (r.pasos || []).find((p) => Number(p.numero) === i + 1);
    if (informe && informe.hecho === false) {
      t.pasos[i] = { estado: 'pendiente', resumen: informe.resumen };
      avisar(t, `El agente no completó el paso ${i + 1} (${pasos[i].titulo}): ${informe.resumen}`);
    } else {
      t.pasos[i] = { estado: 'ok', resumen: informe ? informe.resumen : r.resumen, sha };
    }
  }
  tareas.guardar(t);
}

// ---------- Etapas: revisión humana (el equivalente local de atender comentarios en el MR) ----------

async function faseComentarios(t, ctx, senal) {
  const cwd = ctx.cwd;
  const ref = referencia(t);
  const pendientes = t.comentarios.filter((c) => c.estado === 'pendiente');
  if (!pendientes.length) {
    // Se retoma después de aplicar los comentarios (por ejemplo, tras una pausa por límite de uso).
    await entrarEnRama(t, ctx);
    await cicloCalidad(t, ctx, senal, crearCommit(t, ctx), ref);
    await cierre(t, ctx, senal);
    return;
  }
  const ronda = t.rondasComentarios + 1;

  await etapa(t, 'comentarios', async () => {
    await entrarEnRama(t, ctx);
    t.rondasComentarios = ronda; // solo cuenta si de verdad empezó (no si la carpeta estaba ocupada)
    tareas.registrar(t.id, 'comentarios', 'info', `Ajuste ${ronda}: ${pendientes.length} pedido(s) sobre ${t.rama}.`);

    // Si el intento anterior se cortó, lo que alcanzó a hacer quedó en un commit "trabajo sin terminar".
    const ultimo = t.commits[t.commits.length - 1];
    const retomado = Boolean(ultimo && /trabajo sin terminar/.test(ultimo.mensaje));
    const r = await agente(t, ctx, 'comentarios', {
      plantillaNombre: 'comentarios',
      modo: 'escritura',
      esquema: ESQUEMAS.comentarios,
      senal,
      valores: {
        nota_reanudacion: retomado
          ? '**Este ajuste ya se empezó y se cortó.** Lo que alcanzó a hacerse está en el último commit ("trabajo sin terminar"; míralo con `git show HEAD --stat` y `git show HEAD`). Complétalo en lugar de empezar de cero.'
          : '',
        plan: planMarkdown(t.plan),
        comentarios: pendientes.map((c) => `- [${c.id}] ${c.texto}${(c.imagenes || []).length ? ` (adjuntó ${c.imagenes.length} captura(s); van al final de este mensaje)` : ''}`).join('\n'),
        preguntas: conversacionPrevia(t),
      },
    });
    // El agente a veces devuelve "[c1]", "C1" o "1" en lugar de "c1": se comparan solo letras y números.
    const clave = (id) => String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^c(?=\d)/, '');
    const respuestas = r.respuestas || [];
    for (const c of pendientes) {
      let respuesta = respuestas.find((x) => clave(x.id) === clave(c.id));
      if (!respuesta && pendientes.length === 1 && respuestas.length === 1) respuesta = respuestas[0];
      c.estado = respuesta ? respuesta.accion : 'no_aplicado';
      c.respuesta = respuesta ? respuesta.respuesta : 'El agente no respondió este comentario.';
      c.ronda = ronda;
    }
    await quitarArchivosNuevos(t, ctx, r.eliminar, 'comentarios');
    tareas.guardar(t);
    await crearCommit(t, ctx)(mensajeCommit(t, `atender revisión (ronda ${ronda})`), 'comentarios');
  });

  await cicloCalidad(t, ctx, senal, crearCommit(t, ctx), ref);
  await cierre(t, ctx, senal);
}

// ---------- Cola ----------

function avisoWindows(t, tipo) {
  const issue = `${t.issue.iid ? `#${t.issue.iid} ` : ''}${t.issue.titulo}`;
  const propuestas = lecciones.listar(t.proyecto).filter((l) => l.estado === 'propuesta' && l.origen && l.origen.tareaId === t.id).length;
  const extra = propuestas ? ` · ${propuestas} lección(es) por revisar` : '';
  const ref = t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo;
  const mensajes = {
    plan: { titulo: `Plan listo para revisar · ${t.proyecto}`, mensaje: issue },
    lista: {
      titulo: `Listo para probar: ${ref} · ${t.proyecto}`,
      mensaje: `Rama ${t.rama}${t.avisos.length ? ' (con avisos)' : ''}. Clic para abrir el panel y pulsar Probar.${extra}`,
    },
    comentarios: {
      titulo: `Ajuste listo: ${ref} · ${t.proyecto}`,
      mensaje: `Rama ${t.rama}: ${t.comentarios.filter((c) => c.ronda === t.rondasComentarios && c.estado === 'aplicado').length} cambio(s) aplicado(s). Pruébala de nuevo.${extra}`,
    },
    fallo: { titulo: `La tarea no pudo terminar · ${t.proyecto}`, mensaje: `${issue}: ${String(t.error).slice(0, 140)}` },
    pausa: {
      titulo: `Límite de uso de Claude alcanzado · ${t.proyecto}`,
      mensaje: `${issue}: se reanudará sola ${t.reanudarDesde ? horaLocal(new Date(t.reanudarDesde).getTime()) : 'más tarde'}, desde donde quedó.`,
    },
    sinConexion: {
      titulo: `Sin conexión con Claude · ${t.proyecto}`,
      mensaje: `${issue}: se reintentará sola ${t.reanudarDesde ? horaLocal(new Date(t.reanudarDesde).getTime()) : 'más tarde'}, desde donde quedó.`,
    },
  };
  notificar({ ...mensajes[tipo], url: urlPanel(t) });
}

async function correr(t) {
  const controlador = new AbortController();
  const activo = { id: t.id, controlador, motivo: null };
  activos.set(t.proyecto, activo);
  t.estado = 'ejecutando';
  t.error = null;
  tareas.guardar(t);
  let ctx = null;
  try {
    ctx = prepararContexto(t);
    for (const mensaje of ctx.avisos) if (!t.avisos.includes(mensaje)) avisar(t, mensaje);
    await asegurarImagenesIssue(t, ctx);
    if (t.fase === 'analisis') {
      await faseAnalisis(t, ctx, controlador.signal);
      if (config.aprobarPlan) {
        t.etapas.aprobar = { estado: 'en_curso', inicio: ahora() };
        t.etapaActual = 'aprobar';
        t.estado = 'esperando_aprobacion';
        tareas.registrar(t.id, 'aprobar', 'etapa', 'Esperando que apruebes el plan');
        avisoWindows(t, 'plan');
        return;
      }
      t.etapas.aprobar = { estado: 'omitida' };
      t.fase = 'implementacion';
    }
    if (t.fase === 'comentarios') {
      await faseComentarios(t, ctx, controlador.signal);
      t.estado = 'completada';
      t.etapaActual = null;
      tareas.registrar(t.id, 'finalizar', 'fin', `Listo: ajuste aplicado en ${t.rama}. Revisa las respuestas y pruébala de nuevo.`);
      avisoWindows(t, 'comentarios');
    } else {
      await faseImplementacion(t, ctx, controlador.signal);
      t.estado = 'completada';
      t.etapaActual = null;
      const conApi = apiPdf.tieneCambios(t) ? `; cambios sin commit en ${[t.api.repo, t.api.local].filter((x) => x && x.archivos.length).map((x) => x.nombre).join(' y ')}` : '';
      tareas.registrar(t.id, 'finalizar', 'fin', `Listo para probar: rama ${t.rama} (${t.commits.map((c) => c.mensaje).join(', ') || 'sin commits en el proyecto'})${conApi}. Pulsa "Probar en local".`);
      avisoWindows(t, 'lista');
    }
  } catch (e) {
    const cancelado = e instanceof Cancelado || controlador.signal.aborted;
    const sinConexion = e instanceof SinConexion && (t.pausasConexion || 0) < MAX_PAUSAS_CONEXION;
    if ((e instanceof LimiteUso || sinConexion) && !cancelado) {
      // No es un fallo del trabajo: se pausa (hasta el reinicio del límite, o unos minutos si no hay conexión)
      // y luego continúa sola desde donde quedó.
      let hasta;
      if (sinConexion) {
        t.pausasConexion = (t.pausasConexion || 0) + 1;
        hasta = Date.now() + PAUSA_CONEXION;
        t.error = `No hay conexión con Claude (${recortar(e.message, 160).replace(/\s+/g, ' ')}). Se reintentará sola ${horaLocal(hasta)}, desde donde quedó.`;
      } else {
        hasta = e.hasta ? e.hasta + MARGEN_REINICIO : Date.now() + 30 * 60000;
        t.error = `Se alcanzó el límite de uso de Claude. Se reanudará sola ${horaLocal(hasta)}, desde donde quedó.`;
      }
      t.estado = 'pausada';
      t.reanudarDesde = new Date(hasta).toISOString();
      tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', t.error);
      if (ctx) await restaurar(t, ctx).catch((err) => avisar(t, `No se pudo volver a tu rama: ${err.message}`));
      pausarCola(hasta);
      avisoWindows(t, sinConexion ? 'sinConexion' : 'pausa');
    } else {
      t.estado = cancelado ? 'cancelada' : 'fallida';
      t.error = cancelado ? (activo.motivo || 'Cancelada por el usuario.') : e.message;
      if (!(e instanceof ErrorTarea) && !(e instanceof ErrorHttp) && !cancelado) console.error(e);
      tareas.registrar(t.id, t.etapaActual || 'finalizar', 'error', t.error);
      if (ctx) {
        await restaurar(t, ctx).catch((err) => avisar(t, `No se pudo volver a tu rama: ${err.message}`));
      }
      if (!cancelado) avisoWindows(t, 'fallo');
    }
  } finally {
    tareas.guardar(t);
    activos.delete(t.proyecto);
    setImmediate(programar);
  }
}

function programar() {
  if (deteniendo || Date.now() < pausaHasta) return;
  const enCola = tareas.listar().filter((t) => t.estado === 'en_cola').reverse(); // la más antigua primero
  for (const t of enCola) {
    if (activos.size >= config.maxParalelo) return;
    if (!activos.has(t.proyecto)) correr(t);
  }
}

// ---------- Pausas por límite de uso y continuación ----------

function pausarCola(hasta) {
  if (hasta <= pausaHasta) return;
  pausaHasta = hasta;
  tareas.bus.emit('evento', { tipo: 'pausa', hasta: new Date(pausaHasta).toISOString() });
}

const estadoPausa = () => (pausaHasta > Date.now() ? new Date(pausaHasta).toISOString() : null);

// Deja la tarea lista para seguir desde donde quedó, sin repetir lo que ya estaba hecho.
function prepararReanudacion(t) {
  // Primero se mira dónde se cortó (antes de limpiar el estado de las etapas).
  const planListo = Boolean(t.plan) && t.etapas.planificar.estado === 'ok';
  const cortadaCorrigiendo = t.etapas.revisar.estado === 'error' && t.etapas.verificar.estado === 'ok';
  if (!t.correccionPendiente && cortadaCorrigiendo && t.revisiones.length && t.verificaciones.length) {
    // Tareas guardadas por versiones anteriores del panel, que no anotaban la corrección pendiente.
    const revision = t.revisiones[t.revisiones.length - 1];
    const qa = t.verificaciones[t.verificaciones.length - 1];
    const { texto } = pendientesDeRonda(t, revision, qa);
    if (texto) t.correccionPendiente = { etiqueta: revision.etiqueta || 'Ronda anterior', pendientes: texto };
  }
  for (const e of Object.values(t.etapas)) {
    if (['en_curso', 'error', 'cancelada', 'pausada'].includes(e.estado)) e.estado = 'pendiente';
  }
  t.error = null;
  t.reanudarDesde = null;
  t.etapaActual = null;
  t.reanudaciones += 1;
  if (!planListo) {
    t.fase = 'analisis'; // la investigación, si ya existía, se reutiliza
  } else if (t.fase === 'analisis') {
    if (config.aprobarPlan && t.etapas.aprobar.estado !== 'ok') {
      // El plan ya estaba hecho: se vuelve a esperar tu aprobación sin gastar en agentes.
      t.etapas.aprobar = { estado: 'en_curso', inicio: ahora() };
      t.etapaActual = 'aprobar';
      t.estado = 'esperando_aprobacion';
      return;
    }
    t.fase = 'implementacion';
  }
  t.estado = 'en_cola';
}

function revisarPausas() {
  const ahoraMs = Date.now();
  if (pausaHasta && ahoraMs >= pausaHasta) {
    pausaHasta = 0;
    tareas.bus.emit('evento', { tipo: 'pausa', hasta: null });
  }
  for (const t of tareas.listar()) {
    if (t.estado !== 'pausada' || !t.reanudarDesde || new Date(t.reanudarDesde).getTime() > ahoraMs) continue;
    tareas.registrar(t.id, t.etapaActual || 'finalizar', 'info', 'Se reinició el límite de uso: la tarea continúa desde donde quedó.');
    prepararReanudacion(t);
    tareas.guardar(t);
  }
  programar();
}

// Al arrancar el panel: respeta las pausas pendientes y revisa cada 30 s si ya se puede continuar.
function iniciar() {
  for (const t of tareas.listar()) {
    if (t.estado === 'pausada' && t.reanudarDesde) pausarCola(new Date(t.reanudarDesde).getTime());
  }
  setInterval(revisarPausas, 30000).unref();
  revisarPausas();
}

async function continuar(id) {
  const t = obtenerTarea(id);
  if (['en_cola', 'ejecutando', 'esperando_aprobacion'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea ya está activa.');
  if (['completada', 'fusionada'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea ya terminó. Para cambiar algo usa "Pedir ajuste".');
  if (t.estado === 'interrumpida') {
    // El panel se cerró a mitad: primero se guarda lo hecho y el proyecto vuelve a tu rama.
    if (ocupado(t.proyecto)) throw new ErrorHttp(409, 'Hay otra tarea trabajando en este proyecto.');
    await restaurarTrasCorte(t);
  }
  if (t.estado === 'pausada' && pausaHasta) {
    // Decidiste no esperar el reinicio: si el límite sigue activo, la tarea se volverá a pausar.
    pausaHasta = 0;
    tareas.bus.emit('evento', { tipo: 'pausa', hasta: null });
  }
  tareas.registrar(t.id, t.etapaActual || 'finalizar', 'info', 'Continuando desde donde quedó.');
  prepararReanudacion(t);
  tareas.guardar(t);
  setImmediate(programar);
}

// ---------- Acciones que llegan desde la página ----------

function obtenerTarea(id) {
  const t = tareas.obtener(id);
  if (!t) throw new ErrorHttp(404, 'La tarea no existe.');
  return t;
}

// Capturas enviadas por la página ("data:image/...;base64,..."): se validan todas antes de crear nada.
function leerCapturas(lista) {
  const buffers = (Array.isArray(lista) ? lista : []).map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  return buffers;
}

// notas: { [iid]: { texto, imagenes } } con información adicional que agregaste a cada issue al elegirlo.
async function encolar({ proyecto: nombre, ramaBase, iids = [], manual, notas = {} }) {
  const p = proyectos.obtener(nombre);
  const base = ramaBase || await git.ramaActual(p.dir);
  if (base === 'HEAD' || !(await git.existeRama(p.dir, base))) {
    throw new ErrorHttp(400, `La rama base "${base}" no existe en ${nombre}.`);
  }
  const activasPorIssue = new Set(tareas.listar({ proyecto: nombre })
    .filter((t) => ESTADOS_ACTIVOS.includes(t.estado) && t.issue.iid)
    .map((t) => t.issue.iid));
  const creadas = [];
  const omitidas = [];
  // Las notas se validan antes de crear tareas, para no dejar una a medias si una captura no sirve.
  const notasPorIssue = new Map(iids.map((iid) => {
    const n = (notas && notas[iid]) || {};
    return [Number(iid), { texto: String(n.texto || '').trim(), capturas: leerCapturas(n.imagenes) }];
  }));
  for (const iid of iids) {
    if (activasPorIssue.has(Number(iid))) {
      omitidas.push(`#${iid} ya tiene una tarea en curso`);
      continue;
    }
    const issue = await gitlab.obtenerIssue(p.remoto, iid);
    const nota = notasPorIssue.get(Number(iid));
    if (nota.texto) issue.notaUsuario = nota.texto;
    const t = tareas.crear({ proyecto: nombre, origen: 'gitlab', issue, ramaBase: base, rama: `ia/${issue.iid}-${slug(issue.titulo)}` });
    if (nota.capturas.length) {
      t.imagenesNota = nota.capturas.map((b, n) => ({ archivo: adjuntos.guardar(t.id, `nota-${n + 1}`, b), nombre: `captura ${n + 1}` }));
      tareas.guardar(t);
    }
    creadas.push(t);
  }
  if (manual && String(manual.titulo || '').trim()) {
    // Las capturas se validan antes de crear la tarea.
    const capturas = (Array.isArray(manual.imagenes) ? manual.imagenes : [])
      .map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
    if (capturas.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
    const issue = {
      iid: null,
      titulo: manual.titulo.trim(),
      descripcion: String(manual.descripcion || '').trim(),
      // "feature" o "fix" si lo elegiste; si no, lo decide el análisis según lo que haya que hacer.
      tipoCommit: PREFIJO_PETICION[manual.tipo] ? manual.tipo : null,
      etiquetas: [],
      url: null,
      comentarios: [],
    };
    const t = tareas.crear({ proyecto: nombre, origen: 'manual', issue, ramaBase: base, rama: `ia/${issue.tipoCommit || 'peticion'}-${slug(issue.titulo)}` });
    if (capturas.length) {
      t.imagenesIssue = capturas.map((b, n) => ({ archivo: adjuntos.guardar(t.id, `peticion-${n + 1}`, b), nombre: `captura ${n + 1} de la petición`, url: null }));
      tareas.guardar(t);
    }
    creadas.push(t);
  }
  setImmediate(programar);
  return { creadas: creadas.map(tareas.resumen), omitidas };
}

function aprobar(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'esperando_aprobacion') throw new ErrorHttp(400, 'La tarea no está esperando aprobación.');
  t.etapas.aprobar = { ...t.etapas.aprobar, estado: 'ok', fin: ahora() };
  t.fase = 'implementacion';
  t.estado = 'en_cola';
  t.etapaActual = null;
  tareas.registrar(t.id, 'aprobar', 'info', 'Plan aprobado.');
  tareas.guardar(t);
  setImmediate(programar);
}

function replanificar(id, comentario) {
  const t = obtenerTarea(id);
  if (t.estado !== 'esperando_aprobacion') throw new ErrorHttp(400, 'Solo se puede pedir cambios a un plan que espera aprobación.');
  if (!String(comentario || '').trim()) throw new ErrorHttp(400, 'Escribe qué quieres cambiar del plan.');
  t.comentarioPlan = String(comentario).trim();
  t.historialPlan.push(t.comentarioPlan);
  t.etapas.planificar = { estado: 'pendiente' };
  t.etapas.aprobar = { estado: 'pendiente' };
  t.fase = 'analisis';
  t.estado = 'en_cola';
  t.etapaActual = null;
  tareas.registrar(t.id, 'aprobar', 'info', `Pediste cambios al plan: ${t.comentarioPlan}`);
  tareas.guardar(t);
  setImmediate(programar);
}

function cancelar(id) {
  const t = obtenerTarea(id);
  const activo = activos.get(t.proyecto);
  if (activo && activo.id === id) {
    tareas.registrar(t.id, t.etapaActual || 'finalizar', 'aviso', 'Cancelando…');
    activo.motivo = 'Cancelada por el usuario.';
    activo.controlador.abort();
    return;
  }
  if (!['en_cola', 'esperando_aprobacion', 'pausada'].includes(t.estado)) throw new ErrorHttp(400, 'La tarea no está activa.');
  for (const e of Object.values(t.etapas)) if (e.estado === 'en_curso') e.estado = 'cancelada';
  t.estado = 'cancelada';
  t.error = 'Cancelada por el usuario.';
  t.etapaActual = null;
  tareas.guardar(t);
}

async function reintentar(id) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'La tarea todavía está activa.');
  // La nueva tarea conserva lo que agregaste (texto y capturas).
  const comoDataUrl = (archivo) => {
    try {
      const { contenido, tipo } = adjuntos.leer(t.id, archivo);
      return `data:${tipo};base64,${contenido.toString('base64')}`;
    } catch { return null; }
  };
  if (t.origen === 'gitlab') {
    const imagenes = (t.imagenesNota || []).map((img) => comoDataUrl(img.archivo)).filter(Boolean);
    return encolar({ proyecto: t.proyecto, ramaBase: t.ramaBase, iids: [t.issue.iid], notas: { [t.issue.iid]: { texto: t.issue.notaUsuario || '', imagenes } } });
  }
  const imagenes = (t.imagenesIssue || []).map((img) => comoDataUrl(img.archivo)).filter(Boolean);
  return encolar({ proyecto: t.proyecto, ramaBase: t.ramaBase, manual: { titulo: t.issue.titulo, descripcion: t.issue.descripcion, tipo: t.issue.tipoCommit || '', imagenes } });
}

// El panel se cerró con la IA trabajando en la rama.
async function restaurarTrasCorte(t) {
  await restaurar(t, { ...prepararContexto(t), enRama: true });
}

async function restaurarInterrumpida(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'interrumpida') throw new ErrorHttp(400, 'Solo se restauran tareas interrumpidas.');
  if (ocupado(t.proyecto)) throw new ErrorHttp(409, 'Hay otra tarea trabajando en este proyecto.');
  await restaurarTrasCorte(t);
  t.estado = 'cancelada';
  t.error = t.ramaCreada
    ? `Se interrumpió al cerrarse el panel. El proyecto volvió a tu rama; lo que alcanzó a hacer quedó en ${t.rama}.`
    : 'Se interrumpió al cerrarse el panel. El proyecto volvió a tu rama.';
  tareas.guardar(t);
}

function eliminar(id) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'Cancela la tarea antes de borrarla.');
  tareas.eliminar(id);
  adjuntos.eliminarDeTarea(id);
  apiPdf.eliminarRespaldos(id);
}

// Cambia la rama de la que parte una tarea que todavía no creó su rama, y la vuelve a analizar desde ahí
// (lo analizado contra la rama anterior no sirve). Conserva el issue, tus notas y tus capturas.
async function cambiarRamaBase(id, rama) {
  const t = obtenerTarea(id);
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'Espera a que la tarea termine o cancélala.');
  if (t.ramaCreada) throw new ErrorHttp(400, `La tarea ya trabajó en ${t.rama}: para partir de otra rama usa "Repetir" con esa rama base.`);
  const nueva = String(rama || '').trim();
  const p = proyectos.obtener(t.proyecto);
  if (!nueva || nueva.startsWith('ia/') || !(await git.existeRama(p.dir, nueva))) throw new ErrorHttp(400, `La rama "${nueva}" no existe en ${t.proyecto}.`);
  const anterior = t.ramaBase;
  t.ramaBase = nueva;
  t.investigacion = null;
  t.plan = null;
  t.pasos = [];
  t.sesionAnalisis = null;
  for (const e of Object.keys(t.etapas)) t.etapas[e] = { estado: 'pendiente' };
  t.fase = 'analisis';
  t.estado = 'en_cola';
  t.error = null;
  t.etapaActual = null;
  tareas.registrar(t.id, 'investigar', 'info', `Rama base cambiada de ${anterior} a ${nueva}: se vuelve a analizar desde ahí.`);
  tareas.guardar(t);
  setImmediate(programar);
  return { ramaBase: nueva };
}

function exigirRevisable(t) {
  if (ESTADOS_ACTIVOS.includes(t.estado)) throw new ErrorHttp(400, 'Espera a que la tarea termine.');
  if (!t.ramaCreada || !t.plan) throw new ErrorHttp(400, 'Esta tarea no tiene una rama que revisar.');
}

function agregarComentario(id, textoComentario) {
  const t = obtenerTarea(id);
  exigirRevisable(t);
  const limpio = String(textoComentario || '').trim();
  if (!limpio) throw new ErrorHttp(400, 'Escribe el comentario.');
  const siguiente = t.comentarios.reduce((max, c) => Math.max(max, Number(String(c.id).slice(1)) || 0), 0) + 1;
  const comentario = { id: `c${siguiente}`, texto: limpio, estado: 'pendiente', respuesta: null, ronda: null, fecha: ahora() };
  t.comentarios.push(comentario);
  tareas.guardar(t);
  return comentario;
}

function quitarComentario(id, idComentario) {
  const t = obtenerTarea(id);
  const c = t.comentarios.find((x) => x.id === idComentario);
  if (!c) throw new ErrorHttp(404, 'El comentario no existe.');
  if (c.estado !== 'pendiente') throw new ErrorHttp(400, 'Solo se pueden quitar comentarios que la IA aún no atendió.');
  t.comentarios = t.comentarios.filter((x) => x.id !== idComentario);
  tareas.guardar(t);
}

function atenderComentarios(id) {
  const t = obtenerTarea(id);
  exigirRevisable(t);
  if (!t.comentarios.some((c) => c.estado === 'pendiente')) throw new ErrorHttp(400, 'No hay comentarios pendientes.');
  for (const etapaId of ['comentarios', 'probar', 'revisar', 'verificar', 'guia', 'lecciones', 'finalizar']) {
    t.etapas[etapaId] = { estado: 'pendiente' };
  }
  t.fase = 'comentarios';
  t.estado = 'en_cola';
  t.error = null;
  t.etapaActual = null;
  tareas.registrar(t.id, 'comentarios', 'info', 'Comentarios enviados a la IA.');
  tareas.guardar(t);
  setImmediate(programar);
}

// "Pedir ajuste": lo que está mal o falta (con capturas, si quieres) y la IA lo corrige de inmediato en la
// misma rama. Sin límite de rondas ni de texto.
function pedirAjuste(id, texto, imagenes = []) {
  const t = obtenerTarea(id);
  if (t.estado === 'fusionada') {
    throw new ErrorHttp(400, `Ya está fusionada en ${t.fusion.base}. Pulsa "Deshacer fusión" para poder ajustarla.`);
  }
  exigirRevisable(t);
  const limpio = String(texto || '').trim();
  const lista = Array.isArray(imagenes) ? imagenes : [];
  if (!limpio && !lista.length) throw new ErrorHttp(400, 'Escribe qué está mal o qué falta, o adjunta una captura.');
  // Se validan todas las imágenes antes de guardar nada.
  const buffers = lista.map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  const c = agregarComentario(id, limpio || 'Mira las capturas adjuntas: muestran lo que está mal o lo que falta.');
  c.imagenes = buffers.map((b, n) => adjuntos.guardar(t.id, `${c.id}-${n + 1}`, b));
  tareas.guardar(t);
  atenderComentarios(id);
  return c;
}

// ---------- Guía de diseño del proyecto ----------

// Un agente con rol de diseñador estudia las pantallas existentes y escribe la guía (solo lee). Corre aparte
// de las tareas: no toca la carpeta del proyecto ni la ocupa.
function generarGuiaDiseno(nombre) {
  const proyecto = proyectos.obtener(nombre);
  if (diseno.generando.has(nombre) && !diseno.generando.get(nombre).error) throw new ErrorHttp(409, 'La guía ya se está generando.');
  diseno.marcar(nombre, { inicio: Date.now() });
  (async () => {
    const cfg = configProyecto(nombre);
    const php = elegirPhp(proyecto.dir, cfg.php);
    let mapaProyecto = null;
    try { mapaProyecto = mapa.generar(proyecto); } catch { /* sin mapa, el agente busca solo */ }
    const ctx = { mapa: mapaProyecto };
    const r = await ejecutarAgente({
      cwd: proyecto.dir,
      prompt: plantilla('guia_diseno', {
        proyecto: `${nombre} (${proyecto.tipos.join(', ') || 'tipo no detectado'})`,
        reglas: plantilla('_reglas', { herramientas: textoHerramientas({ cwd: proyecto.dir }) }),
        mapa: textoMapa(ctx, true),
      }),
      modo: 'lectura',
      esquema: { type: 'object', properties: { guia: { type: 'string' }, referencias: { type: 'array', items: { type: 'string' } } }, required: ['guia', 'referencias'] },
      modelo: config.modelos.diseno || undefined,
      esfuerzo: config.esfuerzos.diseno || undefined,
      carpetasLectura: mapaProyecto ? [mapaProyecto.dir] : [],
      env: { ...entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), php && !php.error ? php.dir : null), PANEL_PROYECTO_DIR: proyecto.dir, PANEL_LARAGON_DIR: config.laragon },
    });
    if (!r.ok) throw new Error(r.limiteUso ? 'Se alcanzó el límite de uso de Claude; intenta más tarde.' : r.error);
    diseno.guardar(nombre, { texto: r.estructurado.guia, referencias: r.estructurado.referencias, origen: 'ia' });
    diseno.marcar(nombre, null);
  })().catch((e) => diseno.marcar(nombre, { error: `No se pudo generar la guía: ${e.message}` }));
}

// ---------- Preguntas sobre la rama (como una conversación de Claude Code en VS Code) ----------

// Lo que preguntaste antes de pedir el ajuste, para que el agente del ajuste entienda a qué te refieres.
function conversacionPrevia(t) {
  const respondidas = t.preguntas.filter((p) => p.estado === 'respondida').slice(-5);
  if (!respondidas.length) return '';
  return ['## Lo que el usuario preguntó sobre la rama antes de pedir el ajuste',
    ...respondidas.map((p) => `**Pregunta:** ${p.texto}\n**Respuesta:** ${recortar(p.respuesta, 1500)}`)].join('\n\n');
}

// Responde leyendo el código de la rama, sin tocar nada. Cada pregunta continúa la misma conversación.
function preguntar(id, texto, imagenes = []) {
  const t = obtenerTarea(id);
  if (!t.ramaCreada && !t.fusion) throw new ErrorHttp(400, 'Esta tarea todavía no tiene una rama sobre la que preguntar.');
  if (t.preguntas.some((p) => p.estado === 'pensando')) throw new ErrorHttp(409, 'Espera la respuesta anterior.');
  const limpio = String(texto || '').trim();
  const lista = Array.isArray(imagenes) ? imagenes : [];
  if (!limpio && !lista.length) throw new ErrorHttp(400, 'Escribe tu pregunta.');
  const buffers = lista.map((img) => adjuntos.desdeDataUrl(typeof img === 'string' ? img : img && img.datos));
  if (buffers.some((b) => !adjuntos.tipoImagen(b))) throw new ErrorHttp(400, 'Solo se pueden adjuntar imágenes PNG, JPG, GIF o WEBP.');
  const siguiente = t.preguntas.reduce((max, p) => Math.max(max, Number(String(p.id).slice(1)) || 0), 0) + 1;
  const p = { id: `p${siguiente}`, texto: limpio || 'Mira las capturas adjuntas.', estado: 'pensando', respuesta: null, fecha: ahora() };
  p.imagenes = buffers.map((b, n) => adjuntos.guardar(t.id, `${p.id}-${n + 1}`, b));
  t.preguntas.push(p);
  tareas.registrar(t.id, 'preguntar', 'info', `Pregunta: ${p.texto}`);
  tareas.guardar(t);
  responderPregunta(t, p).catch((e) => console.error(e));
  return p;
}

async function responderPregunta(t, p) {
  try {
    const ctx = prepararContexto(t);
    const rama = t.fusion ? t.fusion.base : t.rama;
    const texto = await agente(t, ctx, 'preguntar', {
      plantillaNombre: 'preguntar',
      guardarSesion: 'sesionPreguntas',
      continuar: t.sesionPreguntas || null,
      seguir: true,
      valores: {
        plan: t.plan ? planMarkdown(t.plan) : '(sin plan)',
        rama,
        cambios_api: await apiPdf.textoCambios(t, 20000),
        pregunta: `${p.texto}${(p.imagenes || []).length ? `\n(Adjuntó ${p.imagenes.length} captura(s); van al final de este mensaje.)` : ''}`,
      },
    });
    p.estado = 'respondida';
    p.respuesta = texto;
  } catch (e) {
    p.estado = 'error';
    p.respuesta = e instanceof LimiteUso
      ? `Se alcanzó el límite de uso de Claude${e.hasta ? `; vuelve a preguntar ${horaLocal(e.hasta)}` : ''}.`
      : `No se pudo responder: ${e.message}`;
  }
  tareas.registrar(t.id, 'preguntar', p.estado === 'respondida' ? 'info' : 'aviso', p.estado === 'respondida' ? 'Pregunta respondida.' : p.respuesta);
  tareas.guardar(t);
}

// ---------- Fusionar en tu rama (todo local; subirla es cosa tuya) ----------

function contextoLigero(t) {
  const proyecto = proyectos.obtener(t.proyecto);
  const cfg = configProyecto(t.proyecto);
  const php = elegirPhp(proyecto.dir, cfg.php);
  const phpDir = php && !php.error ? php.dir : null;
  return { proyecto, cfg, cwd: proyecto.dir, env: entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), phpDir) };
}

// Aparta el proyecto mientras el panel mueve ramas, para que ninguna tarea arranque en medio.
async function conProyectoReservado(t, fn) {
  if (ocupado(t.proyecto)) throw new ErrorHttp(409, 'La IA está trabajando en este proyecto. Espera a que termine.');
  activos.set(t.proyecto, { id: t.id, controlador: new AbortController(), motivo: null });
  try {
    return await fn();
  } finally {
    activos.delete(t.proyecto);
    setImmediate(programar);
  }
}

// Si lo único sin commitear en el proyecto es lo compilado del front (por ejemplo, porque compilaste para
// probar), se descarta para poder cambiar de rama: cada rama del panel ya trae su compilación.
async function descartarCompilados(nombre) {
  const proyecto = proyectos.obtener(nombre);
  const ctx = { cfg: configProyecto(nombre), cwd: proyecto.dir };
  if (!ctx.cfg.compilar) return [];
  const { cambios } = await git.estado(ctx.cwd);
  if (!cambios.length || !cambios.every((f) => esSalida(ctx, f))) return [];
  await git.descartar(ctx.cwd, cambios);
  return cambios;
}

// Lleva la rama a tu rama base como un solo commit "Issue | #123 | explicación breve", igual que si lo
// hubieras hecho tú: la une, la pone al día si tu rama avanzó, recompila el front si hace falta y avanza
// tu rama hasta ese commit (fast-forward). No sube nada: eso lo haces con git push.
async function fusionar(id) {
  const t = obtenerTarea(id);
  if (t.estado === 'fusionada') throw new ErrorHttp(400, `Ya está fusionada en ${t.fusion.base}.`);
  if (t.estado !== 'completada') throw new ErrorHttp(400, 'Solo se puede fusionar una tarea terminada ("Lista para probar").');
  if (!t.ramaCreada) throw new ErrorHttp(400, 'Esta tarea ya no tiene rama.');
  return conProyectoReservado(t, async () => {
    const ctx = contextoLigero(t);
    const { cwd } = ctx;
    const base = t.ramaBase;
    if (!(await git.existeRama(cwd, t.rama))) throw new ErrorHttp(400, `La rama ${t.rama} ya no existe.`);
    if (!(await git.existeRama(cwd, base))) throw new ErrorHttp(400, `La rama ${base} ya no existe.`);
    await limpiarCompilados(t, ctx);
    const { cambios } = await git.estado(cwd);
    if (cambios.length) {
      throw new ErrorHttp(409, `No se puede fusionar: ${t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear (${cambios.slice(0, 3).join(', ')}${cambios.length > 3 ? '…' : ''}). Haz commit o stash primero.`);
    }
    if (!(await git.contarCommits(cwd, base, t.rama))) {
      throw new ErrorHttp(400, apiPdf.tieneCambios(t)
        ? 'Esta tarea solo cambió el API: no hay nada que fusionar en el proyecto. El commit del API lo haces tú.'
        : `La rama no tiene nada que no esté ya en ${base}.`);
    }
    const anterior = await git.sha(cwd, base);
    tareas.registrar(t.id, 'finalizar', 'info', `Fusionando ${t.rama} en ${base}…`);
    await git.cambiar(cwd, t.rama);

    // 1. Un solo commit con tu formato.
    const asunto = asuntoIssue(t);
    const actuales = await git.commits(cwd, base, t.rama);
    // También se rehace si el commit trae descripción (versiones anteriores del panel la agregaban).
    if (actuales.length > 1 || actuales[0].mensaje !== asunto || await git.tieneDescripcion(cwd, t.rama)) {
      await git.unificar(cwd, base, asunto, cuerpoCommit(t));
      tareas.registrar(t.id, 'finalizar', 'commit', `${await git.shaActual(cwd)} ${asunto}${actuales.length > 1 ? ` (une ${actuales.length} commits)` : ''}`);
    }

    // 2. Si tu rama avanzó desde que empezó la tarea, el commit se pone encima de lo nuevo.
    let recompilar = false;
    if ((await git.baseComun(cwd, base, 'HEAD')) !== anterior) {
      const r = await git.rebasar(cwd, base, (f) => esSalida(ctx, f));
      if (!r.ok) {
        throw new ErrorHttp(409, `${base} tiene cambios nuevos que chocan con esta rama en: ${r.conflictos.join(', ')}. No se fusionó nada: resuélvelo a mano (en ${t.rama}: git rebase ${base}) y vuelve a pulsar Fusionar.`);
      }
      recompilar = true; // las fuentes del front ahora incluyen lo nuevo de la base
      tareas.registrar(t.id, 'finalizar', 'info', `La rama se puso al día con ${base}${r.resueltos.length ? ` (lo compilado se vuelve a generar: ${r.resueltos.join(', ')})` : ''}.`);
    }

    // 3. Lo compilado del front tiene que corresponder exactamente a las fuentes que se fusionan.
    if (ctx.cfg.compilar && !t.compilacionDesactivada) {
      const fuentes = fuentesFront(ctx, await git.archivosCambiados(cwd, base, 'HEAD'));
      if (fuentes.length && (recompilar || firmaFuentes(cwd, fuentes) !== t.firmaCompilada)) {
        tareas.registrar(t.id, 'finalizar', 'herramienta', `$ ${ctx.cfg.compilar}`);
        const c = await ejecutarCompilacion(ctx, fuentes);
        const { cambios: generados } = await git.estado(cwd);
        const salidas = generados.filter((f) => esSalida(ctx, f));
        if (!c.ok) {
          if (salidas.length) await git.descartar(cwd, salidas);
          throw new ErrorHttp(500, `No se fusionó: el front no compila (${ctx.cfg.compilar}). ${erroresDeCompilacion(c.salida).slice(0, 500)}`);
        }
        t.firmaCompilada = firmaFuentes(cwd, fuentes);
        if (salidas.length && await git.enmendar(cwd, salidas)) {
          tareas.registrar(t.id, 'finalizar', 'info', `Front compilado en ${c.segundos} s e incluido en el commit.`);
        }
      }
    }

    // 4. Tu rama avanza hasta ese commit. El proyecto queda en tu rama, con el cambio incluido.
    const commit = await git.sha(cwd, 'HEAD');
    await git.moverRama(cwd, base, commit, anterior);
    await git.cambiar(cwd, base);
    tareas.recordarRamaAntesDeProbar(t.proyecto, null);
    const corto = await git.shaActual(cwd);
    t.fusion = { base, commit, corto, anterior, asunto, fecha: ahora(), subida: false };
    t.commitsTrabajo.push(...t.commits.filter((c) => !t.commitsTrabajo.some((x) => x.sha === c.sha)));
    t.commits = [{ sha: corto, mensaje: asunto, etapa: 'fusionar', fecha: ahora() }];
    t.estado = 'fusionada';
    if (t.entrega) t.entrega.comandos = `git push origin ${base}`;
    tareas.registrar(t.id, 'finalizar', 'fin', `Fusionada en ${base}: ${corto} ${asunto}. Para subirla: git push origin ${base}`);
    tareas.guardar(t);
    return { base, commit: corto, asunto, comando: `git push origin ${base}` };
  });
}

// Devuelve el commit a la rama de la IA y tu rama a donde estaba (solo si todavía no lo subiste).
async function deshacerFusion(id) {
  const t = obtenerTarea(id);
  if (t.estado !== 'fusionada' || !t.fusion) throw new ErrorHttp(400, 'Esta tarea no está fusionada.');
  return conProyectoReservado(t, async () => {
    const ctx = contextoLigero(t);
    const { cwd } = ctx;
    const { base, commit, anterior } = t.fusion;
    if ((await git.sha(cwd, base)) !== commit) {
      throw new ErrorHttp(409, `${base} ya tiene otros commits después de la fusión; deshazla a mano si hace falta.`);
    }
    if (await git.estaEnRemoto(cwd, commit)) {
      t.fusion.subida = true;
      tareas.guardar(t);
      throw new ErrorHttp(409, 'Ese commit ya se subió: deshacerlo desde aquí dejaría tu rama distinta de GitLab.');
    }
    await limpiarCompilados(t, ctx);
    const { cambios } = await git.estado(cwd);
    if (cambios.length) throw new ErrorHttp(409, `No se puede deshacer: ${t.proyecto} tiene ${cambios.length} archivo(s) con cambios sin commitear.`);
    // El proyecto pasa a la rama de la IA (mismo contenido, no cambia ningún archivo) y tu rama vuelve atrás.
    if ((await git.sha(cwd, t.rama)) === commit) {
      await git.cambiar(cwd, t.rama);
    } else {
      // La rama de la IA ya no está en ese commit (la borraste o cambió): se crea otra ahí.
      let nombre = t.rama;
      for (let n = 2; await git.existeRama(cwd, nombre); n++) nombre = `${t.rama}-${n}`;
      await git.crearRama(cwd, nombre, commit);
      t.rama = nombre;
    }
    await git.moverRama(cwd, base, anterior, commit);
    tareas.recordarRamaAntesDeProbar(t.proyecto, base);
    t.ramaCreada = true;
    t.estado = 'completada';
    t.fusion = null;
    tareas.registrar(t.id, 'finalizar', 'info', `Fusión deshecha: ${base} volvió a como estaba y el proyecto quedó en ${t.rama} para seguir ajustándola.`);
    tareas.guardar(t);
    return { rama: t.rama, base };
  });
}

// Devuelve los archivos del API (el que se sube y su copia local) a como estaban antes de la tarea. No toca lo que cambiaste después.
async function quitarCambiosApi(id) {
  const t = obtenerTarea(id);
  if (!apiPdf.tieneCambios(t)) throw new ErrorHttp(400, 'Esta tarea no dejó cambios en el API.');
  return conProyectoReservado(t, async () => {
    let r;
    try {
      r = await apiPdf.quitar(t);
    } catch (e) {
      throw new ErrorHttp(409, e.message);
    }
    if (r.revertidos.length) tareas.registrar(t.id, 'finalizar', 'info', `Volvieron a como estaban: ${r.revertidos.join(', ')}`);
    if (r.omitidos.length) tareas.registrar(t.id, 'finalizar', 'aviso', `No se tocaron: ${r.omitidos.join(', ')}`);
    tareas.guardar(t);
    return r;
  });
}

// Marca como subida una fusión cuando git ya ve el commit en el remoto (después de tu git push).
async function revisarSubida(t) {
  if (t.estado !== 'fusionada' || !t.fusion || t.fusion.subida) return;
  try {
    const cwd = proyectos.obtener(t.proyecto).dir;
    if (await git.estaEnRemoto(cwd, t.fusion.commit)) {
      t.fusion.subida = true;
      tareas.registrar(t.id, 'finalizar', 'info', `Subida: ${t.fusion.base} ya tiene el commit en el remoto.`);
      tareas.guardar(t);
    }
  } catch { /* el proyecto pudo desaparecer */ }
}

// Al cerrar el panel: detiene los agentes; cada tarea guarda lo hecho en su rama y devuelve el proyecto a la rama del usuario.
function detenerTodo(motivo) {
  deteniendo = true;
  for (const activo of activos.values()) {
    activo.motivo = motivo;
    activo.controlador.abort();
  }
  return activos.size;
}

async function esperarInactivo(maxMs) {
  const limite = Date.now() + maxMs;
  while (activos.size && Date.now() < limite) await new Promise((r) => setTimeout(r, 200));
  return activos.size === 0;
}

module.exports = {
  iniciar, programar, ocupado, tareaActiva, urlLocal, detenerTodo, esperarInactivo, estadoPausa,
  encolar, aprobar, replanificar, cancelar, reintentar, continuar, restaurarInterrumpida, eliminar,
  agregarComentario, quitarComentario, atenderComentarios, pedirAjuste,
  fusionar, deshacerFusion, revisarSubida, descartarCompilados, quitarCambiosApi, asuntoIssue, preguntar, generarGuiaDiseno, cambiarRamaBase,
  prepararReanudacion, quitarArchivosNuevos, contextoTarea, imagenesDelAgente, // expuestas para poder probarlas por separado
};
