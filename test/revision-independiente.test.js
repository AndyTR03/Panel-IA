// Revisión independiente (/code-review): leer sus hallazgos, armar el pedido y anotar qué confirmó o descartó el
// revisor del panel. Sin Claude: solo las partes que no llaman a la IA.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PANEL_DATOS = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-datos-'));
const { config } = require('../lib/config');
require('../lib/pipeline'); // carga el orquestador en el mismo orden que el panel
const ri = require('../lib/orquestador/revision-independiente');
const tareas = require('../lib/tareas');

test('lee la lista JSON de la skill dentro de un bloque de código o suelta', () => {
  const texto = 'Hay 2 hallazgos.\n\n```json\n[\n {"file": "app\\\\Totales.php", "line": 9, "summary": "Falta restar el descuento.", "failure_scenario": "100 con 20 de descuento da 119."},\n {"file": "./a.vue", "line": "12", "summary": "Otro", "failure_scenario": ""}\n]\n```\n¿Algo más?';
  assert.deepStrictEqual(ri.leerHallazgos(texto), [
    { archivo: 'app/Totales.php', linea: 9, problema: 'Falta restar el descuento.', escenario: '100 con 20 de descuento da 119.' },
    { archivo: 'a.vue', linea: 12, problema: 'Otro', escenario: '' },
  ]);
  assert.deepStrictEqual(ri.leerHallazgos('[]'), []);
  assert.deepStrictEqual(ri.leerHallazgos('[{"archivo":"x.php","linea":3,"problema":"p","escenario":"e"}]'), [{ archivo: 'x.php', linea: 3, problema: 'p', escenario: 'e' }]);
  assert.strictEqual(ri.leerHallazgos('NO_DISPONIBLE: no existe la skill'), null);
  assert.strictEqual(ri.leerHallazgos('[no es json]'), null);
});

test('pide el diff de la rama y deja fuera lo compilado solo si el proyecto compila', () => {
  const anterior = config.revisionIndependiente;
  config.revisionIndependiente = 'xhigh';
  try {
    const t = { ramaBase: 'master' };
    assert.strictEqual(ri.argumentos(t, { cfg: {} }), 'xhigh master...HEAD');
    assert.strictEqual(ri.argumentos(t, { cfg: { compilar: 'npm run prod' } }),
      "xhigh master...HEAD -- . ':(exclude)public/js/' ':(exclude)public/css/' ':(exclude)public/mix-manifest.json'");
    assert.strictEqual(ri.argumentos(t, { cfg: { compilar: 'npm run build', salidasCompilacion: ['public/build/'] } }),
      "xhigh master...HEAD -- . ':(exclude)public/build/'");
  } finally {
    config.revisionIndependiente = anterior;
  }
});

test('el revisor del panel recibe los hallazgos numerados y cómo decidir', () => {
  const indep = { nivel: 'xhigh', segundos: 90, hallazgos: [{ archivo: 'a.php', linea: 4, problema: 'Total sin IVA.', escenario: '100 da 100.' }] };
  const texto = ri.textoParaRevisor(indep);
  assert.match(texto, /## Revisión independiente/);
  assert.match(texto, /1\. `a\.php:4`: Total sin IVA\. Escenario: 100 da 100\./);
  assert.match(texto, /`descartados`/);
  assert.strictEqual(ri.textoParaRevisor(null), '');
  assert.match(ri.textoParaRevisor({ ...indep, hallazgos: [] }), /no encontró problemas/);
});

test('anota qué confirmó y qué descartó el revisor, con el motivo', () => {
  const t = tareas.crear({ proyecto: 'demo', origen: 'manual', issue: { iid: null, titulo: 'x' }, rama: 'ia/x', ramaBase: 'master' });
  const indep = {
    nivel: 'high', segundos: 60,
    hallazgos: [
      { archivo: 'a.php', linea: 4, problema: 'Total sin IVA.', escenario: '' },
      { archivo: 'b.vue', linea: 9, problema: 'Falta tipo en el parámetro.', escenario: '' },
    ],
  };
  const revision = {
    problemas: [{ gravedad: 'alta', archivo: 'a.php', linea: 4, descripcion: 'El total no suma el IVA.', fuente: 'independiente', numero: 1 }],
    descartados: [{ numero: 2, motivo: 'Preferencia de estilo; el proyecto no tipa parámetros.' }],
  };
  const r = ri.registrarDecisiones(t, indep, revision);
  assert.strictEqual(r.confirmados, 1);
  assert.deepStrictEqual(r.descartados, [{ archivo: 'b.vue', linea: 9, problema: 'Falta tipo en el parámetro.', escenario: '', numero: 2, motivo: 'Preferencia de estilo; el proyecto no tipa parámetros.' }]);
  const log = tareas.leerLog(t.id).map((e) => e.texto);
  assert.ok(log.some((x) => /confirmó 1 y descartó 1 de 2/.test(x)), log.join('\n'));
  assert.ok(log.some((x) => /Descartado 2 \(b\.vue:9\).*Motivo: Preferencia de estilo/.test(x)), log.join('\n'));
});
