// El servidor del panel con una carpeta de datos vacía: solo acepta este equipo, exige su cabecera propia y una
// dirección mal escrita no lo cierra.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const puertoLibre = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function pedir(puerto, ruta, cabeceras = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: puerto, path: ruta, headers: { Host: `localhost:${puerto}`, ...cabeceras } }, (res) => {
      let cuerpo = '';
      res.on('data', (d) => { cuerpo += d; });
      res.on('end', () => resolve({ estado: res.statusCode, cabeceras: res.headers, cuerpo }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('servidor', async (t) => {
  const puerto = await puertoLibre();
  const datos = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-datos-'));
  const hijo = spawn(process.execPath, [path.join(__dirname, '..', 'servidor.js')], {
    env: { ...process.env, PUERTO: String(puerto), PANEL_DATOS: datos, ABRIR_NAVEGADOR: 'no', AVISOS_WINDOWS: 'no' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let salida = '';
  hijo.stdout.on('data', (d) => { salida += d; });
  hijo.stderr.on('data', (d) => { salida += d; });
  t.after(() => hijo.kill());
  for (let i = 0; i < 100 && !/Panel IA listo/.test(salida); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(salida, /Panel IA listo/, salida);

  await t.test('sirve la página con su política de seguridad', async () => {
    const r = await pedir(puerto, '/');
    assert.strictEqual(r.estado, 200);
    assert.match(r.cuerpo, /<script src="markdown\.js"><\/script>/);
    assert.match(r.cabeceras['content-security-policy'], /script-src 'self'/);
  });
  await t.test('una dirección mal escrita responde 400 y el panel sigue', async () => {
    assert.strictEqual((await pedir(puerto, '/%')).estado, 400);
    assert.strictEqual((await pedir(puerto, '/')).estado, 200);
  });
  await t.test('no sale de la carpeta web', async () => {
    assert.notStrictEqual((await pedir(puerto, '/..%2f.env')).estado, 200);
  });
  await t.test('el API exige la cabecera propia, también en GET', async () => {
    assert.strictEqual((await pedir(puerto, '/api/estado')).estado, 403);
    const r = await pedir(puerto, '/api/estado', { 'X-Panel': '1' });
    assert.strictEqual(r.estado, 200);
    assert.ok(JSON.parse(r.cuerpo).version);
  });
  await t.test('rechaza otro nombre de equipo (DNS rebinding)', async () => {
    assert.strictEqual((await pedir(puerto, '/api/estado', { Host: 'malo.example', 'X-Panel': '1' })).estado, 403);
  });
});
