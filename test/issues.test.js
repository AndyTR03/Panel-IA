// Issues de GitLab o GitHub detrás de la misma interfaz. Las respuestas de GitHub se simulan: no se usa la red.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.PANEL_DATOS = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-datos-'));
const { config } = require('../lib/config');
const proyectos = require('../lib/proyectos');
const issues = require('../lib/issues');
const github = require('../lib/issues/github');

const remotoGithub = { tipo: 'github', host: 'github.com', ruta: 'duena/repo' };

// fetch simulado: cada prueba dice qué responder según la dirección; se guardan las direcciones pedidas.
let pedidas = [];
function simular(responder) {
  pedidas = [];
  global.fetch = async (url, opciones = {}) => {
    pedidas.push({ url: String(url), headers: opciones.headers || {} });
    const r = responder(String(url));
    const cuerpo = r.buffer || Buffer.from(JSON.stringify(r.datos === undefined ? {} : r.datos));
    return {
      ok: (r.estado || 200) < 400,
      status: r.estado || 200,
      headers: new Map(Object.entries(r.cabeceras || {})),
      json: async () => JSON.parse(cuerpo.toString()),
      arrayBuffer: async () => cuerpo,
    };
  };
}
const issue = (n, extra = {}) => ({
  number: n, title: `Issue ${n}`, body: 'texto', labels: [{ name: 'bug' }], user: { login: 'ana' }, assignees: [],
  html_url: `https://github.com/duena/repo/issues/${n}`, updated_at: '2026-12-01T00:00:00Z', created_at: '2026-11-01T00:00:00Z', ...extra,
});

test.beforeEach(() => { config.githubToken = 'ghp_prueba_de_mentira_123456'; });

test('el proveedor sale del remoto: github.com es GitHub y lo demás GitLab', () => {
  assert.strictEqual(proyectos.analizarRemoto('https://github.com/duena/repo.git').tipo, 'github');
  assert.strictEqual(proyectos.analizarRemoto('git@github.com:duena/repo.git').tipo, 'github');
  assert.strictEqual(proyectos.analizarRemoto('https://gitlab.empresa.com/grupo/sub/repo.git').tipo, 'gitlab');
  assert.ok(issues.soportado(remotoGithub));
  assert.strictEqual(issues.nombre(remotoGithub), 'GitHub');
  assert.ok(!issues.soportado({ tipo: null, ruta: null }));
  assert.throws(() => issues.listarIssues({ tipo: null }), /ni de GitHub/);
});

test('GitHub: lista issues sin los pull requests y calcula las páginas con Link', async () => {
  simular(() => ({
    datos: [issue(1), issue(2, { pull_request: {} }), issue(3)],
    cabeceras: { link: '<https://api.github.com/repos/duena/repo/issues?page=2>; rel="next", <https://api.github.com/repos/duena/repo/issues?page=4>; rel="last"' },
  }));
  const r = await issues.listarIssues(remotoGithub, { etiqueta: 'bug', orden: 'created_at', direccion: 'asc' });
  assert.deepStrictEqual(r.issues.map((i) => i.iid), [1, 3]);
  assert.strictEqual(r.paginas, 4);
  assert.strictEqual(r.issues[0].autorUsuario, 'ana');
  const url = new URL(pedidas[0].url);
  assert.strictEqual(url.pathname, '/repos/duena/repo/issues');
  assert.strictEqual(url.searchParams.get('labels'), 'bug');
  assert.strictEqual(url.searchParams.get('sort'), 'created');
  assert.strictEqual(url.searchParams.get('direction'), 'asc');
  assert.strictEqual(pedidas[0].headers.Authorization, 'Bearer ghp_prueba_de_mentira_123456');
});

test('GitHub: buscar texto o excluir etiquetas usa el buscador de GitHub', async () => {
  simular(() => ({ datos: { total_count: 250, items: [issue(7)] } }));
  const r = await issues.listarIssues(remotoGithub, { buscar: 'factura', excluir: 'wontfix,duplicado', autor: 'ana' });
  const url = new URL(pedidas[0].url);
  assert.strictEqual(url.pathname, '/search/issues');
  assert.strictEqual(url.searchParams.get('q'), 'repo:duena/repo is:issue is:open factura -label:"wontfix" -label:"duplicado" author:ana');
  assert.strictEqual(r.total, 250);
  assert.strictEqual(r.paginas, 3);
});

test('GitHub: sin token avisa con un mensaje que dice qué hacer', async () => {
  config.githubToken = '';
  simular(() => ({ estado: 404, datos: { message: 'Not Found' } }));
  // Si en este equipo hay sesión de GitHub CLI, el panel la usa: la prueba solo exige un mensaje claro.
  await assert.rejects(issues.listarIssues(remotoGithub), /GitHub no encontró/);
});

test('GitHub: empareja cada imagen del texto con su dirección descargable del HTML', () => {
  const md = 'Mira ![pantalla](https://github.com/user-attachments/assets/aaa) y ![logo](https://otro.sitio/logo.png)\n<img width="300" alt="detalle" src="https://github.com/user-attachments/assets/bbb">';
  const html = '<p><img src="https://private-user-images.githubusercontent.com/1/aaa.png?jwt=x" alt="pantalla"> <img src="https://camo.githubusercontent.com/zz" data-canonical-src="https://otro.sitio/logo.png"></p>'
    + '<img src="https://private-user-images.githubusercontent.com/1/bbb.png?jwt=y" alt="detalle"><img class="emoji" src="https://github.githubassets.com/e.png">';
  assert.deepStrictEqual(github.emparejar(md, html), [
    { nombre: 'pantalla', url: 'https://github.com/user-attachments/assets/aaa', descarga: 'https://private-user-images.githubusercontent.com/1/aaa.png?jwt=x' },
    { nombre: 'detalle', url: 'https://github.com/user-attachments/assets/bbb', descarga: 'https://private-user-images.githubusercontent.com/1/bbb.png?jwt=y' },
  ]);
});

test('GitHub: descarga las imágenes del issue y no manda el token fuera de github.com', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
  simular((url) => {
    if (url.includes('/comments')) return { datos: [] };
    if (url.startsWith('https://api.github.com/')) {
      return { datos: issue(5, { body: '![a](https://github.com/user-attachments/assets/aaa)', body_html: '<img src="https://private-user-images.githubusercontent.com/1/aaa.png?jwt=x" alt="a">' }) };
    }
    return { buffer: png };
  });
  const lista = await issues.imagenesDelIssue(remotoGithub, { iid: 5 });
  assert.strictEqual(lista.length, 1);
  assert.strictEqual(lista[0].url, 'https://github.com/user-attachments/assets/aaa');
  assert.ok((await lista[0].descargar()).equals(png));
  const descarga = pedidas.find((p) => p.url.startsWith('https://private-user-images.'));
  assert.ok(descarga && !descarga.headers.Authorization, 'el token no debe ir a otro sitio');
});

test('GitLab: encuentra las imágenes subidas y deja fuera los PDF', async () => {
  const lista = await issues.imagenesDelIssue({ tipo: 'gitlab', host: 'gitlab.com', ruta: 'g/r' }, {
    descripcion: '![captura](/uploads/0123456789abcdef0123456789abcdef/captura%20uno.png) [doc](/uploads/0123456789abcdef0123456789abcdef/manual.pdf)',
    comentarios: [{ texto: 'otra vez ![captura](/uploads/0123456789abcdef0123456789abcdef/captura%20uno.png)' }],
  });
  assert.deepStrictEqual(lista.map((i) => [i.nombre, i.url]), [['captura uno.png', '/uploads/0123456789abcdef0123456789abcdef/captura%20uno.png']]);
});
