// Issues de cualquier proveedor detrás de una sola interfaz: el panel no sabe si vienen de GitLab o de GitHub.
// El proveedor sale del remoto del proyecto (origin, o "issues" en config/proyectos.json).
//
// Para sumar otro (Gitea, Bitbucket, Azure DevOps…): un archivo en esta carpeta que exporte lo mismo que
// gitlab.js y github.js (NOMBRE, tieneToken, listarIssues, listarEtiquetas, listarMiembros, obtenerIssue,
// imagenesDelIssue, probarToken), agregarlo a PROVEEDORES y reconocer su remoto en lib/proyectos.js.
const { ErrorHttp } = require('../util');

const PROVEEDORES = {
  gitlab: require('./gitlab'),
  github: require('./github'),
};

const proveedor = (tipo) => PROVEEDORES[tipo] || null;
const soportado = (remoto) => Boolean(remoto && remoto.ruta && proveedor(remoto.tipo));
// "GitLab", "GitHub"… o un nombre genérico si el remoto es de otro sitio.
const nombre = (remoto) => (remoto && proveedor(remoto.tipo) ? proveedor(remoto.tipo).NOMBRE : 'el repositorio remoto');

function de(remoto) {
  if (!soportado(remoto)) throw new ErrorHttp(400, 'Este proyecto no tiene un remoto de GitLab ni de GitHub: usa una petición propia.');
  return proveedor(remoto.tipo);
}

module.exports = {
  TIPOS: Object.keys(PROVEEDORES),
  proveedor,
  soportado,
  nombre,
  listarIssues: (remoto, filtros) => de(remoto).listarIssues(remoto, filtros),
  listarEtiquetas: (remoto) => de(remoto).listarEtiquetas(remoto),
  listarMiembros: (remoto) => de(remoto).listarMiembros(remoto),
  obtenerIssue: (remoto, iid) => de(remoto).obtenerIssue(remoto, iid),
  // [{ nombre, url (como aparece en el texto del issue), descargar() → Buffer }]
  imagenesDelIssue: (remoto, issue) => de(remoto).imagenesDelIssue(remoto, issue),
};
