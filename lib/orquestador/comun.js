// Utilidades de todas las etapas: fechas, direcciones, avisos en la tarea, etapas con su estado y comandos que se
// cortan al cancelar la tarea.
const { config } = require('../config');
const { ejecutar, ErrorHttp } = require('../util');
const tareas = require('../tareas');
const { Cancelado, SinConexion, LimiteUso } = require('./errores');

// "a las 14:20", "mañana a las 14:20" o "el 30/9/2026 a las 14:20"
function horaLocal(ms) {
  const d = new Date(ms);
  const hora = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
  const hoy = new Date();
  if (d.toDateString() === hoy.toDateString()) return `a las ${hora}`;
  if (d.toDateString() === new Date(hoy.getTime() + 86400000).toDateString()) return `mañana a las ${hora}`;
  return `el ${d.toLocaleDateString('es')} a las ${hora}`;
}

const ahora = () => new Date().toISOString();
const urlLocal = (proyecto) => `http://${proyecto.toLowerCase()}.test`;
const urlPanel = (t) => `http://localhost:${config.puerto}/#${encodeURIComponent(t.proyecto)}/tareas/${t.id}`;
const nombreEtapa = (id) => (tareas.ETAPAS.find((e) => e.id === id) || { nombre: id }).nombre;

// Un comando largo de la tarea (compilar, pruebas, npm ci): se corta si cancelas o pausas la tarea, y entonces
// la tarea no sigue con un resultado a medias.
async function ejecutarDeTarea(senal, cmd, args, opciones) {
  const r = await ejecutar(cmd, args, { ...opciones, senal });
  if (senal && senal.aborted) throw new Cancelado('Cancelada por el usuario.');
  return r;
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

function obtenerTarea(id) {
  const t = tareas.obtener(id);
  if (!t) throw new ErrorHttp(404, 'La tarea no existe.');
  return t;
}

module.exports = { horaLocal, ahora, urlLocal, urlPanel, nombreEtapa, avisar, etapa, ejecutarDeTarea, obtenerTarea };
