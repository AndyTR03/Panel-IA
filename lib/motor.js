// Elige con qué motor corre cada agente: Claude Code (lib/claude.js) u OpenCode (lib/opencode.js). Los dos reciben y
// devuelven lo mismo, así que el resto del panel no sabe cuál hay detrás.
// Orden: op.motor; si no, el "motor" del proyecto (config/proyectos.json, pestaña Opciones); si no, MOTOR del .env.
const claude = require('./claude');
const opencode = require('./opencode');
const { config, configProyecto } = require('./config');

const normalizar = (m) => (String(m || '').toLowerCase() === 'opencode' ? 'opencode' : (m ? 'claude' : ''));

function motorDe(proyecto, pedido) {
  const cfg = proyecto ? configProyecto(proyecto) : {};
  return normalizar(pedido) || normalizar(cfg.motor) || config.motor;
}

// Los modelos por etapa de .env (CLAUDE_MODELO_*) son de Claude ("opus", "sonnet"): con OpenCode solo valen si ya
// vienen como "proveedor/modelo". Si no, manda el modelo del proyecto y después OPENCODE_MODELO.
function modeloOpenCode(proyecto, pedido) {
  if (pedido && String(pedido).includes('/')) return pedido;
  const cfg = proyecto ? configProyecto(proyecto) : {};
  return cfg.modelo || config.opencodeModelo || '';
}

function ejecutarAgente(op) {
  const { proyecto, motor, ...resto } = op;
  if (motorDe(proyecto, motor) === 'opencode') {
    return opencode.ejecutarAgente({ ...resto, modelo: modeloOpenCode(proyecto, resto.modelo) });
  }
  // Una conversación que empezó OpenCode no existe para Claude: empieza una nueva (con aviso) en vez de fallar.
  if (resto.sesion && resto.sesion.reanudar && opencode.sesionDeOpenCode(resto.sesion.id)) {
    if (resto.alEvento) resto.alEvento({ tipo: 'aviso', texto: 'La conversación anterior se hizo con OpenCode: Claude empieza una nueva y vuelve a leer lo que necesite.' });
    opencode.olvidarSesion(resto.sesion.id);
    return claude.ejecutarAgente({ ...resto, sesion: { id: resto.sesion.id } });
  }
  return claude.ejecutarAgente(resto);
}

module.exports = { ejecutarAgente, motorDe, modeloOpenCode };
