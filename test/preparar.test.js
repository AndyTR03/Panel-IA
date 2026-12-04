// "Probar en local": qué pasos hace el panel, qué errores son del equipo y qué le pasa a la IA para arreglar.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const preparar = require('../lib/preparar');

const temporal = () => fs.mkdtempSync(path.join(os.tmpdir(), 'panel-preparar-'));

test('clavesFaltantes: solo las variables de .env.example que tu .env no tiene', () => {
  const ejemplo = 'APP_NAME=Laravel\n# MI_API_TOKEN=\nMI_API_URL=https://api.test\r\nDB_PASSWORD=\n  NUEVA = 1\n';
  assert.deepStrictEqual(preparar.clavesFaltantes(ejemplo, { APP_NAME: 'POS', DB_PASSWORD: 'x' }), ['MI_API_URL=https://api.test', 'NUEVA = 1']);
  assert.deepStrictEqual(preparar.clavesFaltantes('', {}), []);
});

test('ayudaDeEntorno: MySQL apagado, clave mal y sin internet son del equipo; un error de código no', () => {
  assert.match(preparar.ayudaDeEntorno('SQLSTATE[HY000] [2002] No connection could be made because the target machine actively refused it'), /MySQL está apagado/);
  assert.match(preparar.ayudaDeEntorno("SQLSTATE[HY000] [1045] Access denied for user 'root'@'localhost'"), /DB_PASSWORD/);
  assert.match(preparar.ayudaDeEntorno('curl error 6 while downloading https://repo.packagist.org/packages.json: Could not resolve host'), /internet/);
  assert.strictEqual(preparar.ayudaDeEntorno("SQLSTATE[42S01]: Base table or view already exists: 1050 Table 'cajas' already exists"), null);
  assert.strictEqual(preparar.ayudaDeEntorno('Class "App\\Models\\Caja" not found'), null);
});

test('resumenError: empieza en el error y quita los colores de la terminal', () => {
  const salida = `${'ruido\n'.repeat(50)}\u001b[31m   Illuminate\\Database\\QueryException\u001b[0m\n  SQLSTATE[42S22]: Column not found`;
  const r = preparar.resumenError(salida);
  assert.ok(!r.includes('\u001b['));
  assert.ok(r.includes('SQLSTATE[42S22]'));
  assert.ok(r.length < salida.length);
});

test('planDePasos: Laravel con front tiene todo; un proyecto sin nada no hace nada', () => {
  const dir = temporal();
  fs.writeFileSync(path.join(dir, 'artisan'), '');
  fs.writeFileSync(path.join(dir, 'composer.json'), '{}');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'vite build', dev: 'vite' } }));
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public', 'index.php'), '');
  assert.deepStrictEqual(preparar.planDePasos(dir).map((p) => p.id), ['composer', 'env', 'npm', 'front', 'bd', 'sitio']);
  assert.strictEqual(preparar.planDePasos(dir).find((p) => p.id === 'front').script, 'build');
  assert.deepStrictEqual(preparar.planDePasos(dir, { soloDatos: true }).map((p) => p.id), ['datos']);
  assert.deepStrictEqual(preparar.planDePasos(temporal()), []);
});

test('textoArreglo: le pasa a la IA el paso, el comando y la salida, sin tocar el .env local', () => {
  const texto = preparar.textoArreglo({ error: { paso: 'Base de datos', comando: 'php artisan migrate --force', salida: 'SQLSTATE[42S01]: Table already exists' } });
  assert.match(texto, /«Base de datos»/);
  assert.match(texto, /`php artisan migrate --force`/);
  assert.match(texto, /Table already exists/);
  assert.match(texto, /\.env\.example/);
});

test('urlDeLaragon: sin el host en el equipo no hay dirección de Laragon', async () => {
  assert.strictEqual(await preparar.urlDeLaragon('no-existe-panel-prueba-xyz', temporal()), null);
});
