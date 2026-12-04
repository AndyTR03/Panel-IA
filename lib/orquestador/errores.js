// Errores con significado para el orquestador: cada uno termina la tarea de otra forma (falla, se cancela, se
// pausa hasta que vuelva la conexión o hasta que se reinicie el límite de uso).
class ErrorTarea extends Error {}
class Cancelado extends Error {}
// Claude no responde (sin internet, DNS, caída de la API) ni después de reintentar: la tarea se pausa y sigue sola.
class SinConexion extends Error {}
// Se acabó el límite de uso de la suscripción de Claude: no es un fallo del trabajo, hay que esperar al reinicio.
class LimiteUso extends Error {
  constructor(hasta, mensaje) {
    super(mensaje);
    this.hasta = hasta;
  }
}

module.exports = { ErrorTarea, Cancelado, SinConexion, LimiteUso };
