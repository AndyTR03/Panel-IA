// Dónde trabaja cada tarea. Sin copia aparte, la carpeta real del proyecto (una tarea a la vez); con copia, hasta
// "paralelo" copias de trabajo (datos/copias/<proyecto>, <proyecto>~2…), cada una con su tarea.
// `activos` es el único estado: clave del lugar (<proyecto>, <proyecto>~N o <proyecto>#carpeta) -> tarea o reserva.
const path = require('path');
const { config, configProyecto } = require('../config');
const tareas = require('../tareas');

const activos = new Map(); // lugar -> { id, controlador, motivo } o la reserva del panel ({ reserva: true })

// Con copia, el ajuste de la rama que tienes abierta corre en tu carpeta (otro lugar en `activos`) mientras la copia sigue con las demás.
const claveCarpeta = (proyecto) => `${proyecto}#carpeta`;
// Varias tareas a la vez en un proyecto: cada una trabaja en su propia copia ("puesto"). El puesto 1 es la copia de
// siempre (datos/copias/<proyecto>) y su clave en `activos` es el nombre del proyecto; los demás, <proyecto>~2, ~3…
const MAX_PUESTOS = 4;
const clavePuesto = (proyecto, n = 1) => (n > 1 ? `${proyecto}~${n}` : proyecto);
const clavesPuestos = (proyecto) => Array.from({ length: MAX_PUESTOS }, (_, i) => clavePuesto(proyecto, i + 1));
// Cuántas tareas de este proyecto pueden trabajar a la vez: sin copia aparte, una (usan tu carpeta).
const puestos = (proyecto) => {
  const cfg = configProyecto(proyecto);
  return cfg.copia ? Math.min(MAX_PUESTOS, Math.max(1, Number(cfg.paralelo) || 1)) : 1;
};
const ocupado = (proyecto) => clavesPuestos(proyecto).some((k) => activos.has(k)) || activos.has(claveCarpeta(proyecto));
// Fusionar, deshacerla o quitar cambios de otros repos aparta el proyecto (o solo tu carpeta) un momento: es una
// reserva del panel, no una tarea de la IA trabajando.
const deIa = (clave) => {
  const a = activos.get(clave);
  return a && !a.reserva ? a : null;
};
// Las tareas de la IA trabajando ahora en el proyecto (en sus copias o en tu carpeta).
const tareasActivas = (proyecto) => [...clavesPuestos(proyecto), claveCarpeta(proyecto)].map(deIa).filter(Boolean).map((a) => a.id);
const tareaActiva = (proyecto) => tareasActivas(proyecto)[0] || null;
const tareaCarpeta = (proyecto) => (deIa(claveCarpeta(proyecto)) || {}).id || null;
// El panel usa tu carpeta ahora mismo (un ajuste de la IA o una fusión): no se puede cambiar de rama en ella.
const carpetaOcupada = (proyecto) => activos.has(claveCarpeta(proyecto));
const fusionEnCurso = (proyecto) => {
  const a = activos.get(claveCarpeta(proyecto));
  return a && a.reserva && !a.preparar ? a.id : null; // "preparar": lib/preparar.js deja la rama lista para probar
};
const activoDe = (t) => [...clavesPuestos(t.proyecto), claveCarpeta(t.proyecto)].map((k) => activos.get(k)).find((a) => a && a.id === t.id);
const enCopia = () => [...activos.entries()].filter(([k, a]) => !k.endsWith('#carpeta') && !a.reserva).length;
// El lugar donde trabaja (o trabajó) la tarea está ocupado por otra: su copia y tu carpeta, que puede tocar al
// devolverte la rama. Sin copia aparte todas usan tu carpeta: cualquier tarea activa la ocupa.
const lugarOcupado = (t) => (t.enCarpeta || !usaCopia(t.proyecto)
  ? ocupado(t.proyecto)
  : activos.has(clavePuesto(t.proyecto, t.puesto || 1)) || activos.has(claveCarpeta(t.proyecto)));
// Con "copia" en las Opciones del proyecto, la IA trabaja en un git worktree (datos/copias/<proyecto>, y <proyecto>~2… si hay
// varias tareas a la vez) y tu carpeta queda libre.
const dirCopia = (proyecto, n = 1) => path.join(config.datos, 'copias', n > 1 ? `${proyecto}~${n}` : proyecto);
const usaCopia = (proyecto) => Boolean(configProyecto(proyecto).copia);
const vaEnTuCarpeta = (t, ramaCarpeta) => usaCopia(t.proyecto) && t.fase === 'comentarios' && t.ramaCreada && ramaCarpeta === t.rama;
// Ramas en las que trabaja ahora la IA en las copias: tu carpeta no puede abrirlas al mismo tiempo.
const ramasEnUso = (proyecto) => (usaCopia(proyecto) ? clavesPuestos(proyecto) : [])
  .map((k) => deIa(k)).filter(Boolean)
  .map((a) => tareas.obtener(a.id)).filter((t) => t && t.ramaCreada).map((t) => t.rama);

// Una copia libre para la tarea: la que ya usó (ahí está su conversación con la IA) o la primera libre.
function puestoLibre(t) {
  const n = puestos(t.proyecto);
  const libre = (i) => !activos.has(clavePuesto(t.proyecto, i));
  if (t.puesto && t.puesto <= n && libre(t.puesto)) return t.puesto;
  for (let i = 1; i <= n; i++) if (libre(i)) return i;
  return null;
}

module.exports = { activos, claveCarpeta, MAX_PUESTOS, clavePuesto, clavesPuestos, puestos, ocupado, tareasActivas, tareaActiva, tareaCarpeta, carpetaOcupada, fusionEnCurso, activoDe, enCopia, lugarOcupado, dirCopia, usaCopia, vaEnTuCarpeta, ramasEnUso, puestoLibre };
