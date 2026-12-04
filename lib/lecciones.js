// Lecciones por proyecto: reglas que salen de los errores de tareas anteriores. Se guardan en los datos
// del panel (no en el repositorio). Las del tema "General" (o sin tema) las reciben todos los agentes; las de
// un tema (un módulo o un flujo), solo las tareas cuyo análisis eligió ese tema.
const path = require('path');
const { config } = require('./config');
const { nuevoId, leerJson, escribirJson, ErrorHttp } = require('./util');
const tareas = require('./tareas');

const archivo = (proyecto) => path.join(config.datos, 'lecciones', `${String(proyecto).replace(/[^\w.-]/g, '_')}.json`);
const normalizar = (texto) => String(texto || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function listar(proyecto) {
  return leerJson(archivo(proyecto), []);
}

function guardar(proyecto, lista) {
  escribirJson(archivo(proyecto), lista);
  tareas.bus.emit('evento', { tipo: 'lecciones', proyecto });
}

const activas = (proyecto) => listar(proyecto).filter((l) => l.estado === 'activa');

const GENERAL = 'General';
// Temas de las lecciones activas, sin el general.
const temas = (proyecto) => [...new Set(activas(proyecto).map((l) => l.tema).filter((x) => x && x !== GENERAL))];
const limpiarTema = (tema) => String(tema || '').trim() || GENERAL;

// Agrega lo aprendido sin repetir lo que ya existe. Una propuesta con `reemplaza` (id de una lección que no
// descartaste) la mejora o la refuerza: el error se repitió o la regla se puede decir mejor, y la lista no crece.
// activar: la lección nueva se usa desde la próxima tarea sin esperar tu aprobación (queda marcada para revisar).
// Devuelve { nuevas, reforzadas }.
function proponer(proyecto, propuestas, origen, { activar = false } = {}) {
  const lista = listar(proyecto);
  const conocidas = new Set(lista.map((l) => normalizar(l.regla)));
  const nuevas = [];
  const reforzadas = [];
  const ahora = new Date().toISOString();
  for (const p of propuestas) {
    const clave = normalizar(p.regla);
    if (!clave) continue;
    const existente = p.reemplaza && lista.find((l) => l.id === String(p.reemplaza).trim() && l.estado !== 'descartada');
    if (existente) {
      if (reforzadas.includes(existente)) continue;
      if (!conocidas.has(clave)) existente.regla = String(p.regla).trim();
      existente.motivo = String(p.motivo || existente.motivo).trim();
      if (p.tema) existente.tema = limpiarTema(p.tema);
      existente.refuerzos = (existente.refuerzos || 0) + 1;
      existente.ultimoOrigen = origen;
      existente.fecha = ahora;
      if (existente.estado === 'activa' && activar) existente.revisar = true;
      conocidas.add(clave);
      reforzadas.push(existente);
      continue;
    }
    if (conocidas.has(clave)) continue;
    conocidas.add(clave);
    nuevas.push({
      id: nuevoId(),
      regla: String(p.regla).trim(),
      motivo: String(p.motivo || '').trim(),
      tema: limpiarTema(p.tema),
      estado: activar ? 'activa' : 'propuesta',
      revisar: activar,
      origen,
      fecha: ahora,
    });
  }
  if (nuevas.length || reforzadas.length) guardar(proyecto, [...lista, ...nuevas]);
  return { nuevas, reforzadas };
}

// Por revisar: las propuestas y las que se activaron solas y todavía no miraste.
const porRevisar = (l) => l.estado === 'propuesta' || (l.estado === 'activa' && l.revisar);

function agregar(proyecto, regla, motivo) {
  if (!String(regla || '').trim()) throw new ErrorHttp(400, 'Escribe la regla.');
  const leccion = {
    id: nuevoId(),
    regla: String(regla).trim(),
    motivo: String(motivo || 'Agregada a mano.').trim(),
    estado: 'activa',
    origen: null,
    fecha: new Date().toISOString(),
  };
  guardar(proyecto, [...listar(proyecto), leccion]);
  return leccion;
}

function actualizar(proyecto, id, { estado, regla }) {
  const lista = listar(proyecto);
  const leccion = lista.find((l) => l.id === id);
  if (!leccion) throw new ErrorHttp(404, 'La lección no existe.');
  if (estado) {
    if (!['propuesta', 'activa', 'descartada'].includes(estado)) throw new ErrorHttp(400, 'Estado de lección inválido.');
    leccion.estado = estado;
  }
  if (regla !== undefined) {
    if (!String(regla).trim()) throw new ErrorHttp(400, 'La regla no puede quedar vacía.');
    leccion.regla = String(regla).trim();
  }
  leccion.revisar = false; // ya la miraste
  leccion.fecha = new Date().toISOString();
  guardar(proyecto, lista);
  return leccion;
}

function eliminar(proyecto, id) {
  const lista = listar(proyecto);
  if (!lista.some((l) => l.id === id)) throw new ErrorHttp(404, 'La lección no existe.');
  guardar(proyecto, lista.filter((l) => l.id !== id));
}

module.exports = { GENERAL, listar, activas, temas, proponer, porRevisar, agregar, actualizar, eliminar };
