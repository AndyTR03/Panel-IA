// Formato de los commits y de su explicación breve (FORMATO_COMMIT_ISSUE y FORMATO_COMMIT_PETICION en .env).
const { config, configProyecto } = require('../config');
const proyectos = require('../proyectos');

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
// "Issue | #123 | explicación breve" para issues (GitLab o GitHub) y "Feature | ..." o "Fix | ..." para una petición
// propia (y "| detalle" en los commits de trabajo).
const PREFIJO_PETICION = { feature: 'Feature', fix: 'Fix' };
const tipoPeticion = (t) => (PREFIJO_PETICION[t.issue.tipoCommit] ? t.issue.tipoCommit
  : (t.plan && PREFIJO_PETICION[t.plan.tipo_commit] ? t.plan.tipo_commit : 'feature'));
const aplicarFormato = (formato, valores) => String(formato).replace(/\{(numero|tipo|texto)\}/g, (_, clave) => valores[clave] || '').trim();
// Si los issues se crean en otro proyecto ("issues" en config/proyectos.json), el número lleva la ruta de ese
// proyecto para que GitLab o GitHub lo enlacen bien: "Issue | grupo/repo#30 | ...".
const formatoIssue = (t) => {
  const ruta = proyectos.rutaIssuesAparte(configProyecto(t.proyecto));
  return ruta ? String(config.formatoCommitIssue).replace(/#?\{numero\}/g, `${ruta}#{numero}`) : config.formatoCommitIssue;
};
const asuntoIssue = (t) => (t.issue.iid
  ? aplicarFormato(formatoIssue(t), { numero: t.issue.iid, texto: explicacionBreve(t) })
  : aplicarFormato(config.formatoCommitPeticion, { tipo: PREFIJO_PETICION[tipoPeticion(t)], texto: explicacionBreve(t) }));
const mensajeCommit = (t, detalle) => `${asuntoIssue(t)} | ${detalle}`;
// En los otros repos (API, documentación…) el commit va sin el número del issue: el issue es del proyecto.
const asuntoOtros = (t) => aplicarFormato(config.formatoCommitPeticion, { tipo: PREFIJO_PETICION[tipoPeticion(t)], texto: explicacionBreve(t) });
const mensajeOtros = (t, detalle) => `${asuntoOtros(t)} | ${detalle}`;

module.exports = {
  referencia, explicacionBreve, prefijoDeFormato, PREFIJO_PETICION, tipoPeticion, aplicarFormato, formatoIssue,
  asuntoIssue, mensajeCommit, asuntoOtros, mensajeOtros,
};
