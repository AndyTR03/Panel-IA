const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const LIMITE_SALIDA = 8 * 1024 * 1024;

function matarArbol(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
  } else {
    try { process.kill(pid, 'SIGTERM'); } catch { /* ya terminó */ }
  }
}

// Ejecuta un comando y resuelve siempre (nunca rechaza) con { codigo, stdout, stderr }.
// senal: la de la tarea (AbortController). Al cancelarla o pausarla se corta el proceso con todos sus hijos
// (npm, webpack, phpunit…), en vez de dejarlo terminar solo.
function ejecutar(cmd, args = [], { cwd, entrada, timeoutMs = 120000, env, shell = false, senal = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let terminado = false;
    let hijo;
    const cortar = () => {
      stderr += '\n[Detenido: se canceló o pausó la tarea]';
      matarArbol(hijo.pid);
    };
    const fin = (codigo) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(reloj);
      if (senal) senal.removeEventListener('abort', cortar);
      resolve({ codigo, stdout, stderr });
    };
    if (senal && senal.aborted) return resolve({ codigo: -1, stdout: '', stderr: '[No se ejecutó: la tarea ya se canceló o pausó]' });
    try {
      hijo = spawn(cmd, args, { cwd, env: env || process.env, shell, windowsHide: true });
    } catch (e) {
      return resolve({ codigo: -1, stdout: '', stderr: e.message });
    }
    const reloj = setTimeout(() => {
      stderr += `\n[Tiempo agotado tras ${Math.round(timeoutMs / 1000)} s]`;
      matarArbol(hijo.pid);
    }, timeoutMs);
    if (senal) senal.addEventListener('abort', cortar, { once: true });
    hijo.stdout.setEncoding('utf8');
    hijo.stderr.setEncoding('utf8');
    hijo.stdout.on('data', (d) => { if (stdout.length < LIMITE_SALIDA) stdout += d; });
    hijo.stderr.on('data', (d) => { if (stderr.length < LIMITE_SALIDA) stderr += d; });
    hijo.on('error', (e) => { stderr += e.message; fin(-1); });
    hijo.on('close', (codigo) => fin(codigo));
    hijo.stdin.on('error', () => {});
    hijo.stdin.end(entrada != null ? entrada : undefined);
  });
}

// Copia del entorno con una carpeta antepuesta al PATH (en Windows la clave suele ser "Path").
function entornoConRuta(base, carpeta) {
  const env = { ...base };
  if (!carpeta) return env;
  const clave = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[clave] = carpeta + path.delimiter + (env[clave] || '');
  return env;
}

function slug(texto, max = 40) {
  const s = String(texto || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, max).replace(/-+$/, '');
  return s || 'tarea';
}

function nuevoId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function leerJson(archivo, defecto) {
  try { return JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { return defecto; }
}

function escribirJson(archivo, datos) {
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const temporal = `${archivo}.${process.pid}.tmp`;
  const texto = JSON.stringify(datos, null, 2);
  try {
    fs.writeFileSync(temporal, texto);
    fs.renameSync(temporal, archivo);
  } catch {
    // Si el antivirus bloquea el rename, se escribe directo.
    fs.writeFileSync(archivo, texto);
    try { fs.unlinkSync(temporal); } catch { /* no existe */ }
  }
}

function recortar(texto, max) {
  texto = String(texto || '');
  return texto.length <= max ? texto : `[…recortado…]\n${texto.slice(-max)}`;
}

class ErrorHttp extends Error {
  constructor(estado, mensaje) {
    super(mensaje);
    this.estado = estado;
  }
}

module.exports = { ejecutar, matarArbol, entornoConRuta, slug, nuevoId, leerJson, escribirJson, recortar, ErrorHttp };
