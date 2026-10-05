// Lecciones por proyecto: reglas que salen de los errores de tareas anteriores. Se guardan en los datos
// del panel (no en el repositorio) y todos los agentes del proyecto las reciben en su contexto.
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

// Agrega propuestas nuevas (sin repetir las que ya existen). Devuelve las agregadas.
function proponer(proyecto, propuestas, origen) {
  const lista = listar(proyecto);
  const conocidas = new Set(lista.map((l) => normalizar(l.regla)));
  const nuevas = [];
  for (const p of propuestas) {
    const clave = normalizar(p.regla);
    if (!clave || conocidas.has(clave)) continue;
    conocidas.add(clave);
    nuevas.push({
      id: nuevoId(),
      regla: String(p.regla).trim(),
      motivo: String(p.motivo || '').trim(),
      estado: 'propuesta',
      origen,
      fecha: new Date().toISOString(),
    });
  }
  if (nuevas.length) guardar(proyecto, [...lista, ...nuevas]);
  return nuevas;
}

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
  leccion.fecha = new Date().toISOString();
  guardar(proyecto, lista);
  return leccion;
}

function eliminar(proyecto, id) {
  const lista = listar(proyecto);
  if (!lista.some((l) => l.id === id)) throw new ErrorHttp(404, 'La lección no existe.');
  guardar(proyecto, lista.filter((l) => l.id !== id));
}

module.exports = { listar, activas, proponer, agregar, actualizar, eliminar };
