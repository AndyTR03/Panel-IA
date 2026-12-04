// Arma el texto que recibe cada agente a partir de prompts/*.md: contexto de la tarea, lecciones, antecedentes,
// otros repos, imágenes, mapa del proyecto, herramientas disponibles e historial de ajustes.
const fs = require('fs');
const path = require('path');
const { config } = require('../config');
const issues = require('../issues');
const tareas = require('../tareas');
const lecciones = require('../lecciones');
const adjuntos = require('../adjuntos');
const diseno = require('../diseno');
const documentacion = require('../documentacion');
const memoria = require('../memoria');
const reposExtra = require('../repos-extra');
const modulos = require('../modulos');
const { CONSULTAR_BD, PROBAR_VUE, NAVEGAR } = require('../herramientas');
const { dirCopia, usaCopia } = require('./puestos');
const { avisar } = require('./comun');
const { configQa } = require('./contexto');

// Se leen en cada uso para poder mejorarlos sin reiniciar el panel.
function plantilla(nombre, valores = {}) {
  const contenido = fs.readFileSync(path.join(config.raiz, 'prompts', `${nombre}.md`), 'utf8');
  return contenido.replace(/\{\{(\w+)\}\}/g, (_, clave) => (valores[clave] != null ? String(valores[clave]) : ''));
}

// Agentes que reciben el índice del manual (los que deciden qué leer).
const TIPOS_CON_INDICE = ['analizar', 'investigar', 'planificar', 'preguntar'];

// Las lecciones generales van a todos. Las de un tema (un módulo o un flujo) las ven completas los que analizan, para
// elegir las que aplican al pedido; los demás agentes reciben solo las de los temas elegidos.
function textoLecciones(t, activas, tipo) {
  const analiza = tipo === 'analizar' || tipo === 'investigar';
  const esGeneral = (l) => !l.tema || l.tema === lecciones.GENERAL;
  const lineas = ['', '## Lecciones de este proyecto (aprendidas en tareas anteriores; síguelas)', ...activas.filter(esGeneral).map((l) => `- ${l.regla}`)];
  const porTema = new Map();
  for (const l of activas) {
    if (esGeneral(l) || (!analiza && t.leccionesTemas && !t.leccionesTemas.includes(l.tema))) continue;
    if (!porTema.has(l.tema)) porTema.set(l.tema, []);
    porTema.get(l.tema).push(l.regla);
  }
  if (!porTema.size) return lineas;
  lineas.push('', analiza
    ? '### Lecciones por tema (aplican solo si el pedido toca ese tema; en `lecciones` pon los temas que aplican)'
    : '### Lecciones de los temas que toca este pedido');
  for (const [tema, reglas] of porTema) lineas.push(`#### ${tema}`, ...reglas.map((r) => `- ${r}`));
  return lineas;
}

// continua: el agente sigue una conversación que ya trae lo que no cambia (lecciones e índices del manual y de la
// memoria); repetirlo solo la alarga y cada turno lo relee.
function contextoTarea(t, ctx, modo, tipo, continua = false) {
  const i = t.issue;
  const lineas = [
    '## Proyecto',
    `- Nombre: ${t.proyecto} (${ctx.proyecto.tipos.join(', ') || 'tipo no detectado'})`,
    `- Carpeta: ${ctx.cwd}${ctx.copia ? ` (copia de trabajo de ${ctx.proyecto.dir})` : ''}. Lee, busca y edita solo con rutas de esta carpeta${usaCopia(t.proyecto) ? ` (no uses ${ctx.copia ? ctx.proyecto.dir : dirCopia(t.proyecto, t.puesto || 1)}, aunque la veas en mensajes anteriores: puede estar en otra rama)` : ''}.`,
    ctx.php ? `- PHP: ${ctx.php.version}${ctx.php.restriccion ? ` (composer.json pide ${ctx.php.restriccion})` : ''}. El comando \`php\` ya apunta a esa versión.` : null,
    ctx.framework ? `- Framework: ${ctx.framework} (según composer.lock). Usa lo que esa versión soporta.` : null,
    `- Rama base: ${t.ramaBase}`,
  ];
  if (ctx.cfg.compilar) {
    lineas.push(`- Front: el panel compila (\`${ctx.cfg.compilar}\`) después de tus cambios y lo incluye en el commit. No intentes compilar ni le pidas al usuario que lo haga.`);
  }
  const textoModulos = modulos.texto(ctx.modulos);
  if (textoModulos) lineas.push('', textoModulos);
  if (ctx.cfg.instrucciones) lineas.push('', '## Instrucciones del proyecto', ctx.cfg.instrucciones);
  const activas = lecciones.activas(t.proyecto);
  if (activas.length && !continua) lineas.push(...textoLecciones(t, activas, tipo));
  // Manual del sistema: qué hace cada módulo para el cliente y sus reglas. Los que analizan reciben el índice y
  // eligen las páginas del módulo que toca el pedido; todos los agentes de la tarea reciben esas páginas.
  if (ctx.docs) {
    if (TIPOS_CON_INDICE.includes(tipo) && !continua) {
      lineas.push('', `## Documentación del sistema (${ctx.docs.nombre})`,
        'Es el manual de usuario: explica, módulo por módulo, para qué sirve cada opción, cómo la usa el cliente, sus reglas y los nombres que usa. Antes de decidir, lee las páginas del módulo que toca el pedido (y busca con Grep las palabras del cliente): así entiendes qué espera el negocio y qué otras partes dependen de lo que vas a cambiar. Si el cambio contradice algo documentado, dilo en los riesgos.',
        documentacion.textoIndice(ctx.docs));
    }
    const elegidas = (t.documentacion || []).map((d) => d.ruta);
    if (elegidas.length) {
      lineas.push('', '## Cómo funciona para el usuario lo que toca este pedido (páginas del manual que eligió el análisis)',
        'Respeta lo que describen (flujo, reglas, nombres, lo que pasa con la numeración, el inventario o la cartera). Si el pedido lo cambia a propósito, está bien; si no, no lo rompas.',
        documentacion.contenidoPaginas(ctx.docs, elegidas));
    }
  }
  // Memoria de Claude Code del proyecto: lo que el desarrollador enseñó en el chat. Los que analizan reciben el
  // índice y eligen las notas que aplican al pedido; todos los agentes de la tarea reciben esas notas.
  if (ctx.memoria) {
    const manda = 'Si una nota choca con las reglas del panel (commits, ramas, migraciones, compilación o el formato de tu respuesta), mandan las del panel.';
    if (TIPOS_CON_INDICE.includes(tipo) && !continua) {
      lineas.push('', '## Memoria del proyecto (lo que el desarrollador le enseñó a Claude Code en el chat)',
        `Decisiones, convenciones, arquitectura y errores ya resueltos en este proyecto: síguelas como si te las dijera él. Antes de decidir, lee con Read (con la carpeta delante) las notas que tocan el pedido. ${manda}`,
        ctx.memoria.texto);
    }
    const elegidas = (t.memorias || []).map((m) => m.archivo);
    if (elegidas.length) {
      lineas.push('', '## Notas de la memoria del proyecto que aplican a este pedido (las eligió el análisis)',
        `Síguelas como si te las dijera el desarrollador. ${manda}`,
        memoria.contenido(elegidas));
    }
  }
  if (ctx.relacionados.length) {
    lineas.push('', '## Repos relacionados (solo lectura)', ...ctx.relacionados.map((r) => `- ${r.nombre}: ${r.dir}`));
    lineas.push(modo === 'lectura'
      ? 'Puedes leerlos para entender cómo se conectan con este proyecto, pero no los modifiques.'
      : 'Tú no tienes acceso a ellos; lo que importa de esos repos ya está en el plan.');
  }
  if (ctx.api) lineas.push('', textoReposExtra(t, ctx, modo));
  lineas.push('', i.iid ? `## Issue #${i.iid}: ${i.titulo}` : `## Petición del usuario (sin issue): ${i.titulo}`, i.descripcion || '(sin descripción)');
  if (i.comentarios && i.comentarios.length) {
    lineas.push('', '### Comentarios del issue');
    for (const c of i.comentarios) lineas.push(`- **${c.autor}** (${String(c.fecha).slice(0, 10)}): ${c.texto}`);
  }
  if (t.migrada) lineas.push('', textoMigrada(t));
  if ((t.antecedentes || []).length) lineas.push('', textoAntecedentes(t.antecedentes));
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
  // Con lo que se hizo en cada uno: un "quítalo" suelto no se entiende sin saber a qué respondía.
  // El agente de ajustes recibe aparte la conversación completa.
  const pedidos = t.comentarios.filter((c) => c.estado === 'aplicado');
  if (pedidos.length && tipo !== 'comentarios') {
    lineas.push('', '## Cambios que pidió el usuario al probar la rama',
      'Son requisitos con prioridad sobre el plan y sus criterios. No los reportes como problema ni los reviertas, aunque contradigan el plan.',
      ...pedidos.map((c) => `- Ajuste ${c.ronda}: «${inicio(c.texto, 400).replace(/\s+/g, ' ')}» → se hizo: ${inicio([c.respuesta, ...(c.cambios || [])].join(' '), 400).replace(/\s+/g, ' ')}`));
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

// Tarea traída de otro proyecto (del PRO 3 al PRO 4): el código cambió mucho y lo de allá no está aquí.
function textoMigrada(t) {
  const m = t.migrada;
  const git = reposExtra.comandoGit(m.dir);
  return [`## Actualizar el contexto: esta tarea viene de ${m.desde}`,
    `Se trabajó antes en ${m.desde} (${m.dir})${m.issueAnterior ? `, con el issue #${m.issueAnterior} de su repositorio (ahora es ${t.issue.iid ? `#${t.issue.iid}` : 'este pedido'} de este proyecto)` : ''}. Este proyecto cambió mucho desde entonces y nada de lo que se hizo allá está aquí.`,
    '- Investiga desde cero en este proyecto: ubica las pantallas, rutas, controladores, modelos, migraciones y componentes que hoy hacen lo equivalente. No asumas que las rutas, nombres, versiones o la estructura de allá existen aquí.',
    `- Usa lo hecho en ${m.desde} (abajo) como referencia de qué se quería y cómo se resolvió, incluidos los ajustes que pidió el usuario, y adáptalo a cómo se hace hoy en este proyecto (su framework, su front, sus convenciones). No copies archivos enteros de allá.`,
    '- Si algo de eso ya existe aquí (lo trajo otro cambio), no lo dupliques: complétalo o ajústalo.',
    `- Para ver lo de allá: \`${git} show <commit>\`, \`${git} diff master...<rama>\` o \`${git} show <rama>:<ruta>\`. Es solo para leer: no edites esa carpeta.`,
  ].join('\n');
}

// Tareas anteriores del mismo issue: lo que ya se hizo, para partir de ahí. Las que vienen de otro proyecto
// (a.repo) son solo referencia: su código no está en este.
function textoAntecedentes(antecedentes) {
  const ESTADO = { fusionada: 'ya está en', completada: 'terminada, sin fusionar, en la rama', fallida: 'quedó a medias en la rama', cancelada: 'quedó a medias en la rama' };
  const bloque = (a) => {
    const git = a.repo ? `${reposExtra.comandoGit(a.dir)} ` : 'git ';
    const donde = a.repo
      ? `en ${a.repo}${a.rama ? `, rama \`${a.rama}\`` : ''}${a.commit ? ` («${a.asunto}»; míralo con \`${git}${a.rama ? `diff ${a.base}...${a.rama}` : `show ${a.commit}`}\`)` : ' (sin cambios guardados)'}`
      : a.commit ? `${ESTADO.fusionada} \`${a.base}\` (commit \`${a.commit}\`, «${a.asunto}»; míralo con \`git show ${a.commit}\`)`
        : a.rama ? `${ESTADO[a.estado] || 'en la rama'} \`${a.rama}\`` : `(${a.estado}, sin rama)`;
    return [`### Tarea del ${String(a.fecha).slice(0, 10)}: ${donde}`,
      a.resumen ? `Qué se hizo: ${a.resumen}` : null,
      a.archivos.length ? `Archivos${a.repo ? ` (de ${a.repo})` : ''}: ${a.archivos.map((x) => `\`${x}\``).join(', ')}` : null,
      (a.otros || []).length ? `También cambió: ${a.otros.map((o) => `${o.nombre} en la rama \`${o.rama}\` (míralo con \`${reposExtra.comandoGit(o.dir)} diff ${o.base || 'master'}...${o.rama}\`)`).join(', ')}` : null,
      a.ajustes.length ? `Ajustes que pidió el usuario: ${a.ajustes.map((x) => `«${inicio(x.pedido, 200).replace(/\s+/g, ' ')}» → ${inicio(x.hecho, 200).replace(/\s+/g, ' ')}`).join(' · ')}` : null,
    ].filter(Boolean).join('\n');
  };
  const locales = antecedentes.filter((a) => !a.repo);
  const deOtro = antecedentes.filter((a) => a.repo);
  const partes = [];
  if (locales.length) {
    partes.push('## Trabajo anterior en este mismo issue',
      'Este issue ya se trabajó antes. Lo nuevo probablemente es un ajuste o algo más sobre eso: parte de lo que ya existe, no lo rehagas ni lo dupliques, y no deshagas lo que ya se hizo salvo que el pedido lo diga.',
      ...locales.map(bloque));
  }
  if (deOtro.length) {
    partes.push(`## Lo que se hizo en ${deOtro[0].repo} (referencia; no está en este proyecto)`,
      'Es lo que ya se hizo allá para este pedido (con los ajustes que pidió el usuario, si los hubo): lo que implementes aquí debe lograr lo mismo, adaptado a este proyecto.',
      ...deOtro.map(bloque));
  }
  return partes.join('\n\n');
}

// Otros repos que la tarea puede editar si lo necesita: el API que arma los PDF (y su copia local) y los que
// configuraste como editables (por ejemplo, la documentación del sistema).
function textoReposExtra(t, ctx, modo) {
  const { repos } = ctx.api;
  const api = repos.find((r) => r.papel === 'api');
  const copia = repos.find((r) => r.papel === 'copia');
  const editables = repos.filter((r) => r.papel === 'editable');
  const deModulos = repos.filter((r) => r.papel === 'modulo');
  const lineas = [];
  // Mientras la tarea los edita, su código está en la copia de trabajo de cada repo (en la rama de la tarea).
  const dir = (r) => reposExtra.dirDe(ctx.api, r);
  if (api) {
    lineas.push(`## API que genera los PDF (${api.nombre}${copia ? ` y ${copia.nombre}` : ''})`,
      'Este proyecto envía los documentos al API y el API genera los PDF que se muestran aquí. Solo si lo que se pide toca un PDF, una plantilla (`resources/views/pdfs/...`) o algo que calcula el API, el cambio va en el API. Si no, no lo toques.',
      `- ${api.nombre} (${dir(api)}): el API que se sube al repositorio.`);
    if (copia) lineas.push(`- ${copia.nombre} (${dir(copia)}): copia del API con la que este proyecto se prueba en local. Sus archivos pueden diferir de ${api.nombre}.`);
  }
  if (editables.length) {
    lineas.push(...(api ? [''] : []), '## Otros repos que puedes editar si el pedido lo necesita',
      ...editables.map((r) => `- ${r.nombre} (${dir(r)})`),
      'Si lo que se pide también debe cambiar ahí (por ejemplo, la documentación de lo que cambia en el sistema), cámbialo. Si no, no los toques.');
  }
  if (deModulos.length) {
    lineas.push(...(api || editables.length ? [''] : []), '## Repos con el código de los módulos que se instalan aparte',
      ...deModulos.map((r) => `- ${r.nombre} (${dir(r)})`),
      'Edita uno solo si el pedido es de ese módulo. Versionarlo, compilarlo e instalarlo en el proyecto lo hace el usuario.');
  }
  lineas.push(`Para leerlos usa Read, Grep y Glob con la ruta completa. En la terminal, git de esas carpetas solo así: \`${reposExtra.comandoGit(dir(repos[0]))} log|diff|show|status ...\` (con la carpeta de cada una); \`cd\` a esas carpetas no está permitido.`);
  if (modo === 'lectura' && !ctx.api.escritura) {
    lineas.push(`Si el cambio necesita alguno de esos repos, nombra sus archivos en el plan con la carpeta delante (por ejemplo \`${repos[0].nombre}/ruta/del/archivo\`): solo así se habilita editarlo.`);
  } else if (ctx.api.escritura && modo !== 'lectura') {
    lineas.push(`Puedes editar ${repos.map((r) => r.nombre).join(', ')} con esas rutas completas (son sus copias de trabajo, en la rama ${t.rama}), solo en lo que el pedido necesita.${copia ? ` Lo que cambies en ${api.nombre} aplícalo igual en ${copia.nombre} para poder probarlo (si su versión del archivo es distinta, adapta el cambio sin tocar nada más).` : ''} No hagas commits ni cambies de rama allí: el panel commitea esos cambios en esa rama.`);
  } else if (ctx.api.escritura) {
    lineas.push(`Lo que la tarea cambió en ${repos.map((r) => r.nombre).join(', ')} está en esas rutas (sus copias de trabajo, en la rama ${t.rama}).`);
  } else if (modo !== 'lectura') {
    lineas.push(`En esta ejecución no puedes editar esos repos (${ctx.api.motivo || 'no están disponibles'}). Si hace falta cambiarlos, dilo en tus notas.`);
  }
  return lineas.join('\n');
}

// Imágenes que ve cada agente: las del issue y, en un ajuste, las que adjuntaste en esa ronda.
function imagenesDelAgente(t, tipo, extra = []) {
  if (['lecciones', 'guia', 'verificar', 'conflictos', 'revision_independiente'].includes(tipo)) return { imagenes: [], omitidas: [] };
  const lista = [
    ...(t.imagenesIssue || []).map((img) => ({ archivo: img.archivo, etiqueta: `imagen del issue (${img.nombre})` })),
    ...(t.imagenesNota || []).map((img) => ({ archivo: img.archivo, etiqueta: `captura que agregó el desarrollador al elegir el issue (${img.nombre})` })),
    ...extra,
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
  let lista = [];
  if (t.origen !== 'manual' && t.issue.iid && issues.soportado(ctx.proyecto.remotoIssues)) {
    try {
      lista = await issues.imagenesDelIssue(ctx.proyecto.remotoIssues, t.issue);
    } catch (e) {
      avisar(t, `No se pudieron leer las imágenes del issue (${e.message}); los agentes no las verán.`);
    }
  }
  for (const [n, img] of lista.entries()) {
    try {
      const archivo = adjuntos.guardar(t.id, `issue-${n + 1}`, await img.descargar());
      t.imagenesIssue.push({ archivo, nombre: img.nombre, url: img.url });
    } catch (e) {
      avisar(t, `No se pudo descargar la imagen "${img.nombre}" del issue (${e.message}); los agentes no la verán.`);
    }
  }
  if (t.imagenesIssue.length) {
    tareas.registrar(t.id, t.etapaActual || (t.fase === 'comentarios' ? 'comentarios' : 'investigar'), 'info', `${t.imagenesIssue.length} imagen(es) del issue descargada(s): los agentes las ven.`);
  }
  tareas.guardar(t);
}

function textoMapa(ctx, completo) {
  if (!ctx.mapa || !ctx.mapa.resumen) {
    return '(No se pudo generar el mapa de pantallas de este proyecto: ubica lo que ya existe buscando en rutas, controladores y vistas.)';
  }
  const archivos = `Mapa completo: ${path.join(ctx.mapa.dir, 'mapa.md')}. Todas las rutas con nombre (nombre | método uri | controlador | archivo): ${path.join(ctx.mapa.dir, 'rutas.txt')}. Búscalos con Grep.`;
  return completo ? `${ctx.mapa.resumen}\n\n${archivos}` : archivos;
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

function textoHerramientas(ctx, t) {
  const codigo = config.permitirCodigo
    ? 'Para comprobar un cálculo o una sintaxis puedes usar `php -r` o `node -e` (solo para leer y calcular; nunca para escribir en la base de datos ni en archivos).'
    : 'No puedes ejecutar código (`php -r`, `node -e`, scripts, `php artisan tinker`) ni borrar archivos: no lo intentes.';
  const conCasos = t && t.plan && (t.plan.criterios || []).some((c) => c.accion === 'casos');
  const probar = config.probarCalculos && ctx && ctx.cwd && fs.existsSync(path.join(ctx.cwd, 'package.json'))
    ? `Para probar con números un cálculo de un componente Vue (totales, impuestos, descuentos, redondeos) usa \`${PROBAR_VUE} <archivo.vue> --casos '<json>'\`: ejecuta sus métodos con los datos que le des, sin compilar ni navegador (\`${PROBAR_VUE} --ayuda\` muestra el formato).${conCasos ? ` Los casos del plan se corren con \`${PROBAR_VUE} --tarea ${t.id}\`.` : ''}`
    : '';
  const base = ctx && ctx.cwd ? baseDelProyecto(ctx.cwd) : null;
  const bd = config.bdLectura
    ? `Para ver datos reales (por ejemplo, un registro que el usuario creó al probar) consulta la base de datos con \`${CONSULTAR_BD} "SELECT ..."\` (en la base del proyecto${base ? `, \`${base}\`` : ''}) o \`${CONSULTAR_BD} <base> "SELECT ..."\` (otra base; en los sistemas multiempresa cada empresa suele tener la suya); sin argumentos lista las bases. Acepta SELECT, SHOW, DESCRIBE y EXPLAIN, máximo 200 filas. **Es solo para leer: nunca modifiques ni borres datos** (la sesión es de solo lectura y cualquier otra instrucción se rechaza). No uses \`mysql\` directo.`
    : 'No tienes acceso a la base de datos: guíate por las migraciones y los modelos.';
  const qa = ctx && ctx.cfg ? configQa(ctx) : null;
  const copias = qa && qa.guardado
    ? [...Object.values(qa.guardado.bases || {}), ...Object.values((qa.guardado.api && qa.guardado.api.bases) || {})] : [];
  const usarApp = qa
    ? `Para usar la aplicación como el usuario (abrir la pantalla que cambiaste, abrir el modal, llenar el formulario, ver totales y mensajes) usa \`${NAVEGAR} "ir:/ruta" "clic:Texto" "escribir:Campo=valor" "elegir:Campo=Opción" "leer" "captura:nombre" "movil:nombre"\` desde la carpeta del proyecto (\`${NAVEGAR} --ayuda\` muestra todos los pasos); dale al comando un tiempo de espera de 10 minutos (si cambiaste el front, primero lo compila). Sin \`--guardar\` solo lee.${qa.guardado ? ` Con \`--guardar\` trabaja en la empresa de prueba: copias de las bases${copias.length ? ` (${copias.map((c) => `\`${c}\``).join(', ')})` : ''}, un API de prueba y una DIAN simulada; ahí sí puedes guardar el documento completo (factura, nota, pago, compra) y después revisar ${config.bdLectura ? 'con la consulta a la base, en esas copias, ' : ''}los registros, totales, impuestos y asientos. Nada llega a la DIAN, al correo ni a las bases reales.` : ''} Mira las capturas con Read (quedan en \`.panel-capturas/\`, que git ignora).`
    : '';
  return `Herramientas: para leer y buscar usa Read, Grep y Glob; para ver un rango de líneas, Read con offset y limit (no hay \`sed\`); en la terminal también tienes \`git log/diff/show/status\`, \`grep\`, \`cat\`, \`head\`, \`tail\`, \`ls\`, \`wc\` y \`php -l\`. ${[bd, probar, usarApp, codigo].filter(Boolean).join(' ')} Cada intento bloqueado es un turno perdido.`;
}

// Historial de ajustes y preguntas de la tarea, para el prompt de la ronda siguiente.

// Los primeros caracteres de un texto (en pedidos y respuestas lo importante va al principio).
const inicio = (texto, max) => {
  const s = String(texto || '').trim();
  return s.length <= max ? s : `${s.slice(0, max)}…`;
};
const ESTADO_AJUSTE = { aplicado: 'aplicado', no_aplicado: 'no se aplicó', pregunta: 'pidió una aclaración' };

// Todo lo que se habló sobre la rama, en orden: cada ajuste (qué pidió el usuario y qué se hizo) y cada
// pregunta. Sin esto, un "no, mejor quítalo" no se puede entender.
function historialAjustes(t) {
  const entradas = [
    ...t.comentarios.filter((c) => c.estado !== 'pendiente').map((c) => ({
      fecha: c.fecha,
      texto: `**Ajuste ${c.ronda || '?'}** (${c.id}${(c.imagenes || []).length ? `, adjuntó ${c.imagenes.length} captura(s)` : ''})\nPidió: ${inicio(c.texto, 1500)}\nRespuesta (${ESTADO_AJUSTE[c.estado] || c.estado}): ${inicio(c.respuesta, 1200)}${(c.cambios || []).length ? `\nCambios en el código: ${inicio(c.cambios.join('; '), 1200)}` : ''}`,
    })),
    ...t.preguntas.filter((p) => p.estado === 'respondida').map((p) => ({
      fecha: p.fecha,
      texto: `**Pregunta** (sin cambiar código)\nPreguntó: ${inicio(p.texto, 800)}\nRespuesta: ${inicio(p.respuesta, 1200)}`,
    })),
  ].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  if (!entradas.length) return '';
  const ultimas = entradas.slice(-15);
  return ['## Conversación con el usuario sobre esta rama (de la más antigua a la más reciente)',
    'Los pedidos nuevos suelen referirse a esto ("eso", "quítalo", "no me refería a eso"): úsalo para entenderlos.',
    entradas.length > ultimas.length ? `(Se omiten ${entradas.length - ultimas.length} entradas más antiguas.)` : null,
    ...ultimas.map((e) => e.texto)].filter(Boolean).join('\n\n');
}

// Capturas del ajuste anterior más reciente que tenía (dentro de las dos rondas previas): un pedido sin captura
// como "no, mejor quítalo" casi siempre se refiere a ellas.
function imagenesRondaAnterior(t, ronda) {
  for (const anterior of [ronda - 1, ronda - 2]) {
    const conImagenes = t.comentarios.filter((c) => c.ronda === anterior && (c.imagenes || []).length);
    if (conImagenes.length) {
      return conImagenes.flatMap((c) => c.imagenes.map((archivo, n) => ({
        archivo, etiqueta: `captura del ajuste anterior ${c.id} (ajuste ${anterior}, ${n + 1} de ${c.imagenes.length})`,
      })));
    }
  }
  return [];
}

// Las preguntas se responden en otra conversación: al continuar la de ajustes se le pasan las que hubo desde el
// último ajuste.
function preguntasRecientes(t) {
  const ultimoAjuste = t.comentarios.filter((c) => c.estado !== 'pendiente').map((c) => String(c.fecha)).sort().pop() || '';
  const nuevas = t.preguntas.filter((p) => p.estado === 'respondida' && String(p.fecha) > ultimoAjuste).slice(-5);
  if (!nuevas.length) return '';
  return ['## Lo que el usuario preguntó sobre la rama desde el último ajuste',
    ...nuevas.map((p) => `**Pregunta:** ${inicio(p.texto, 800)}\n**Respuesta:** ${inicio(p.respuesta, 1500)}`)].join('\n\n');
}

module.exports = { plantilla, contextoTarea, textoAntecedentes, imagenesDelAgente, asegurarImagenesIssue, textoMapa, textoHerramientas, historialAjustes, imagenesRondaAnterior, preguntasRecientes };
