// Esquemas JSON de la respuesta de cada agente: el motor (Claude Code u OpenCode) los usa para exigir esa forma.

const lista = (items, extra = {}) => ({ type: 'array', items, ...extra });
const texto = { type: 'string' };
const ESQUEMAS = {
  investigar: {
    type: 'object',
    properties: {
      resumen: texto,
      interpretacion: texto,
      existente: lista({
        type: 'object',
        properties: {
          que: texto,
          donde: texto,
          relacion: { type: 'string', enum: ['es_lo_que_se_pide', 'se_puede_extender', 'relacionado', 'no_sirve'] },
          nota: texto,
        },
        required: ['que', 'donde', 'relacion', 'nota'],
      }),
      tipo_de_cambio: { type: 'string', enum: ['modificar_existente', 'extender_existente', 'crear_nuevo', 'mixto'] },
      terminos: lista({ type: 'object', properties: { cliente: texto, sistema: texto }, required: ['cliente', 'sistema'] }, { maxItems: 5 }),
      busquedas: texto,
      archivos: lista({ type: 'object', properties: { ruta: texto, motivo: texto }, required: ['ruta', 'motivo'] }),
      notas: texto,
      dudas: lista(texto),
      bloqueante: { type: 'boolean' },
      motivo_bloqueo: texto,
      rama_base_sugerida: texto,
      // Páginas del manual del sistema que explican lo que toca el pedido: las reciben los demás agentes.
      documentacion: lista({ type: 'object', properties: { ruta: texto, por_que: texto }, required: ['ruta', 'por_que'] }, { maxItems: 4 }),
      // Notas de la memoria de Claude Code del proyecto que aplican al pedido: las reciben los demás agentes.
      memorias: lista({ type: 'object', properties: { archivo: texto, por_que: texto }, required: ['archivo', 'por_que'] }, { maxItems: 8 }),
      // Temas de lecciones que aplican al pedido: los demás agentes reciben esas y las generales.
      lecciones: lista(texto, { maxItems: 8 }),
    },
    required: ['resumen', 'interpretacion', 'existente', 'tipo_de_cambio', 'busquedas', 'archivos', 'notas', 'dudas', 'bloqueante'],
  },
  planificar: {
    type: 'object',
    properties: {
      resumen: texto,
      titulo_commit: texto,
      tipo_commit: { type: 'string', enum: ['feature', 'fix'] },
      enfoque: {
        type: 'object',
        properties: {
          tipo: { type: 'string', enum: ['modificar_existente', 'extender_existente', 'crear_nuevo', 'mixto'] },
          explicacion: texto,
          reutiliza: lista(texto),
          nuevos: lista({ type: 'object', properties: { que: texto, por_que: texto }, required: ['que', 'por_que'] }),
        },
        required: ['tipo', 'explicacion', 'reutiliza', 'nuevos'],
      },
      pasos: lista({
        type: 'object',
        properties: { titulo: texto, descripcion: texto, archivos: lista(texto) },
        required: ['titulo', 'descripcion', 'archivos'],
      }, { minItems: 1, maxItems: 8 }),
      criterios: lista({
        type: 'object',
        properties: {
          descripcion: texto,
          tipo: { type: 'string', enum: ['automatica', 'manual'] },
          accion: { type: 'string', enum: ['existe', 'contiene', 'no_contiene', 'comando', 'casos', 'ninguna'] },
          archivo: texto,
          texto,
          comando: texto,
          esperado: texto,
          casos: { type: 'string', description: 'Solo con accion "casos": la lista de casos en JSON.' },
          como_verificar: texto,
        },
        required: ['descripcion', 'tipo', 'accion', 'como_verificar'],
      }, { minItems: 1 }),
      riesgos: lista(texto),
      // Rutas GET sin parámetros (/items, /documents/create) que el panel abre en el navegador para probar la rama.
      pantallas: lista(texto, { maxItems: 6 }),
      // Para qué le sirve el cambio al negocio y qué reglas del negocio no puede romper.
      negocio: {
        type: 'object',
        properties: {
          objetivo: texto,
          afecta: texto,
          reglas: lista(texto),
          recomendacion: texto,
        },
        required: ['objetivo', 'afecta', 'reglas', 'recomendacion'],
      },
    },
    required: ['resumen', 'titulo_commit', 'tipo_commit', 'enfoque', 'pasos', 'criterios', 'riesgos', 'negocio'],
  },
  implementar: {
    type: 'object',
    properties: { resumen: texto, archivos: lista(texto), notas: texto, eliminar: lista(texto) },
    required: ['resumen', 'archivos'],
  },
  corregir: {
    type: 'object',
    properties: {
      resumen: texto,
      corregidos: lista(texto),
      no_corregidos: lista({ type: 'object', properties: { problema: texto, motivo: texto }, required: ['problema', 'motivo'] }),
      eliminar: lista(texto),
    },
    required: ['resumen', 'corregidos', 'no_corregidos'],
  },
  revisar: {
    type: 'object',
    properties: {
      resumen: texto,
      problemas: lista({
        type: 'object',
        properties: {
          gravedad: { type: 'string', enum: ['alta', 'media', 'baja'] },
          archivo: texto, linea: { type: 'integer' }, descripcion: texto, sugerencia: texto,
          // Si confirma un hallazgo de la revisión independiente (/code-review): su número en esa lista.
          fuente: { type: 'string', enum: ['revisor', 'independiente'] },
          numero: { type: 'integer' },
        },
        required: ['gravedad', 'archivo', 'descripcion'],
      }),
      // Hallazgos de la revisión independiente que no son reales o no le tocan a esta rama, con el motivo.
      descartados: lista({ type: 'object', properties: { numero: { type: 'integer' }, motivo: texto }, required: ['numero', 'motivo'] }),
    },
    required: ['resumen', 'problemas'],
  },
  verificar: {
    type: 'object',
    properties: {
      resumen: texto,
      criterios: lista({ type: 'object', properties: { descripcion: texto, cumple: { type: 'boolean' }, evidencia: texto }, required: ['descripcion', 'cumple', 'evidencia'] }),
    },
    required: ['resumen', 'criterios'],
  },
  guia: { type: 'object', properties: { guia: texto }, required: ['guia'] },
  comentarios: {
    type: 'object',
    properties: {
      resumen: {
        type: 'string',
        description: 'Resumen del ajuste para el usuario, en lenguaje sencillo: 2 a 4 frases sobre qué va a ver distinto y por qué. Sin rutas de archivos, nombres de funciones ni términos técnicos.',
      },
      respuestas: lista({
        type: 'object',
        properties: {
          id: texto,
          accion: { type: 'string', enum: ['aplicado', 'no_aplicado', 'pregunta'] },
          respuesta: {
            type: 'string',
            description: 'Para el usuario, en lenguaje sencillo: qué hiciste con este pedido y por qué, en 1 a 3 frases (o la pregunta que necesitas que conteste). Si preguntó algo, respóndelo aquí. Sin rutas de archivos.',
          },
          cambios: lista(texto, { description: 'Detalle técnico para quien revise el código: un cambio por elemento, en una frase, con el archivo entre comillas invertidas.' }),
        },
        required: ['id', 'accion', 'respuesta'],
      }),
      eliminar: lista(texto),
    },
    required: ['resumen', 'respuestas'],
  },
  lecciones: {
    type: 'object',
    properties: {
      // reemplaza: id de una lección existente que esta mejora o refuerza (el error se repitió).
      lecciones: lista({ type: 'object', properties: { regla: texto, motivo: texto, tema: texto, reemplaza: texto }, required: ['regla', 'motivo', 'tema'] }, { maxItems: 3 }),
    },
    required: ['lecciones'],
  },
  conflictos: {
    type: 'object',
    properties: {
      resumen: texto,
      archivos: lista({
        type: 'object',
        properties: { ruta: texto, resuelto: { type: 'boolean' }, como: texto, borrar: { type: 'boolean' } },
        required: ['ruta', 'resuelto', 'como'],
      }),
      dudas: lista(texto),
    },
    required: ['resumen', 'archivos'],
  },
};

// Modo rápido: un solo agente investiga y planifica, y otro implementa el plan completo.
ESQUEMAS.analizar = {
  type: 'object',
  properties: { ...ESQUEMAS.investigar.properties, plan: ESQUEMAS.planificar },
  required: [...ESQUEMAS.investigar.required, 'plan'],
};
ESQUEMAS.implementarTodo = {
  type: 'object',
  properties: {
    resumen: texto,
    pasos: lista({ type: 'object', properties: { numero: { type: 'integer' }, hecho: { type: 'boolean' }, resumen: texto }, required: ['numero', 'hecho', 'resumen'] }),
    archivos: lista(texto),
    notas: texto,
    eliminar: lista(texto),
  },
  required: ['resumen', 'pasos', 'archivos'],
};

module.exports = { ESQUEMAS };
