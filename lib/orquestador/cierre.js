// Cierre de la tarea: entrega para probar, lecciones propuestas, commits unificados y la carpeta de vuelta como
// estaba.
const { config } = require('../config');
const git = require('../git');
const tareas = require('../tareas');
const lecciones = require('../lecciones');
const reposExtra = require('../repos-extra');
const { ES_FUENTE_FRONT } = require('../front');
const { Cancelado, LimiteUso } = require('./errores');
const { asuntoIssue, mensajeCommit, asuntoOtros, mensajeOtros } = require('./formato-commit');
const { ESQUEMAS } = require('./esquemas');
const { criteriosMarkdown, planMarkdown } = require('./markdown');
const { ahora, urlLocal, avisar, etapa } = require('./comun');
const { agente } = require('./agente');
const { devolverRama } = require('./ramas');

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
  ];
  const otros = reposExtra.conCambios(t).filter((r) => r.rama);
  if (otros.length) partes.push('## Otros repos', ...otros.map((r) => `- ${r.nombre}: rama ${r.rama} desde ${r.base} («${asuntoOtros(t)}»)`), '');
  partes.push('## Criterios de aceptación', ...lineasCriterios, '');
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
  // Criterios que el plan definió mal (la comprobación no servía): sirve para planificar mejor.
  for (const c of (t.plan ? t.plan.criterios : [])) {
    if (c.degradado) s.push(`- El plan definió una verificación automática que no servía para "${c.descripcion}": ${String(c.degradado).replace(/\s+/g, ' ').slice(0, 200)}`);
  }
  for (const d of t.denegaciones) s.push(`- Un agente intentó algo que el panel bloquea: ${d}`);
  // Lo que pediste al probar es lo que la IA no hizo bien a la primera: la señal más valiosa.
  for (const c of t.comentarios) {
    if (c.estado === 'pendiente') continue;
    const hecho = [c.respuesta, ...(c.cambios || [])].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300);
    s.push(`- Al probar la rama, el usuario pidió: "${c.texto}"${hecho ? ` → se corrigió así: ${hecho}` : ''}`);
  }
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
        actuales: lecciones.listar(t.proyecto).filter((l) => l.estado !== 'descartada').map((l) => `- [${l.id}] (${l.tema || lecciones.GENERAL}) ${l.regla}`).join('\n') || '(ninguna)',
      },
    });
    t.senalesVistas.push(...nuevas);
    // Con LECCIONES_AUTO=si lo aprendido se usa desde la próxima tarea; tú lo revisas cuando quieras.
    const activar = config.leccionesAuto;
    const r2 = lecciones.proponer(t.proyecto, r.lecciones || [], { tareaId: t.id, issue: t.issue.iid ? `#${t.issue.iid}` : t.issue.titulo }, { activar });
    for (const l of [...r2.nuevas, ...r2.reforzadas]) if (!t.leccionesPropuestas.includes(l.id)) t.leccionesPropuestas.push(l.id);
    const partes = [];
    if (r2.nuevas.length) {
      partes.push(activar
        ? `${r2.nuevas.length} lección(es) nueva(s), activas desde la próxima tarea`
        : `${r2.nuevas.length} lección(es) propuesta(s) para que las apruebes`);
    }
    if (r2.reforzadas.length) partes.push(`${r2.reforzadas.length} lección(es) existente(s) reforzada(s) porque el error se repitió`);
    tareas.registrar(t.id, 'lecciones', 'info', partes.length
      ? `${partes.join('; ')}. Revísalas en la pestaña Conocimiento.`
      : 'El agente no encontró nada nuevo que aprender.');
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
  // Los otros repos quedan libres para otras tareas: lo pendiente se commitea en su rama y su copia la suelta.
  for (const aviso of await reposExtra.salir(t, ctx, mensajeOtros(t, 'trabajo sin terminar'))) avisar(t, aviso);
  const actual = await git.ramaActual(cwd);
  if (actual === t.rama && ctx.enRama) {
    const sha = await git.confirmar(cwd, mensajeCommit(t, 'trabajo sin terminar'), tareas.leerPrevios(t.id));
    if (sha) {
      t.commits.push({ sha, mensaje: 'trabajo sin terminar', etapa: 'finalizar', fecha: ahora() });
      tareas.registrar(t.id, 'finalizar', 'commit', `${sha} trabajo sin terminar`);
    }
    if (!ctx.copia && t.ramaOriginal && t.ramaOriginal !== t.rama) {
      await git.cambiar(cwd, t.ramaOriginal);
      tareas.registrar(t.id, 'finalizar', 'info', `El proyecto volvió a tu rama ${t.ramaOriginal}.`);
    } else if (!ctx.copia) {
      tareas.registrar(t.id, 'finalizar', 'info', `El proyecto sigue en ${t.rama}, que estabas probando.`);
    }
  }
  // La copia suelta la rama para que tu carpeta pueda abrirla con "Probar en local".
  if (ctx.copia) {
    if (actual === t.rama) await git.soltar(cwd);
    await devolverRama(t, ctx);
  }
  // Si la tarea solo cambió otros repos (API, documentación…), la rama del proyecto se queda (vacía) para poder preguntar y pedir ajustes.
  if ((await git.contarCommits(cwd, t.ramaBase, t.rama)) === 0 && !reposExtra.tieneCambios(t)) {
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

// Lo mismo en los otros repos que cambió la tarea, con el asunto sin número de issue.
async function unificarCommitsOtros(t) {
  const asunto = asuntoOtros(t);
  try {
    for (const x of await reposExtra.unificar(t, asunto)) {
      tareas.registrar(t.id, 'finalizar', 'commit', `${x.nombre}: ${x.sha} ${asunto}${x.unidos > 1 ? ` (une ${x.unidos} commits de trabajo)` : ''}`);
    }
  } catch (e) {
    avisar(t, `No se pudieron unificar los commits de los otros repos: ${e.message}`);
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
    if (config.commits === 'uno') {
      await unificarCommitsTarea(t, ctx);
      await unificarCommitsOtros(t);
    }
    t.entrega = construirEntrega(t);
    await restaurar(t, ctx);
  });
}

module.exports = { restaurar, cuerpoCommit, cierre };
