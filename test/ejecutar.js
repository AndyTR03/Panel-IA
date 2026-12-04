// Corre todas las pruebas de esta carpeta (npm test). Se pasan los archivos uno por uno porque "node --test" sin
// argumentos también buscaría pruebas dentro de datos/ (las copias de tus proyectos).
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const archivos = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(__dirname, f));
const r = spawnSync(process.execPath, ['--test', ...archivos], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
