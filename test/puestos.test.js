// Varias tareas a la vez: cada una toma una copia libre del proyecto, de preferencia la que ya usó.
// Se carga el orquestador con una carpeta de datos vacía y unos ajustes de proyecto falsos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PANEL_DATOS = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-datos-'));
const configuracion = require('../lib/config');

const AJUSTES = { tres: { copia: true, paralelo: 3 }, solo: {}, sinCopia: { paralelo: 3 } };
configuracion.configProyecto = (nombre) => AJUSTES[nombre] || {};

// pipeline.js conecta la fusión con la cola de tareas: se carga primero, como en el panel.
const { puestos, tareasActivas } = require('../lib/pipeline');
const x = { ...require('../lib/orquestador/puestos'), ...require('../lib/orquestador/fusion') };

test.afterEach(() => x.activos.clear());

test('cuántas a la vez: con copia las que digan los ajustes; sin copia, una', () => {
  assert.strictEqual(puestos('tres'), 3);
  assert.strictEqual(puestos('solo'), 1);
  assert.strictEqual(puestos('sinCopia'), 1);
});

test('reparte las copias y espera cuando están todas ocupadas', () => {
  assert.strictEqual(x.puestoLibre({ id: 'a', proyecto: 'tres' }), 1);
  x.activos.set(x.clavePuesto('tres', 1), { id: 'a' });
  assert.strictEqual(x.puestoLibre({ id: 'b', proyecto: 'tres' }), 2);
  assert.strictEqual(x.puestoLibre({ id: 'c', proyecto: 'tres', puesto: 3 }), 3, 'vuelve a la copia que ya usó');
  x.activos.set(x.clavePuesto('tres', 2), { id: 'b' });
  x.activos.set(x.clavePuesto('tres', 3), { id: 'c' });
  assert.strictEqual(x.puestoLibre({ id: 'd', proyecto: 'tres' }), null);
  assert.deepStrictEqual(tareasActivas('tres'), ['a', 'b', 'c']);
  assert.strictEqual(x.enCopia(), 3);
});

test('cada copia tiene su carpeta', () => {
  assert.match(x.dirCopia('tres'), /copias[\\/]tres$/);
  assert.match(x.dirCopia('tres', 2), /copias[\\/]tres~2$/);
});

test('una tarea interrumpida solo espera a su copia', () => {
  x.activos.set(x.clavePuesto('tres', 2), { id: 'b' });
  assert.strictEqual(x.lugarOcupado({ id: 'z', proyecto: 'tres', puesto: 2 }), true);
  assert.strictEqual(x.lugarOcupado({ id: 'z', proyecto: 'tres', puesto: 3 }), false);
});

test('apartar una copia no cuenta como tarea y deja libres las demás', async () => {
  await x.conProyectoReservado({ id: 'r', proyecto: 'tres' }, async () => {
    assert.strictEqual(x.enCopia(), 0);
    assert.strictEqual(x.puestoLibre({ id: 'e', proyecto: 'tres', puesto: 2 }), 1);
  }, { puesto: 2 });
});

test('fusionar o limpiar ramas espera a que terminen todas las copias', async () => {
  x.activos.set(x.clavePuesto('tres', 3), { id: 'b' });
  await assert.rejects(x.conProyectoReservado({ id: 'r', proyecto: 'tres' }, async () => {}), /trabajando/);
});
