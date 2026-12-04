// Prueba con números los cálculos de un componente Vue (.vue) sin compilar ni abrir el navegador: carga su
// <script> (con los helpers .js que importa), arma el componente con props, data, computed y methods, ejecuta
// los métodos de cada caso y compara los valores con los esperados. La usan el panel (criterios con accion
// "casos") y los agentes para comprobar un cálculo antes de entregar.
//
// Uso, en la carpeta del proyecto:
//   node probar-vue.js <archivo.vue> --casos '<json>'   -> casos escritos en la línea de comandos
//   node probar-vue.js <archivo.vue> <casos.json>       -> casos en un archivo
//   node probar-vue.js --tarea <id>                     -> los casos de los criterios del plan de esa tarea
//   node probar-vue.js --ayuda                          -> formato de los casos
//
// El código del proyecto corre en un contexto vm sin require, process ni objetos del panel (todo lo que usa se
// crea dentro del contexto): no puede leer ni escribir archivos ni salir a la red. Compatible con Node 14.
// Código de salida: 0 todo bien, 1 algún caso falló, 2 entrada inválida, 3 el código del proyecto no carga.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RAIZ = path.resolve(__dirname, '..', '..');
const { leerEnv } = require(path.join(RAIZ, 'lib', 'env'));
const TIEMPO_MS = 10000;
// Paquetes de npm que se cargan de verdad (cálculo puro); los demás se reemplazan por un objeto vacío.
const PAQUETES = ['lodash', 'moment', 'decimal.js', 'big.js', 'bignumber.js', 'numeral', 'currency.js', 'accounting', 'accounting-js'];

const AYUDA = `Formato: una lista JSON de casos.
[
  {
    "nombre": "Tiquete con precio sin IVA",
    "datos": { "invoice": { "items": [ ... ] }, "taxes": [ ... ], "advanced_configuration": {} },
    "http": { "/co-advanced-configuration/record": { "data": {} } },
    "llamar": ["load_invoice", { "metodo": "getTaxTotal" }, { "asignar": { "form.items.0.quantity": 2 } }, "calculateTotal", "getLegacyMonetaryTotal"],
    "esperado": { "form.total": 1468, "form.items.0.total_tax": "234.46", "resultado.getLegacyMonetaryTotal.payable_amount": "1468.00" },
    "mostrar": ["form.items.0.price"]
  }
]
- datos: reemplaza propiedades del componente (props y data). Las props van antes de data() y todo se vuelve a
  asignar después, así que también pisa los valores iniciales de data().
- llamar: métodos en orden. "metodo" o { "metodo": "x", "args": [...] }; { "asignar": { "ruta": valor } } cambia un
  valor; "$created" y "$mounted" ejecutan esos hooks. Los watchers y hooks no corren solos.
- esperado: ruta del componente (form.items.0.total) o resultado.<metodo>.<campo> (lo que devolvió ese método) con
  su valor. Los números (también "1468.00") se comparan con tolerancia de medio centavo; lo demás, exacto.
- mostrar: rutas que solo se imprimen, para ver un valor sin compararlo.
- http: respuestas de this.$http / axios: la primera clave contenida en la URL devuelve { data: valor }; sin
  clave, { data: {} }.
Los imports .vue y los paquetes de npm que no son de cálculo se reemplazan por objetos vacíos.`;

function salir(texto, codigo) {
  process.stdout.write(`${texto}\n`);
  process.exit(codigo);
}

// ---------- Carga de módulos (en el panel: solo se leen archivos y se transforma texto) ----------

function aliasesDe(raiz) {
  const alias = {};
  for (const nombre of ['webpack.mix.js', 'webpack.config.js', 'vite.config.js']) {
    let texto;
    try { texto = fs.readFileSync(path.join(raiz, nombre), 'utf8'); } catch (e) { continue; }
    const re = /['"](@[\w-]*)['"]\s*:\s*path\.(?:resolve|join)\(\s*__dirname\s*,\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(texto))) alias[m[1]] = path.resolve(raiz, m[2]);
  }
  return alias;
}

function primerArchivo(candidatos) {
  for (const c of candidatos) {
    try { if (fs.statSync(c).isFile()) return c; } catch (e) { /* no existe */ }
  }
  return null;
}

function tipoDe(archivo) {
  if (archivo.endsWith('.vue')) return 'vue';
  if (archivo.endsWith('.json')) return 'json';
  return 'es';
}

function principalDePaquete(raiz, spec) {
  const dir = path.join(raiz, 'node_modules', spec);
  let main = 'index.js';
  try { main = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).main || main; } catch (e) { /* subruta */ }
  const base = path.join(dir, main);
  return primerArchivo([base, `${base}.js`, path.join(base, 'index.js'), `${dir}.js`]);
}

// { tipo: 'es' | 'cjs' | 'json' | 'vue' | 'stub', archivo }
function resolver(spec, desde, ctx) {
  let base = null;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(desde), spec);
  else {
    const alias = Object.keys(ctx.alias).sort((a, b) => b.length - a.length).find((a) => spec === a || spec.startsWith(`${a}/`));
    if (alias) base = path.join(ctx.alias[alias], spec.slice(alias.length));
  }
  if (base) {
    const archivo = primerArchivo([base, `${base}.js`, `${base}.vue`, `${base}.json`, path.join(base, 'index.js')]);
    return archivo ? { tipo: tipoDe(archivo), archivo } : { tipo: 'stub' };
  }
  const paquete = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  if (PAQUETES.includes(paquete)) {
    const archivo = principalDePaquete(ctx.raiz, spec);
    if (archivo) return { tipo: 'cjs', archivo };
  }
  return { tipo: 'stub' };
}

const saltos = (texto) => '\n'.repeat((String(texto).match(/\n/g) || []).length);

function pares(lista) {
  return lista.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^([\w$]+)\s+as\s+([\w$]+)$/);
    return m ? [m[1], m[2]] : [x, x];
  });
}

// import X, { a as b }, * as N  ->  var X = ...; var b = ...;
function enlaces(clausula, spec) {
  const ref = `__importar(${JSON.stringify(spec)})`;
  const partes = [];
  let resto = clausula.trim();
  const llaves = resto.match(/\{([\s\S]*)\}/);
  if (llaves) resto = resto.replace(llaves[0], '');
  for (const x of resto.split(',').map((s) => s.trim()).filter(Boolean)) {
    const ns = x.match(/^\*\s+as\s+([\w$]+)$/);
    partes.push(ns ? `var ${ns[1]} = ${ref};` : `var ${x} = __porDefecto(${ref});`);
  }
  if (llaves) for (const [a, b] of pares(llaves[1])) partes.push(`var ${b} = ${ref}[${JSON.stringify(a)}];`);
  return partes.join(' ');
}

// ES modules -> función con __exports/__importar, conservando los números de línea.
function transformarEs(codigo, registrar) {
  const nombres = [];
  let s = codigo;
  s = s.replace(/^([ \t]*)export\s+\*\s+from\s+['"]([^'"]+)['"][ \t]*;?/gm, (t, sangria, spec) => {
    registrar(spec);
    return `${sangria}Object.assign(__exports, __importar(${JSON.stringify(spec)}));`;
  });
  s = s.replace(/^([ \t]*)export\s*\{([^}]*)\}\s*from\s+['"]([^'"]+)['"][ \t]*;?/gm, (t, sangria, lista, spec) => {
    registrar(spec);
    return sangria + pares(lista).map(([a, b]) => `__exports[${JSON.stringify(b)}] = __importar(${JSON.stringify(spec)})[${JSON.stringify(a)}];`).join(' ') + saltos(t);
  });
  s = s.replace(/^([ \t]*)import\s+([\w$*{][\s\S]*?)\s+from\s+['"]([^'"]+)['"][ \t]*;?/gm, (t, sangria, clausula, spec) => {
    registrar(spec);
    return sangria + enlaces(clausula, spec) + saltos(t);
  });
  s = s.replace(/^([ \t]*)import\s+['"][^'"]+['"][ \t]*;?/gm, (t, sangria) => sangria);
  s = s.replace(/^([ \t]*)export\s+default\s+/m, '$1__exports.default = ');
  s = s.replace(/^([ \t]*)export\s+((?:async\s+)?function\s*\*?\s*([\w$]+)|(?:const|let|var|class)\s+([\w$]+))/gm, (t, sangria, decl, f, v) => {
    nombres.push([f || v, f || v]);
    return sangria + decl;
  });
  s = s.replace(/^([ \t]*)export\s*\{([^}]*)\}[ \t]*;?/gm, (t, sangria, lista) => {
    nombres.push(...pares(lista));
    return sangria + saltos(t);
  });
  s.replace(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g, (t, spec) => registrar(spec));
  const fin = nombres.map(([a, b]) => `__exports[${JSON.stringify(b)}] = ${a};`).join(' ');
  return `Object.defineProperty(__exports, '__esModule', { value: true }); ${s}\n${fin}`;
}

function scriptDe(fuente, archivo) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(fuente))) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    if (/\blang\s*=\s*["']?ts/.test(m[1])) throw new ErrorEntrada(`${archivo} usa TypeScript: no se puede probar.`);
    if (/\bsetup\b/.test(m[1])) throw new ErrorEntrada(`${archivo} usa <script setup>: no se puede probar.`);
    const inicio = m.index + m[0].indexOf('>') + 1;
    return { codigo: m[2], lineasAntes: (fuente.slice(0, inicio).match(/\n/g) || []).length };
  }
  throw new ErrorEntrada(`${archivo} no tiene <script>.`);
}

class ErrorEntrada extends Error {}

// Lee el .vue y todo lo que importa. Devuelve { modulos: [{ clave, archivo, codigo }], mapa, claveSfc, globales }.
function cargarModulos(archivoVue, ctx) {
  const modulos = [];
  const mapa = {};
  const clavePara = (archivo) => path.relative(ctx.raiz, archivo).replace(/\\/g, '/');

  function visitar(archivo, tipo) {
    const clave = clavePara(archivo);
    if (mapa[clave]) return clave;
    mapa[clave] = {};
    let fuente = fs.readFileSync(archivo, 'utf8');
    let prefijo = '';
    if (tipo === 'sfc') {
      const s = scriptDe(fuente, clave);
      fuente = s.codigo;
      prefijo = '\n'.repeat(s.lineasAntes);
    }
    const registrar = (spec) => {
      if (Object.prototype.hasOwnProperty.call(mapa[clave], spec)) return;
      const r = resolver(spec, archivo, ctx);
      mapa[clave][spec] = null;
      if (['es', 'cjs', 'json'].includes(r.tipo)) mapa[clave][spec] = visitar(r.archivo, r.tipo);
    };
    let codigo;
    if (tipo === 'json') codigo = `module.exports = ${fuente};`;
    else if (tipo === 'cjs') {
      codigo = fuente;
      fuente.replace(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g, (t, spec) => registrar(spec));
    } else codigo = transformarEs(fuente, registrar);
    modulos.push({ clave, archivo, codigo: prefijo + codigo });
    return clave;
  }

  if (!fs.existsSync(archivoVue)) throw new ErrorEntrada(`No existe ${archivoVue}.`);
  const claveSfc = visitar(archivoVue, 'sfc');
  // lodash y moment suelen ser globales (window._, window.moment) aunque el componente no los importe.
  const globales = {};
  for (const [nombre, paquete] of [['_', 'lodash'], ['moment', 'moment']]) {
    const archivo = principalDePaquete(ctx.raiz, paquete);
    if (archivo) globales[nombre] = visitar(archivo, 'cjs');
  }
  return { modulos, mapa, claveSfc, globales };
}

// ---------- Lo que corre dentro del contexto (se envía como texto; no captura nada del panel) ----------

function entorno() {
  var g = globalThis;
  var registro = { mensajes: [], consola: [] };
  var tiene = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };

  var stub = new Proxy(function () {}, {
    get: function (t, k) {
      if (k === 'then' || k === Symbol.iterator) return undefined;
      if (k === Symbol.toPrimitive) return function () { return ''; };
      if (k === 'toJSON') return function () { return null; };
      if (k === 'length') return 0;
      return stub;
    },
    apply: function () { return stub; },
    construct: function () { return stub; },
    has: function () { return false; },
  });
  g.__stub = stub;

  var texto = function (x) {
    if (typeof x === 'string') return x;
    try { return JSON.stringify(x); } catch (e) { return String(x); }
  };
  var anotar = function (prefijo) {
    return function () { registro.consola.push(prefijo + [].slice.call(arguments).map(texto).join(' ')); };
  };
  g.console = { log: anotar(''), info: anotar(''), debug: anotar(''), warn: anotar('[warn] '), error: anotar('[error] '), table: anotar('') };
  g.window = g;
  g.self = g;
  g.document = stub;
  g.navigator = { userAgent: 'probar-vue', language: 'es' };
  g.location = { href: '', origin: '', pathname: '', search: '', hash: '', reload: function () {} };
  var almacen = function () {
    var d = {};
    return {
      getItem: function (k) { return tiene(d, k) ? d[k] : null; },
      setItem: function (k, v) { d[k] = String(v); },
      removeItem: function (k) { delete d[k]; },
      clear: function () { d = {}; },
    };
  };
  g.localStorage = almacen();
  g.sessionStorage = almacen();

  var cola = [];
  var siguienteId = 1;
  g.setTimeout = function (fn, ms) {
    var id = siguienteId++;
    if (typeof fn === 'function') cola.push({ id: id, fn: fn, args: [].slice.call(arguments, 2), ms: Number(ms) || 0 });
    return id;
  };
  g.clearTimeout = function (id) { cola = cola.filter(function (x) { return x.id !== id; }); };
  g.setInterval = function () { return 0; };
  g.clearInterval = function () {};
  g.requestAnimationFrame = function (fn) { return g.setTimeout(fn, 16); };
  g.__correrTimers = function () {
    var lote = cola.sort(function (a, b) { return a.ms - b.ms; });
    cola = [];
    lote.forEach(function (x) {
      try { x.fn.apply(null, x.args); } catch (e) { registro.consola.push('[error] en setTimeout: ' + (e && e.message)); }
    });
  };

  var respuestas = {};
  var http = {};
  ['get', 'post', 'put', 'patch', 'delete'].forEach(function (m) {
    http[m] = function (url) {
      registro.consola.push('[http] ' + m.toUpperCase() + ' ' + url);
      var claves = Object.keys(respuestas);
      for (var i = 0; i < claves.length; i++) {
        if (String(url).indexOf(claves[i]) >= 0) return Promise.resolve({ data: respuestas[claves[i]] });
      }
      return Promise.resolve({ data: {} });
    };
  });
  g.axios = http;

  var avisar = function (tipo) {
    return function (x) { registro.mensajes.push((tipo ? tipo + ': ' : '') + (x && typeof x === 'object' ? (x.message || texto(x)) : String(x))); };
  };
  var mensajero = function () {
    var f = avisar('');
    ['success', 'error', 'warning', 'info'].forEach(function (t) { f[t] = avisar(t); });
    return f;
  };
  g.Vue = {
    set: function (o, k, v) { o[k] = v; return v; },
    delete: function (o, k) { delete o[k]; },
    nextTick: function (fn) { return Promise.resolve().then(fn); },
  };

  g.__fuentes = {};
  g.__mapa = {};
  var cache = {};
  var porDefecto = function (m) { return m && m.__esModule ? m.default : m; };
  var importarClave = function (clave) {
    if (clave == null) return stub;
    if (tiene(cache, clave)) return cache[clave].exports;
    var f = g.__fuentes[clave];
    if (!f) return stub;
    var mod = { exports: {} };
    cache[clave] = mod;
    var deps = g.__mapa[clave] || {};
    var req = function (spec) { return importarClave(tiene(deps, spec) ? deps[spec] : null); };
    f.call(mod.exports, mod.exports, req, porDefecto, mod, mod.exports, req);
    return mod.exports;
  };
  g.__globales = function (globales) {
    Object.keys(globales).forEach(function (nombre) { g[nombre] = importarClave(globales[nombre]); });
  };

  var leerRuta = function (raiz, ruta) {
    return String(ruta).split('.').reduce(function (o, k) { return o == null ? undefined : o[k]; }, raiz);
  };
  var asignarRuta = function (raiz, ruta, valor) {
    var partes = String(ruta).split('.');
    var ultimo = partes.pop();
    var o = leerRuta(raiz, partes.join('.') || undefined);
    if (!partes.length) o = raiz;
    if (o == null) throw new Error('No existe ' + partes.join('.') + ' para asignar ' + ruta + '.');
    o[ultimo] = valor;
  };
  var numero = function (v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
    return null;
  };
  var seguro = function (v) {
    var vistos = [];
    try {
      return JSON.parse(JSON.stringify(v === undefined ? null : v, function (k, x) {
        if (typeof x === 'function') return undefined;
        if (x && typeof x === 'object') {
          if (vistos.indexOf(x) >= 0) return '[circular]';
          vistos.push(x);
        }
        return x;
      }));
    } catch (e) { return String(v); }
  };
  var igual = function (esperado, obtenido) {
    var a = numero(esperado);
    var b = numero(obtenido);
    if (a !== null && b !== null) return Math.abs(a - b) < 0.005;
    return JSON.stringify(seguro(esperado)) === JSON.stringify(seguro(obtenido));
  };

  var opcionesDe = function (comp) {
    var lista = [];
    (function juntar(c) {
      if (!c || typeof c !== 'object') return;
      (c.mixins || []).forEach(juntar);
      if (c.extends) juntar(c.extends);
      lista.push(c);
    })(comp);
    return lista;
  };
  var hooks = function (opciones, nombre) {
    return opciones.map(function (o) { return o[nombre]; }).filter(function (f) { return typeof f === 'function'; });
  };

  var crearVm = function (comp, caso) {
    var opciones = opcionesDe(comp);
    var datos = caso.datos || {};
    var vm = {};
    opciones.forEach(function (o) {
      var props = o.props;
      if (Array.isArray(props)) props.forEach(function (p) { if (!(p in vm)) vm[p] = undefined; });
      else if (props && typeof props === 'object') {
        Object.keys(props).forEach(function (p) {
          var def = props[p] && typeof props[p] === 'object' ? props[p].default : undefined;
          vm[p] = typeof def === 'function' && props[p].type !== Function ? def.call(vm) : def;
        });
      }
    });
    Object.keys(datos).forEach(function (k) { if (k in vm) vm[k] = datos[k]; });
    vm.$set = g.Vue.set;
    vm.$delete = g.Vue.delete;
    vm.$nextTick = g.Vue.nextTick;
    vm.$emit = function (evento) { registro.consola.push('[emit] ' + evento); };
    vm.$on = vm.$off = vm.$once = function () {};
    vm.$message = mensajero();
    vm.$notify = mensajero();
    vm.$confirm = vm.$alert = vm.$prompt = function () { return Promise.resolve({}); };
    vm.$http = http;
    vm.$eventHub = { $emit: function () {}, $on: function () {}, $off: function () {}, $once: function () {} };
    vm.$refs = new Proxy({}, { get: function () { return stub; } });
    vm.$root = vm;
    vm.$parent = stub;
    vm.$el = stub;
    vm.$store = stub;
    vm.$route = { params: {}, query: {}, path: '' };
    vm.$router = { push: function () {}, replace: function () {} };
    vm.$t = function (s) { return s; };
    vm.$options = comp;
    opciones.forEach(function (o) {
      Object.keys(o.methods || {}).forEach(function (k) { vm[k] = o.methods[k].bind(vm); });
    });
    opciones.forEach(function (o) {
      Object.keys(o.computed || {}).forEach(function (k) {
        var c = o.computed[k];
        var get = typeof c === 'function' ? c : c && c.get;
        var set = c && typeof c === 'object' ? c.set : null;
        Object.defineProperty(vm, k, {
          configurable: true,
          get: function () { return get ? get.call(vm, vm) : undefined; },
          set: function (v) { if (set) set.call(vm, v); },
        });
      });
    });
    opciones.forEach(function (o) {
      if (typeof o.data !== 'function') return;
      var d = o.data.call(vm, vm) || {};
      Object.keys(d).forEach(function (k) { vm[k] = d[k]; });
    });
    Object.keys(datos).forEach(function (k) { vm[k] = datos[k]; });
    return { vm: vm, opciones: opciones };
  };

  var estado = { listo: false, salida: null };
  g.__iniciar = function (textoCaso, claveSfc) {
    var caso = JSON.parse(textoCaso);
    respuestas = caso.http || {};
    estado = { listo: false, salida: null };
    (async function () {
      var salida = { nombre: caso.nombre || '', ok: true, fallos: [], valores: {}, error: null };
      try {
        var comp = porDefecto(importarClave(claveSfc));
        if (!comp || typeof comp !== 'object' || comp === stub) throw new Error('El archivo no exporta un componente (export default { ... }).');
        var armado = crearVm(comp, caso);
        var vm = armado.vm;
        var resultado = {};
        var pasos = caso.llamar || [];
        for (var i = 0; i < pasos.length; i++) {
          var paso = typeof pasos[i] === 'string' ? { metodo: pasos[i] } : pasos[i];
          if (paso.asignar) {
            Object.keys(paso.asignar).forEach(function (ruta) { asignarRuta(vm, ruta, paso.asignar[ruta]); });
            continue;
          }
          if (paso.metodo === '$created' || paso.metodo === '$mounted') {
            var lista = hooks(armado.opciones, paso.metodo.slice(1));
            for (var j = 0; j < lista.length; j++) await lista[j].call(vm);
            continue;
          }
          if (typeof vm[paso.metodo] !== 'function') throw new Error('El componente no tiene el método ' + paso.metodo + '.');
          var r = vm[paso.metodo].apply(vm, paso.args || []);
          if (r && typeof r.then === 'function') r = await r;
          resultado[paso.metodo] = r;
        }
        var raiz = function (ruta) { return String(ruta).indexOf('resultado.') === 0 ? { resultado: resultado } : vm; };
        var esperado = caso.esperado || {};
        Object.keys(esperado).forEach(function (ruta) {
          var obtenido = leerRuta(raiz(ruta), ruta);
          if (!igual(esperado[ruta], obtenido)) {
            salida.ok = false;
            salida.fallos.push({ ruta: ruta, esperado: seguro(esperado[ruta]), obtenido: seguro(obtenido) });
          }
        });
        (caso.mostrar || []).forEach(function (ruta) { salida.valores[ruta] = seguro(leerRuta(raiz(ruta), ruta)); });
      } catch (e) {
        salida.ok = false;
        salida.error = e && e.stack
          ? String(e.stack).split('\n').filter(function (l, i) { return i === 0 || !/probar-vue|evalmachine|vm\.js|node:vm|internal\//.test(l); }).slice(0, 5).join('\n')
          : String(e);
      }
      salida.mensajes = registro.mensajes.slice(0, 10);
      salida.consola = registro.consola.filter(function (l) { return l.indexOf('[http]') !== 0 && l.indexOf('[emit]') !== 0; }).slice(0, 10);
      estado.salida = JSON.stringify(salida);
      estado.listo = true;
    })();
  };
  g.__estado = function () {
    if (estado.listo) return 'listo';
    return cola.length ? 'timers' : 'esperando';
  };
  g.__salida = function () { return estado.salida; };
}

// ---------- Ejecución ----------

function describirError(e) {
  const texto = String(e && e.stack ? e.stack : e);
  if (/Script execution timed out/i.test(texto)) return `Tardó más de ${TIEMPO_MS / 1000} s (¿un ciclo infinito?).`;
  return texto.split('\n').filter((l) => !/^\s+at .*(?:vm\.js|node:|internal\/|probar-vue|evalmachine)/.test(l)).slice(0, 6).join('\n');
}

function crearContexto(carga) {
  const contexto = vm.createContext({}, { microtaskMode: 'afterEvaluate' });
  vm.runInContext(`(${entorno.toString()})();`, contexto, { filename: 'probar-vue-entorno.js', timeout: TIEMPO_MS });
  vm.runInContext(`__mapa = ${JSON.stringify(carga.mapa)};`, contexto, { timeout: TIEMPO_MS });
  for (const m of carga.modulos) {
    vm.runInContext(`__fuentes[${JSON.stringify(m.clave)}] = function (__exports, __importar, __porDefecto, module, exports, require) {${m.codigo}\n};`,
      contexto, { filename: m.archivo, timeout: TIEMPO_MS });
  }
  vm.runInContext(`__globales(${JSON.stringify(carga.globales)});`, contexto, { timeout: TIEMPO_MS });
  return contexto;
}

// Devuelve { errorCarga, resultados: [{ nombre, ok, fallos, valores, error, mensajes, consola }] }.
function correrCasos(archivoVue, casos, raiz) {
  const ctx = { raiz, alias: aliasesDe(raiz) };
  const carga = cargarModulos(path.resolve(raiz, archivoVue), ctx);
  const resultados = [];
  for (const caso of casos) {
    const nombre = caso && caso.nombre ? caso.nombre : `Caso ${resultados.length + 1}`;
    let contexto;
    try {
      contexto = crearContexto(carga);
    } catch (e) {
      return { errorCarga: describirError(e), resultados };
    }
    try {
      vm.runInContext(`__iniciar(${JSON.stringify(JSON.stringify(caso))}, ${JSON.stringify(carga.claveSfc)});`, contexto, { timeout: TIEMPO_MS });
      for (let i = 0; i < 100 && vm.runInContext('__estado()', contexto, { timeout: TIEMPO_MS }) === 'timers'; i++) {
        vm.runInContext('__correrTimers();', contexto, { timeout: TIEMPO_MS });
      }
      const texto = vm.runInContext('__salida()', contexto, { timeout: TIEMPO_MS });
      resultados.push(texto ? JSON.parse(texto)
        : { nombre, ok: false, fallos: [], error: 'El caso no terminó: algún método espera algo que no llega (una respuesta del servidor que no está en "http" o un temporizador).' });
    } catch (e) {
      resultados.push({ nombre, ok: false, fallos: [], error: describirError(e) });
    }
  }
  return { errorCarga: null, resultados };
}

const mostrarValor = (v) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));

function informe(titulo, r) {
  const lineas = [];
  if (titulo) lineas.push(titulo);
  if (r.errorCarga) {
    lineas.push(`NO CARGA: ${r.errorCarga}`);
    return lineas.join('\n');
  }
  for (const c of r.resultados) {
    lineas.push(`${c.ok ? 'OK   ' : 'FALLA'} ${c.nombre}`);
    for (const f of c.fallos || []) lineas.push(`      ${f.ruta}: esperado ${mostrarValor(f.esperado)}, obtuvo ${mostrarValor(f.obtenido)}`);
    if (c.error) lineas.push(...c.error.split('\n').map((l) => `      ${l}`));
    for (const ruta of Object.keys(c.valores || {})) lineas.push(`      ${ruta} = ${mostrarValor(c.valores[ruta])}`);
    if (!c.ok) {
      for (const m of c.mensajes || []) lineas.push(`      mensaje: ${m}`);
      for (const m of c.consola || []) lineas.push(`      consola: ${m}`);
    }
  }
  const bien = r.resultados.filter((c) => c.ok).length;
  lineas.push(`${bien} de ${r.resultados.length} caso(s) correctos.`);
  return lineas.join('\n');
}

function leerCasos(valor, origen) {
  let casos;
  try {
    casos = typeof valor === 'string' ? JSON.parse(valor) : valor;
  } catch (e) {
    throw new ErrorEntrada(`Los casos de ${origen} no son JSON válido: ${e.message}`);
  }
  if (casos && !Array.isArray(casos) && Array.isArray(casos.casos)) casos = casos.casos;
  if (casos && !Array.isArray(casos)) casos = [casos];
  if (!casos || !casos.length) throw new ErrorEntrada(`No hay casos en ${origen}.`);
  return casos;
}

function casosDeTarea(id) {
  const env = leerEnv(path.join(RAIZ, '.env'));
  const datos = path.resolve(RAIZ, process.env.PANEL_DATOS || env.PANEL_DATOS || 'datos');
  const archivo = path.join(datos, 'tareas', `${String(id).replace(/[^\w-]/g, '')}.json`);
  let tarea;
  try { tarea = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch (e) { throw new ErrorEntrada(`No encontré la tarea ${id}.`); }
  const criterios = ((tarea.plan && tarea.plan.criterios) || []).filter((c) => c.accion === 'casos');
  if (!criterios.length) throw new ErrorEntrada(`El plan de la tarea ${id} no tiene criterios con casos.`);
  return criterios.map((c) => ({ titulo: `Criterio: ${c.descripcion} (${c.archivo})`, archivo: c.archivo, casos: leerCasos(c.casos, `"${c.descripcion}"`) }));
}

function principal() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--ayuda') || args.includes('--help')) salir(`${AYUDA}`, args.length ? 0 : 2);
  const raiz = process.cwd();
  let grupos;
  try {
    const iTarea = args.indexOf('--tarea');
    if (iTarea >= 0) grupos = casosDeTarea(args[iTarea + 1]);
    else {
      const archivo = args[0];
      const iCasos = args.indexOf('--casos');
      let casos;
      if (iCasos >= 0) casos = leerCasos(args[iCasos + 1], '--casos');
      else if (args[1]) {
        let texto;
        try { texto = fs.readFileSync(path.resolve(raiz, args[1]), 'utf8'); } catch (e) { throw new ErrorEntrada(`No pude leer ${args[1]}.`); }
        casos = leerCasos(texto.replace(/^﻿/, ''), args[1]);
      } else throw new ErrorEntrada('Faltan los casos: --casos \'<json>\' o un archivo .json. Usa --ayuda para ver el formato.');
      grupos = [{ titulo: '', archivo, casos }];
    }
  } catch (e) {
    salir(e instanceof ErrorEntrada ? e.message : describirError(e), 2);
  }
  let codigo = 0;
  const salidas = [];
  for (const grupo of grupos) {
    let r;
    try {
      r = correrCasos(grupo.archivo, grupo.casos, raiz);
    } catch (e) {
      if (e instanceof ErrorEntrada) salir(e.message, 2);
      r = { errorCarga: describirError(e), resultados: [] };
    }
    salidas.push(informe(grupo.titulo, r));
    if (r.errorCarga) codigo = 3;
    else if (codigo === 0 && r.resultados.some((c) => !c.ok)) codigo = 1;
  }
  salir(salidas.join('\n\n'), codigo);
}

if (require.main === module) principal();

module.exports = { correrCasos, informe, leerCasos };
