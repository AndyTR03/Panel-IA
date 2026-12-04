// DIAN simulada para la empresa de prueba con guardado (lib/sandbox.js): el API de prueba manda aquí los documentos en
// vez de a la DIAN. Responde como el servicio real (SOAP 1.2, WcfDianCustomerServices) para que el flujo completo
// funcione: factura, POS, notas, nómina y eventos quedan "aceptados", con el CUFE que calculó el API. Nada sale del
// equipo. Cada envío queda en datos/sandbox/dian-simulada.log.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { config } = require('./config');

const LOG = path.join(config.datos, 'sandbox', 'dian-simulada.log');
const LIMITE = 30 * 1024 * 1024;
// Envíos asíncronos (set de pruebas): el resultado se entrega cuando el API lo consulta con GetStatusZip.
const pendientes = new Map();

// Primer archivo de un zip (los envíos a la DIAN traen uno solo: el XML firmado).
function primerArchivoDelZip(buf) {
  let fin = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { fin = i; break; }
  }
  if (fin < 0) return null;
  const central = buf.readUInt32LE(fin + 16);
  if (buf.readUInt32LE(central) !== 0x02014b50) return null;
  const metodo = buf.readUInt16LE(central + 10);
  const tamano = buf.readUInt32LE(central + 20);
  const largoNombre = buf.readUInt16LE(central + 28);
  const nombre = buf.toString('utf8', central + 46, central + 46 + largoNombre);
  const local = buf.readUInt32LE(central + 42);
  const inicio = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const datos = buf.subarray(inicio, inicio + tamano);
  return { nombre, contenido: (metodo === 8 ? zlib.inflateRawSync(datos) : datos).toString('utf8') };
}

const etiqueta = (xml, nombre) => {
  const m = String(xml).match(new RegExp(`<(?:\\w+:)?${nombre}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${nombre}>`));
  return m ? m[1].trim() : '';
};

function horaColombia() {
  const d = new Date(Date.now() - 5 * 3600 * 1000);
  return { fecha: d.toISOString().slice(0, 10), hora: `${d.toISOString().slice(11, 19)}-05:00` };
}

// ApplicationResponse mínimo: el API lee su fecha y hora de validación y lo adjunta al AttachedDocument.
function applicationResponse(clave) {
  const { fecha, hora } = horaColombia();
  const xml = '<?xml version="1.0" encoding="utf-8" standalone="no"?>'
    + '<ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2">'
    + `<IssueDate>${fecha}</IssueDate><IssueTime>${hora}</IssueTime>`
    + '<Note>Respuesta de la DIAN simulada del Panel IA: este documento no se envió a la DIAN.</Note>'
    + `<DocumentReference><UUID>${clave}</UUID></DocumentReference>`
    + '</ApplicationResponse>';
  return Buffer.from(xml, 'utf8').toString('base64');
}

function respuestaDian({ clave, archivo, valido = true, mensaje }) {
  return '<b:ErrorMessage xmlns:c="http://schemas.microsoft.com/2003/10/Serialization/Arrays"/>'
    + `<b:IsValid>${valido ? 'true' : 'false'}</b:IsValid><b:StatusCode>${valido ? '00' : '99'}</b:StatusCode>`
    + `<b:StatusDescription>${valido ? 'Procesado Correctamente.' : 'Documento con errores en campos mandatorios.'}</b:StatusDescription>`
    + `<b:StatusMessage>${mensaje}</b:StatusMessage>`
    + `<b:XmlBase64Bytes>${valido ? applicationResponse(clave) : ''}</b:XmlBase64Bytes><b:XmlBytes i:nil="true"/>`
    + `<b:XmlDocumentKey>${clave}</b:XmlDocumentKey><b:XmlFileName>${archivo}</b:XmlFileName>`;
}

function envolver(accion, resultado) {
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing">'
    + `<s:Header><a:Action s:mustUnderstand="1">http://wcf.dian.colombia/IWcfDianCustomerServices/${accion}Response</a:Action></s:Header>`
    + `<s:Body><${accion}Response xmlns="http://wcf.dian.colombia">`
    + `<${accion}Result xmlns:b="http://schemas.datacontract.org/2004/07/DianResponse" xmlns:i="http://www.w3.org/2001/XMLSchema-instance">${resultado}</${accion}Result>`
    + `</${accion}Response></s:Body></s:Envelope>`;
}

// Lo que trae el zip de un envío: nombre del XML (sin extensión) y su clave (CUFE, CUDE o CUNE).
function documentoDelEnvio(cuerpo) {
  const base64 = etiqueta(cuerpo, 'contentFile');
  let archivo = etiqueta(cuerpo, 'fileName').replace(/\.(zip|xml)$/i, '');
  let clave = '';
  let numero = '';
  try {
    const xml = primerArchivoDelZip(Buffer.from(base64, 'base64'));
    if (xml) {
      archivo = xml.nombre.replace(/\.xml$/i, '');
      clave = etiqueta(xml.contenido, 'UUID') || (xml.contenido.match(/\bCUNE="([0-9a-f]+)"/i) || [])[1] || '';
      numero = etiqueta(xml.contenido, 'ID');
    }
  } catch { /* zip ilegible: se responde igual, sin clave */ }
  return { archivo, clave: clave || crypto.createHash('sha384').update(base64).digest('hex'), numero };
}

function registrar(linea) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${linea}\n`);
  } catch { /* sin registro no se corta el envío */ }
}

function responderSoap(cuerpo) {
  const accion = (String(cuerpo).match(/<soap:Body>\s*<wcf:(\w+)/i) || String(cuerpo).match(/<wcf:(\w+)/) || [])[1] || 'Desconocida';
  const aceptado = (doc) => `Documento ${doc.numero || doc.archivo} aceptado por la DIAN simulada del Panel IA (no se envió a la DIAN).`;
  if (['SendBillSync', 'SendNominaSync', 'SendEventUpdateStatus'].includes(accion)) {
    const doc = documentoDelEnvio(cuerpo);
    registrar(`${accion} ${doc.numero || doc.archivo} aceptado`);
    return envolver(accion, respuestaDian({ ...doc, mensaje: aceptado(doc) }));
  }
  if (['SendTestSetAsync', 'SendBillAsync', 'SendNominaAsync'].includes(accion)) {
    const doc = documentoDelEnvio(cuerpo);
    const zipKey = crypto.randomUUID();
    pendientes.set(zipKey, doc);
    registrar(`${accion} ${doc.numero || doc.archivo} recibido (ZipKey ${zipKey})`);
    return envolver(accion, `<b:ErrorMessageList xmlns:c="http://schemas.datacontract.org/2004/07/XmlParamsResponseTrackId"/><b:ZipKey>${zipKey}</b:ZipKey>`);
  }
  if (accion === 'GetStatusZip') {
    const clave = etiqueta(cuerpo, 'trackId');
    const doc = pendientes.get(clave) || { archivo: clave, clave, numero: '' };
    registrar(`GetStatusZip ${clave} aceptado`);
    return envolver(accion, `<b:DianResponse>${respuestaDian({ ...doc, mensaje: aceptado(doc) })}</b:DianResponse>`);
  }
  if (accion === 'GetStatus' || accion === 'GetStatusEvent') {
    const clave = etiqueta(cuerpo, 'trackId');
    registrar(`${accion} ${clave} aceptado`);
    return envolver(accion, respuestaDian({ clave, archivo: clave, mensaje: 'Documento aceptado por la DIAN simulada del Panel IA.' }));
  }
  // Consultas que solo tiene la DIAN real (rangos de numeración, adquirentes, XML por CUFE): no hay datos que dar.
  registrar(`${accion} sin datos (consulta no disponible en la DIAN simulada)`);
  return envolver(accion, respuestaDian({ clave: '', archivo: '', valido: false, mensaje: `La DIAN simulada del Panel IA no tiene datos para ${accion}.` }));
}

// Manejador HTTP: el servidor del panel le pasa todo lo que llega a /dian-simulada/.
function atender(req, res) {
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('DIAN simulada del Panel IA: los documentos de la empresa de prueba llegan aquí y nunca a la DIAN.');
  }
  const partes = [];
  let total = 0;
  req.on('data', (c) => {
    total += c.length;
    if (total <= LIMITE) partes.push(c);
  });
  req.on('end', () => {
    let xml;
    try {
      xml = responderSoap(Buffer.concat(partes).toString('utf8'));
    } catch (e) {
      registrar(`Error al responder: ${e.message}`);
      xml = envolver('Desconocida', respuestaDian({ clave: '', archivo: '', valido: false, mensaje: `Error en la DIAN simulada: ${e.message}` }));
    }
    res.writeHead(200, { 'Content-Type': 'application/soap+xml; charset=utf-8' });
    res.end(xml);
  });
}

// Líneas del registro desde una posición (para que la herramienta del navegador diga qué se "envió").
function leerRegistroDesde(posicion) {
  try {
    const tam = fs.statSync(LOG).size;
    if (tam <= posicion) return { lineas: [], posicion: tam };
    const fd = fs.openSync(LOG, 'r');
    const buf = Buffer.alloc(tam - posicion);
    fs.readSync(fd, buf, 0, buf.length, posicion);
    fs.closeSync(fd);
    return { lineas: buf.toString('utf8').split(/\r?\n/).filter(Boolean), posicion: tam };
  } catch {
    return { lineas: [], posicion };
  }
}

const tamanoRegistro = () => { try { return fs.statSync(LOG).size; } catch { return 0; } };

module.exports = { atender, responderSoap, leerRegistroDesde, tamanoRegistro, primerArchivoDelZip, LOG };
