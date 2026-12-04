// La consulta de los agentes a MySQL (herramientas/agentes/consultar-bd.js) solo deja pasar una lectura.
const test = require('node:test');
const assert = require('node:assert');
const { validar } = require('../herramientas/agentes/consultar-bd');

const RECHAZADAS = [
  ['dos sentencias', 'SELECT 1; DROP TABLE x'],
  ['\\g del cliente mysql', 'SELECT 1 \\g SET GLOBAL general_log=1'],
  ['\\! del cliente mysql', 'SELECT 1 \\! calc'],
  ['\\T del cliente mysql', 'SELECT 1 \\T C:/x.txt'],
  ['escritura', 'UPDATE documents SET total = 0'],
  ['borrado', 'DELETE FROM documents'],
  ['archivo de salida', "SELECT * FROM users INTO OUTFILE 'C:/x.txt'"],
  ['leer archivos', "SELECT LOAD_FILE('C:/windows/win.ini')"],
  ['bloqueo', 'SELECT * FROM documents FOR UPDATE'],
  ['vacía', '   '],
];
for (const [nombre, sql] of RECHAZADAS) {
  test(`rechaza: ${nombre}`, () => assert.ok(validar(sql).error, JSON.stringify(validar(sql))));
}

const ACEPTADAS = [
  'SELECT * FROM documents WHERE id = 3',
  'SHOW TABLES',
  'SHOW CHARACTER SET',
  'DESCRIBE documents',
  'EXPLAIN SELECT 1',
  "SELECT 'a\\'b', \"x\\\\y\" FROM t",
  "SELECT 'línea1\nlínea2' AS t",
  'select 1; ',
];
for (const sql of ACEPTADAS) {
  test(`acepta: ${JSON.stringify(sql)}`, () => assert.ok(validar(sql).sql, JSON.stringify(validar(sql))));
}

test('los saltos de línea fuera de los textos pasan a ser espacios (source, system… dejan de ser comandos)', () => {
  assert.strictEqual(validar('SELECT 1\nsystem calc').sql, 'SELECT 1 system calc');
  assert.strictEqual(validar("SELECT 'a\nb'").sql, "SELECT 'a\nb'");
});
