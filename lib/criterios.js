// QA de criterios de aceptación: verificaciones que ejecuta el panel (no la IA), con una lista cerrada
// de acciones y comandos. Nada se ejecuta a través de una shell con texto que venga de la IA.
const fs = require('fs');
const path = require('path');
const { ejecutar, recortar } = require('./util');

// Argumentos extra permitidos en comandos: letras, números y separadores comunes; nada de & | < > ^ % $ etc.
const ARGUMENTO_SEGURO = /^[\w.:/\\=@,-]+$/;

// Divide un comando en palabras respetando comillas simples y dobles.
function dividir(comando) {
  const palabras = [];
  let actual = '';
  let comilla = null;
  let hayPalabra = false;
  for (const c of String(comando || '').trim()) {
    if (comilla) {
      if (c === comilla) comilla = null;
      else actual += c;
      continue;
    }
    if (c === '"' || c === "'") { comilla = c; hayPalabra = true; continue; }
    if (/\s/.test(c)) {
      if (hayPalabra) { palabras.push(actual); actual = ''; hayPalabra = false; }
      continue;
    }
    actual += c;
    hayPalabra = true;
  }
  if (comilla) return null;
  if (hayPalabra) palabras.push(actual);
  return palabras;
}

function dentroDelProyecto(cwd, ruta) {
  if (!ruta) return null;
  const completa = path.resolve(cwd, ruta);
  const relativa = path.relative(cwd, completa);
  return relativa && !relativa.startsWith('..') && !path.isAbsolute(relativa) ? completa : null;
}

// { exe, args, shell } si el comando está permitido; { error } si no.
function validarComando(comando, ctx) {
  const palabras = dividir(comando);
  if (!palabras || !palabras.length) return { error: 'Comando vacío o con comillas sin cerrar.' };
  const [cmd, ...args] = palabras;
  const phpExe = ctx.php ? ctx.php.exe : 'php';

  // En php -l y node --check manda el código de salida; el texto de la salida cambia entre versiones.
  if (cmd === 'php' && args[0] === '-l' && args.length === 2) {
    return dentroDelProyecto(ctx.cwd, args[1]) ? { exe: phpExe, args, soloCodigo: true } : { error: `${args[1]} está fuera del proyecto.` };
  }
  if (cmd === 'php' && args[0] === 'artisan' && args[1] === 'route:list') {
    const opciones = args.slice(2);
    if (opciones.every((a) => a.startsWith('--') && ARGUMENTO_SEGURO.test(a))) return { exe: phpExe, args, arrancaApp: true };
    return { error: 'php artisan route:list solo acepta opciones del tipo --opcion=valor.' };
  }
  if (cmd === 'node' && args[0] === '--check' && args.length === 2) {
    return dentroDelProyecto(ctx.cwd, args[1]) ? { exe: process.execPath, args, soloCodigo: true } : { error: `${args[1]} está fuera del proyecto.` };
  }
  // Las pruebas del proyecto, solo si están configuradas en config/proyectos.json ("pruebas").
  const base = ctx.cfg.pruebas ? dividir(ctx.cfg.pruebas) : null;
  if (base && base.length && base.every((w, i) => palabras[i] === w)) {
    const extra = palabras.slice(base.length);
    if (!extra.every((a) => ARGUMENTO_SEGURO.test(a))) return { error: 'Argumentos no permitidos para el comando de pruebas.' };
    if (base[0] === 'php') return { exe: phpExe, args: palabras.slice(1) };
    // Otros comandos (npm, composer...) necesitan la shell en Windows; los argumentos ya se validaron.
    return { exe: palabras.join(' '), args: [], shell: true };
  }
  return { error: `Comando no permitido para verificar: "${comando}".` };
}

// Los archivos del API que genera los PDF se nombran con su carpeta delante (<carpeta-del-api>/...) o con la ruta completa.
function rutaDelArchivo(ctx, ruta) {
  const repos = ctx.api ? [ctx.api.repo, ctx.api.local].filter(Boolean) : [];
  const normal = String(ruta || '').replace(/\\/g, '/');
  for (const r of repos) {
    if (normal.startsWith(`${r.nombre}/`)) return dentroDelProyecto(r.dir, normal.slice(r.nombre.length + 1));
    const dentro = path.isAbsolute(normal) ? dentroDelProyecto(r.dir, normal) : null;
    if (dentro) return dentro;
  }
  return dentroDelProyecto(ctx.cwd, ruta);
}

async function verificarUno(c, ctx) {
  const archivo = c.archivo ? rutaDelArchivo(ctx, c.archivo) : null;
  switch (c.accion) {
    case 'existe':
      if (!archivo) return { ok: false, invalido: true, salida: 'Falta la ruta del archivo o está fuera del proyecto.' };
      return fs.existsSync(archivo)
        ? { ok: true, salida: `Existe ${c.archivo}.` }
        : { ok: false, salida: `No existe ${c.archivo}.` };
    case 'contiene':
    case 'no_contiene': {
      if (!c.archivo || !c.texto) return { ok: false, invalido: true, salida: 'Faltan el archivo o el texto a buscar.' };
      if (!archivo) return { ok: false, invalido: true, salida: `${c.archivo} está fuera del proyecto.` };
      if (!fs.existsSync(archivo)) return { ok: false, salida: `No existe ${c.archivo}.` };
      const contenido = fs.readFileSync(archivo, 'utf8').replace(/\r\n/g, '\n');
      const esta = contenido.includes(String(c.texto).replace(/\r\n/g, '\n'));
      const ok = c.accion === 'contiene' ? esta : !esta;
      return { ok, salida: `${c.archivo} ${esta ? 'contiene' : 'no contiene'} "${c.texto}".` };
    }
    case 'comando': {
      const v = validarComando(c.comando, ctx);
      if (v.error) return { ok: false, invalido: true, salida: v.error };
      const r = await ejecutar(v.exe, v.args, { cwd: ctx.cwd, env: ctx.env, timeoutMs: 5 * 60000, shell: Boolean(v.shell) });
      const salida = `${r.stdout}\n${r.stderr}`.trim();
      let ok = r.codigo === 0;
      let nota = '';
      if (ok && c.esperado && !v.soloCodigo && !salida.toLowerCase().includes(String(c.esperado).toLowerCase())) {
        ok = false;
        nota = `\n(La salida no incluye "${c.esperado}".)`;
      }
      return { ok, codigo: r.codigo, salida: `${recortar(salida, 3000)}${nota}`.trim() || `(sin salida, código ${r.codigo})` };
    }
    default:
      return { ok: false, invalido: true, salida: `Acción de verificación desconocida: "${c.accion}".` };
  }
}

// Ejecuta los criterios automáticos. Devuelve [{ indice, descripcion, ok, invalido, salida }].
async function verificar(criterios, ctx) {
  const resultados = [];
  for (let i = 0; i < criterios.length; i++) {
    const c = criterios[i];
    if (c.tipo !== 'automatica') continue;
    let r;
    try {
      r = await verificarUno(c, ctx);
    } catch (e) {
      r = { ok: false, salida: e.message };
    }
    resultados.push({ indice: i, descripcion: c.descripcion, ...r });
  }
  return resultados;
}

// Los comandos que arrancan la aplicación (php artisan ...) pueden fallar por el entorno y no por el código.
// Se prueban antes de tocar nada: si ya fallan, ese criterio pasa a revisión manual.
async function comprobarEntorno(criterios, ctx) {
  const inutilizables = [];
  for (let i = 0; i < criterios.length; i++) {
    const c = criterios[i];
    if (c.tipo !== 'automatica' || c.accion !== 'comando') continue;
    const v = validarComando(c.comando, ctx);
    if (v.error || !v.arrancaApp) continue;
    const r = await ejecutar(v.exe, v.args, { cwd: ctx.cwd, env: ctx.env, timeoutMs: 3 * 60000 });
    if (r.codigo !== 0) inutilizables.push({ indice: i, salida: recortar(`${r.stdout}\n${r.stderr}`.trim(), 400) });
  }
  return inutilizables;
}

// Texto para el agente de planificación con lo que el panel sabe verificar en este proyecto.
function accionesPermitidas(ctx) {
  const laravel = ctx.proyecto.tipos.includes('laravel');
  const lineas = [
    '- `existe`: el archivo `archivo` existe.',
    '- `contiene` / `no_contiene`: el archivo `archivo` contiene (o no) el texto literal `texto`, respetando mayúsculas.',
    '- `comando`: el panel ejecuta `comando` en la carpeta del proyecto; debe terminar sin error y, si indicas `esperado`, su salida debe incluir ese texto. Solo estos comandos:',
    '  - `php -l <archivo>`: sintaxis PHP. No pongas `esperado`: basta con que termine sin error.',
  ];
  if (laravel) lineas.push('  - `php artisan route:list` con opciones como `--path=...` o `--name=...`: para comprobar que existe una ruta (pon la URI o el nombre en `esperado`).');
  lineas.push('  - `node --check <archivo.js>`: sintaxis de JavaScript (solo archivos sin import/export). Sin `esperado`.');
  if (ctx.cfg.pruebas) {
    lineas.push(`  - \`${ctx.cfg.pruebas}\`, con argumentos opcionales como \`--filter NombreDeLaPrueba\` o la ruta de un archivo de prueba. Puedes planificar pruebas automatizadas nuevas y verificarlas así.`);
  }
  return lineas.join('\n');
}

module.exports = { verificar, comprobarEntorno, accionesPermitidas, validarComando, dividir };
