// Revisión independiente: la skill /code-review que trae Claude Code revisa el diff de la rama como un revisor de
// afuera, al estilo de CodeRabbit. No ve el issue, el plan, las lecciones ni lo que razonaron los otros agentes, así
// que no comparte sus supuestos. Corre mientras el panel prueba la rama. Lo que encuentra son candidatos: el revisor
// del panel, que sí conoce el pedido y las reglas del negocio, confirma o descarta cada uno.
const { config } = require('../config');
const tareas = require('../tareas');
const front = require('../front');
const { motorDe } = require('../motor');
const { Cancelado, LimiteUso, SinConexion } = require('./errores');
const { agente } = require('./agente');
const { avisar } = require('./comun');

const SKILL = 'code-review';

// Una vez por tarea, en la primera revisión de la implementación (los ajustes los pruebas tú), y solo con Claude
// Code: la skill es suya.
function corresponde(t) {
  if (config.revisionIndependiente === 'no' || t.fase === 'comentarios') return false;
  if ((t.revisiones || []).some((r) => r.independiente)) return false;
  if (motorDe(t.proyecto) !== 'claude') {
    tareas.registrar(t.id, 'revisar', 'info', 'Sin revisión independiente: /code-review es de Claude Code y este proyecto usa OpenCode.');
    return false;
  }
  return true;
}

// "xhigh master...HEAD -- . ':(exclude)public/js/'": lo compilado lo genera el panel y no se revisa.
function argumentos(t, ctx) {
  const excluir = ctx.cfg.compilar ? front.salidas(ctx.cfg).map((s) => ` ':(exclude)${s}'`).join('') : '';
  return `${config.revisionIndependiente} ${t.ramaBase}...HEAD${excluir ? ` -- .${excluir}` : ''}`;
}

const normalizar = (h) => ({
  archivo: String(h.file || h.archivo || '').replace(/\\/g, '/').replace(/^\.\//, ''),
  linea: parseInt(h.line != null ? h.line : h.linea, 10) || null,
  problema: String(h.summary || h.problema || '').trim(),
  escenario: String(h.failure_scenario || h.escenario || '').trim(),
});

// La lista JSON que entrega la skill: [{ file, line, summary, failure_scenario }]. null si el texto no la trae.
function leerHallazgos(texto) {
  const s = String(texto || '');
  const candidatos = [...s.matchAll(/```(?:json)?\s*(\[[\s\S]*?\])\s*```/g)].map((m) => m[1]);
  const inicio = s.indexOf('[');
  const fin = s.lastIndexOf(']');
  if (inicio >= 0 && fin > inicio) candidatos.push(s.slice(inicio, fin + 1));
  for (const c of candidatos) {
    let lista;
    try { lista = JSON.parse(c); } catch { continue; }
    if (Array.isArray(lista)) return lista.filter((h) => h && typeof h === 'object').map(normalizar).filter((h) => h.problema);
  }
  return null;
}

async function ejecutar(t, ctx, senal) {
  const inicio = Date.now();
  const r = await agente(t, ctx, 'revisar', {
    plantillaNombre: 'revision_independiente',
    valores: { argumentos: argumentos(t, ctx) },
    senal,
    skillsIntegradas: [SKILL],
    completo: true,
  });
  // El agente devuelve la lista en español; si perdió algún hallazgo al copiarla, vale la que entregó la skill.
  const delAgente = leerHallazgos(r.texto);
  const deLaSkill = (r.resultadosSkills || []).filter((x) => x.skill === SKILL).map((x) => leerHallazgos(x.texto)).find(Boolean) || null;
  const hallazgos = delAgente && (!deLaSkill || delAgente.length >= deLaSkill.length) ? delAgente : deLaSkill;
  if (!hallazgos) {
    const motivo = (/NO_DISPONIBLE:?\s*([^\n]*)/.exec(String(r.texto || '')) || [])[1];
    throw new Error(motivo
      ? `${motivo.trim()} (si tu Claude Code no trae /code-review, actualízalo con "claude update")`
      : 'la skill no devolvió la lista de hallazgos');
  }
  return { nivel: config.revisionIndependiente, hallazgos, segundos: Math.round((Date.now() - inicio) / 1000) };
}

// La empieza sin esperarla. resultado() la espera: null si no se pudo hacer (queda un aviso, la revisión del panel
// sigue igual), y lanza lo que pausa o cancela la tarea. cancelar() la corta si la ronda termina antes por un error.
function iniciar(t, ctx, senal) {
  if (!corresponde(t)) return null;
  const control = new AbortController();
  const alAbortar = () => control.abort();
  if (senal && senal.aborted) control.abort();
  else if (senal) senal.addEventListener('abort', alAbortar, { once: true });
  tareas.registrar(t.id, 'revisar', 'info', `Revisión independiente con /code-review de Claude Code (nivel ${config.revisionIndependiente}), mientras se prueba la rama. Revisa solo el código: no ve el issue ni el plan.`);
  const promesa = ejecutar(t, ctx, control.signal)
    .then((valor) => ({ valor }), (error) => ({ error }))
    .finally(() => { if (senal) senal.removeEventListener('abort', alAbortar); });
  return {
    cancelar: () => control.abort(),
    async resultado() {
      const { valor, error } = await promesa;
      if (valor) {
        const n = valor.hallazgos.length;
        tareas.registrar(t.id, 'revisar', 'info', n
          ? `Revisión independiente: ${n} posible(s) problema(s) en ${Math.max(1, Math.round(valor.segundos / 60))} min. El revisor del panel confirma o descarta cada uno.`
          : 'Revisión independiente: no encontró problemas.');
        return valor;
      }
      if (error instanceof LimiteUso || error instanceof SinConexion) throw error;
      if (error instanceof Cancelado && senal && senal.aborted) throw error;
      if (!(error instanceof Cancelado)) avisar(t, `No se pudo hacer la revisión independiente (/code-review): ${error.message}. La revisión del panel se hizo igual.`);
      return null;
    },
  };
}

// La sección del prompt del revisor del panel con los hallazgos numerados.
function textoParaRevisor(indep) {
  if (!indep) return '';
  const titulo = '## Revisión independiente (/code-review de Claude Code)';
  if (!indep.hallazgos.length) return `${titulo}\nOtro revisor revisó solo el diff de la rama, sin el issue ni el plan, y no encontró problemas. Haz tu revisión completa igual.`;
  return [
    titulo,
    'Otro revisor revisó solo el diff de la rama, sin el issue, el plan, las lecciones ni las reglas del negocio, y propone estos posibles problemas. Son pistas, no veredictos: comprueba cada uno en el código (con números si es un cálculo) y decide:',
    '- Si es real y le corresponde a esta rama: va en `problemas` con su `numero`, `fuente: "independiente"` y la gravedad que le toque según la escala de abajo. Puedes precisar la descripción y la sugerencia.',
    '- Si no es real, si ya pasaba antes y no tiene que ver con lo pedido, si contradice el issue o lo que pidió el usuario, o si es solo una preferencia de estilo: va en `descartados` con su `numero` y el motivo en una frase.',
    'Cada uno va a un solo lado. Esta lista no reemplaza tu revisión: hazla completa como siempre.',
    '',
    ...indep.hallazgos.map((h, i) => `${i + 1}. \`${h.archivo}${h.linea ? `:${h.linea}` : ''}\`: ${h.problema}${h.escenario ? ` Escenario: ${h.escenario}` : ''}`),
  ].join('\n');
}

// Después de la revisión del panel: qué confirmó y qué descartó (con el motivo), para la bitácora y la tarea.
function registrarDecisiones(t, indep, revision) {
  const confirmados = (revision.problemas || []).filter((p) => p.fuente === 'independiente');
  const descartados = (revision.descartados || [])
    .map((d) => ({ ...(indep.hallazgos[d.numero - 1] || { problema: `hallazgo ${d.numero}` }), numero: d.numero, motivo: String(d.motivo || '') }));
  if (indep.hallazgos.length) {
    tareas.registrar(t.id, 'revisar', 'info', `Revisión independiente: el revisor del panel confirmó ${confirmados.length} y descartó ${descartados.length} de ${indep.hallazgos.length}.`);
  }
  for (const d of descartados) {
    tareas.registrar(t.id, 'revisar', 'info', `Descartado ${d.numero} (${d.archivo}${d.linea ? `:${d.linea}` : ''}): ${d.problema} Motivo: ${d.motivo}`);
  }
  return { nivel: indep.nivel, segundos: indep.segundos, hallazgos: indep.hallazgos, confirmados: confirmados.length, descartados };
}

module.exports = { iniciar, textoParaRevisor, registrarDecisiones, leerHallazgos, argumentos };
