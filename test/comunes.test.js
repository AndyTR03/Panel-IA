// Módulos comunes: lector de .env, front, rutas de las herramientas y Laragon.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { leerEnv } = require('../lib/env');
const front = require('../lib/front');
const herramientas = require('../lib/herramientas');
const { versionActiva, binMysql } = require('../lib/laragon');

const temporal = () => fs.mkdtempSync(path.join(os.tmpdir(), 'panel-prueba-'));

test('leerEnv: comillas, espacios, comentarios y archivo que no existe', () => {
  const dir = temporal();
  const archivo = path.join(dir, '.env');
  fs.writeFileSync(archivo, '# comentario\r\nA=1\nB = "con espacios"\nC=\'simple\'\nminuscula=no\nVACIA=\n');
  assert.deepStrictEqual(leerEnv(archivo), { A: '1', B: 'con espacios', C: 'simple', VACIA: '' });
  assert.deepStrictEqual(leerEnv(path.join(dir, 'no-existe')), {});
});

test('front: fuentes, compilados y errores de webpack y Vite', () => {
  assert.ok(front.esFuente({}, 'resources/js/app.vue'));
  assert.ok(!front.esFuente({}, 'public/js/app.js'));
  assert.ok(front.esSalida({}, 'public/mix-manifest.json'));
  assert.ok(front.esSalida({ salidasCompilacion: ['public/build/'] }, 'public/build/app.js'));
  assert.ok(!front.esSalida({ salidasCompilacion: ['public/build/'] }, 'public/js/app.js'));
  assert.match(front.erroresDeCompilacion('ruido\n\u001b[31merror during build:\u001b[0m x.vue'), /^error during build/);
  assert.ok(front.ERROR_ENTORNO_COMPILAR.test("Error: Cannot find module 'vite'"));
});

test('front: la huella cambia con el contenido y no con el orden', () => {
  const dir = temporal();
  fs.writeFileSync(path.join(dir, 'a.vue'), 'uno');
  fs.writeFileSync(path.join(dir, 'b.js'), 'dos');
  const antes = front.firmaFuentes(dir, ['a.vue', 'b.js']);
  assert.strictEqual(front.firmaFuentes(dir, ['b.js', 'a.vue']), antes);
  fs.writeFileSync(path.join(dir, 'a.vue'), 'tres');
  assert.notStrictEqual(front.firmaFuentes(dir, ['a.vue', 'b.js']), antes);
});

test('herramientas: comandos con barras normales y comillas solo si hay espacios', () => {
  assert.strictEqual(herramientas.comandoNode('C:\\panel\\x.js'), 'node C:/panel/x.js');
  assert.strictEqual(herramientas.comandoNode('C:\\mis cosas\\x.js'), 'node "C:/mis cosas/x.js"');
  for (const archivo of [herramientas.SERVIDOR_LARAVEL, herramientas.CONFIG_LARAVEL, herramientas.RUTAS_LARAVEL, herramientas.COMPILAR_BLADE, herramientas.PHPSTAN_CONFIG, herramientas.SCRIPT_PROBAR_VUE]) {
    assert.ok(fs.existsSync(archivo), `falta ${archivo}`);
  }
});

test('laragon: versión activa de cada sección y mysql del PATH si no hay Laragon', () => {
  const dir = temporal();
  fs.mkdirSync(path.join(dir, 'usr'));
  fs.writeFileSync(path.join(dir, 'usr', 'laragon.ini'), '[php]\nVersion=php-8.3\n[mysql]\nVersion = mysql-8.0\n');
  assert.strictEqual(versionActiva(dir, 'php'), 'php-8.3');
  assert.strictEqual(versionActiva(dir, 'MySQL'), 'mysql-8.0');
  assert.strictEqual(versionActiva(dir, 'nodejs'), null);
  assert.strictEqual(binMysql(dir, 'mysql'), 'mysql'); // la carpeta bin no existe: usa el del PATH
  assert.strictEqual(versionActiva(path.join(dir, 'no-existe'), 'php'), null);
});

test('ejecutar: cancelar la tarea corta el proceso (y no arranca si ya estaba cancelada)', async () => {
  const { ejecutar } = require('../lib/util');
  const controlador = new AbortController();
  const inicio = Date.now();
  const espera = ejecutar(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { senal: controlador.signal, timeoutMs: 90000 });
  setTimeout(() => controlador.abort(), 300);
  const r = await espera;
  assert.ok(Date.now() - inicio < 15000, 'tardó demasiado en cortar');
  assert.notStrictEqual(r.codigo, 0);
  assert.match(r.stderr, /Detenido/);
  const despues = await ejecutar(process.execPath, ['-e', '1'], { senal: controlador.signal });
  assert.strictEqual(despues.codigo, -1);
});
