// Guía de diseño por proyecto: la escribe un agente con rol de diseñador estudiando las pantallas que ya
// existen, tú la puedes editar, y la reciben los agentes que analizan, implementan, ajustan y revisan.
// Se guarda en los datos del panel (no en el repositorio).
const path = require('path');
const { config } = require('./config');
const { leerJson, escribirJson } = require('./util');
const tareas = require('./tareas');

const archivo = (proyecto) => path.join(config.datos, 'diseno', `${String(proyecto).replace(/[^\w.-]/g, '_')}.json`);
const generando = new Map(); // proyecto -> { inicio, error }

function leer(proyecto) {
  const g = leerJson(archivo(proyecto), null);
  const estado = generando.get(proyecto) || null;
  return {
    texto: g ? g.texto : '',
    referencias: g ? g.referencias || [] : [],
    actualizada: g ? g.actualizada : null,
    origen: g ? g.origen : null,
    generando: Boolean(estado && !estado.error),
    error: estado && estado.error ? estado.error : null,
  };
}

function guardar(proyecto, { texto, referencias, origen }) {
  const previa = leerJson(archivo(proyecto), null) || {};
  escribirJson(archivo(proyecto), {
    texto: String(texto || '').trim(),
    referencias: referencias || previa.referencias || [],
    origen: origen || 'manual',
    actualizada: new Date().toISOString(),
  });
  tareas.bus.emit('evento', { tipo: 'diseno', proyecto });
}

function marcar(proyecto, estado) {
  if (estado) generando.set(proyecto, estado); else generando.delete(proyecto);
  tareas.bus.emit('evento', { tipo: 'diseno', proyecto });
}

// Texto para el contexto de los agentes (recortado por si la editaste muy larga).
function paraAgentes(proyecto) {
  const g = leerJson(archivo(proyecto), null);
  if (!g || !g.texto) return '';
  return g.texto.length > 16000 ? `${g.texto.slice(0, 16000)}\n[…recortada]` : g.texto;
}

module.exports = { leer, guardar, marcar, paraAgentes, generando };
