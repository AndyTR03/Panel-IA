// El Markdown de la página (web/markdown.js) con textos maliciosos: lo que llega de un issue nunca puede
// crear atributos ni etiquetas que ejecuten código.
const test = require('node:test');
const assert = require('node:assert');
const { md, esc } = require('../web/markdown');

const imagen = (url) => (url.startsWith('/uploads/') ? '/api/tareas/x/adjuntos/a.png' : null);

// Quita el contenido de los atributos (ahí un texto con "onload=" es inofensivo) y busca lo peligroso.
function peligros(html) {
  const sinValores = html.replace(/="[^"]*"/g, '=""');
  return {
    atributoDeEvento: /<[^>]*\son\w+\s*=/i.test(sinValores),
    etiquetaRara: /<(?!\/?(a|img|code|strong|em|p|ul|ol|li|br|span|h\d|blockquote|hr|pre|table|thead|tbody|tr|th|td|div)\b)/i.test(sinValores),
    comillasDescuadradas: (html.match(/"/g) || []).length % 2 !== 0,
    enlaceJavascript: /href="\s*javascript:/i.test(html),
  };
}

const MALICIOSOS = [
  "![x[y](/uploads/abc/a.png) z](http://a/onload=location='javascript:alert%281%29'//)",
  '[a](http://q/onmouseover=alert(1)//)\n- item\nsigue [b](http://x$`)',
  '[c](javascript:alert(1))',
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '`[d](http://e/"onx=1)` y **[f](http://g/)** y ![h`i`](/uploads/j)',
  '\u00000\u0000 texto [k](http://l/\u0000)',
  '| a | b |\n|---|---|\n| ![x[y](/uploads/a) | [z](http://w/"onclick=1) |',
];

for (const texto of MALICIOSOS) {
  test(`no ejecuta código: ${JSON.stringify(texto).slice(0, 50)}`, () => {
    const html = md(texto, imagen);
    assert.deepStrictEqual(peligros(html), { atributoDeEvento: false, etiquetaRara: false, comillasDescuadradas: false, enlaceJavascript: false }, html);
  });
}

test('sigue mostrando bien el Markdown normal', () => {
  const html = md('Texto con [enlace](https://ejemplo.com/a?b=1&c=2), `código`, **negrita**, *cursiva* y ![cap](/uploads/x/y.png)', imagen);
  assert.match(html, /<a href="https:\/\/ejemplo\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener">enlace<\/a>/);
  assert.match(html, /<code>código<\/code>/);
  assert.match(html, /<strong>negrita<\/strong>/);
  assert.match(html, /<em>cursiva<\/em>/);
  assert.match(html, /<img class="img-md" src="\/api\/tareas\/x\/adjuntos\/a\.png" alt="cap">/);
});

test('listas, tablas y bloques de código', () => {
  const html = md('- uno\n- dos\n\n1. a\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n```\n<b>\n```');
  assert.match(html, /<ul><li>uno<\/li><li>dos<\/li><\/ul>/);
  assert.match(html, /<ol><li>a<\/li><\/ol>/);
  assert.match(html, /<td>1<\/td><td>2<\/td>/);
  assert.match(html, /<pre><code>&lt;b&gt;\n<\/code><\/pre>/);
});

test('esc escapa las cinco letras peligrosas', () => {
  assert.strictEqual(esc(`<a href="x" title='y'>&</a>`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  assert.strictEqual(esc(null), '');
});
