// Guía de diseño del proyecto (datos/diseno): se genera sola la primera vez que una tarea toca pantallas.
const fs = require('fs');
const path = require('path');
const { config, configProyecto } = require('../config');
const { entornoConRuta, ErrorHttp } = require('../util');
const proyectos = require('../proyectos');
const tareas = require('../tareas');
const mapa = require('../mapa');
const diseno = require('../diseno');
const { ejecutarAgente } = require('../motor');
const { elegirPhp, dirNodeLaragon } = require('../php');
const { plantilla, textoMapa, textoHerramientas } = require('./prompts');

// Un agente con rol de diseñador estudia las pantallas existentes y escribe la guía (solo lee). Corre aparte
// de las tareas: no toca la carpeta del proyecto ni la ocupa.
// Un proyecto con pantallas y sin guía de diseño la genera solo, una vez, en segundo plano (no frena la tarea; la
// usan las siguientes). Si falla, no se reintenta hasta que se reinicie el panel o la pidas en Opciones.
function guiaDisenoAutomatica(t, ctx) {
  const nombre = ctx.proyecto.nombre;
  if (diseno.paraAgentes(nombre) || diseno.generando.has(nombre)) return;
  const conPantallas = ['resources/views', 'resources/js'].some((d) => fs.existsSync(path.join(ctx.proyecto.dir, d)));
  if (!conPantallas) return;
  try {
    generarGuiaDiseno(nombre);
    tareas.registrar(t.id, t.etapaActual || 'preparar', 'info', `${nombre} no tenía guía de diseño: se está generando en segundo plano (la usarán las próximas tareas; la puedes editar en Opciones).`);
  } catch (e) {
    console.error(`No se pudo iniciar la guía de diseño de ${nombre}: ${e.message}`);
  }
}

function generarGuiaDiseno(nombre) {
  const proyecto = proyectos.obtener(nombre);
  if (diseno.generando.has(nombre) && !diseno.generando.get(nombre).error) throw new ErrorHttp(409, 'La guía ya se está generando.');
  diseno.marcar(nombre, { inicio: Date.now() });
  (async () => {
    const cfg = configProyecto(nombre);
    const php = elegirPhp(proyecto.dir, cfg.php);
    let mapaProyecto = null;
    try { mapaProyecto = mapa.generar(proyecto); } catch { /* sin mapa, el agente busca solo */ }
    const ctx = { mapa: mapaProyecto };
    const r = await ejecutarAgente({
      proyecto: nombre,
      cwd: proyecto.dir,
      prompt: plantilla('guia_diseno', {
        proyecto: `${nombre} (${proyecto.tipos.join(', ') || 'tipo no detectado'})`,
        reglas: plantilla('_reglas', { herramientas: textoHerramientas({ cwd: proyecto.dir }) }),
        mapa: textoMapa(ctx, true),
      }),
      modo: 'lectura',
      esquema: { type: 'object', properties: { guia: { type: 'string' }, referencias: { type: 'array', items: { type: 'string' } } }, required: ['guia', 'referencias'] },
      modelo: config.modelos.diseno || undefined,
      esfuerzo: config.esfuerzos.diseno || undefined,
      carpetasLectura: mapaProyecto ? [mapaProyecto.dir] : [],
      env: { ...entornoConRuta(entornoConRuta(process.env, dirNodeLaragon(cfg.node)), php && !php.error ? php.dir : null), PANEL_PROYECTO_DIR: proyecto.dir, PANEL_LARAGON_DIR: config.laragon },
    });
    if (!r.ok) throw new Error(r.limiteUso ? 'Se alcanzó el límite de uso de Claude; intenta más tarde.' : r.error);
    diseno.guardar(nombre, { texto: r.estructurado.guia, referencias: r.estructurado.referencias, origen: 'ia' });
    diseno.marcar(nombre, null);
  })().catch((e) => diseno.marcar(nombre, { error: `No se pudo generar la guía: ${e.message}` }));
}

module.exports = { guiaDisenoAutomatica, generarGuiaDiseno };
