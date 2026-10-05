// Notificaciones de Windows (toast) sin dependencias: PowerShell muestra el aviso y, al hacer clic,
// se abre el panel en la tarea correspondiente.
const { spawn } = require('child_process');
const { config } = require('./config');

const escXml = (s) => String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// Identificador de Windows PowerShell registrado en el sistema; los avisos aparecen a su nombre.
const ID_APP = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';
const SCRIPT = [
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
  '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
  '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$xml.LoadXml($env:PANEL_IA_AVISO)',
  `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${ID_APP}').Show([Windows.UI.Notifications.ToastNotification]::new($xml))`,
].join('; ');

// Devuelve una promesa con true si PowerShell pudo mostrar el aviso.
function notificar({ titulo, mensaje, url }) {
  if (!config.avisosWindows || process.platform !== 'win32') return Promise.resolve(false);
  const xml = `<toast activationType="protocol" launch="${escXml(url || `http://localhost:${config.puerto}/`)}">`
    + `<visual><binding template="ToastGeneric"><text>${escXml(titulo)}</text><text>${escXml(mensaje)}</text></binding></visual></toast>`;
  return new Promise((resolve) => {
    let error = '';
    const hijo = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      env: { ...process.env, PANEL_IA_AVISO: xml },
      windowsHide: true,
    });
    hijo.stderr.on('data', (d) => { error += d; });
    hijo.on('error', () => resolve(false));
    hijo.on('close', (codigo) => {
      if (codigo !== 0 || error.trim()) console.error(`No se pudo mostrar el aviso de Windows: ${error.trim() || `código ${codigo}`}`);
      resolve(codigo === 0 && !error.trim());
    });
  });
}

module.exports = { notificar };
