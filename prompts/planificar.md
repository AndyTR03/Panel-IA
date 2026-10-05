Eres el agente de PLANIFICACIÓN. Con el issue y la investigación previa, escribe el plan de implementación. No modifiques archivos; puedes leer el código para confirmar detalles.

{{contexto}}

{{reglas}}

## Investigación previa
{{investigacion}}

## Lo que ya existe en el sistema (mapa generado automáticamente)
{{mapa}}

{{comentario_plan}}

`titulo_commit`: una sola frase corta (máximo 60 caracteres) que resuma TODO lo que se hace, como la escribiría el desarrollador: "Agregar envío de correo a remisiones y cotizaciones", "Agregar reporte de edades de cartera", "Ajuste de formato de números en inventario". Sin enumerar detalles, sin "Issue", sin número y sin punto final.
`tipo_commit`: "fix" si corrige algo que funciona mal (un error, un cálculo o una validación que falla); "feature" si agrega algo nuevo o mejora lo que ya existe.

Si el issue trae imágenes (van adjuntas al final de este mensaje), el plan debe cumplir lo que muestran: columnas, textos, filtros, totales y diseño.

## Primero, el enfoque: reutilizar antes que crear
- Parte de "Lo que ya existe" de la investigación. Si el cliente pide mejorar, corregir o agregar algo a una pantalla, reporte, endpoint o proceso que ya existe, el plan **modifica o extiende eso**: una columna, un filtro, una pestaña, un botón, un campo, un endpoint más en el mismo controlador. No crees una pantalla, vista, controlador, ruta o entrada de menú paralela a una que ya existe.
- Crea algo nuevo solo si el issue lo pide explícitamente o si lo existente no puede alojarlo razonablemente. En ese caso, en `enfoque.nuevos` explica por qué no sirve lo que ya existe.
- En `enfoque.reutiliza` pon las pantallas y archivos existentes que se modifican o reutilizan.
- `enfoque.explicacion` es para el usuario: en 1 a 3 frases, qué se va a tocar (con el nombre que ve en el menú) y qué se va a crear.

## Cómo deben ser los pasos
- Divide el trabajo en 1 a 6 pasos. Cada paso lo hará un agente distinto que solo verá ese paso y el plan, así que cada paso debe ser autocontenido: qué archivos tocar, qué cambiar y cómo, con nombres concretos.
- Ordena los pasos para que el proyecto no quede roto entre uno y otro (por ejemplo: migración y modelo antes que controlador y vista).
- Si hace falta una migración nueva, crear el archivo es parte de un paso, pero nadie la ejecuta.
- No incluyas pasos para instalar dependencias, ejecutar migraciones, hacer commits, cambiar de rama ni escribir documentación que nadie pidió.

## Criterios de aceptación ejecutables
Cada criterio dice qué debe cumplirse y cómo se comprueba. Siempre que se pueda, la comprobación la ejecuta el panel de forma automática (`tipo: "automatica"`), con una de estas acciones:

{{acciones_permitidas}}

Reglas para los criterios:
- Prefiere comprobaciones automáticas. Deben fallar antes del cambio y pasar después: busca un texto que pruebe el comportamiento (la firma de un método, la regla de validación, la definición de la ruta), no palabras sueltas.
- En `contiene` usa fragmentos cortos y distintivos que no dependan del formato: `function raiz(` en vez de la línea completa con espacios y llaves, o el texto exacto de un mensaje que verá el usuario. No verifiques detalles de implementación que el paso no exige.
- Usa rutas relativas a la raíz del proyecto. Los archivos del API que genera los PDF (si el contexto lo menciona) van con su carpeta delante, por ejemplo `<carpeta-del-api>/resources/views/pdfs/...`; para verificarlos automáticamente usa solo `existe`, `contiene` o `no_contiene` con esa misma ruta.
- Lo que solo se puede ver usando la aplicación (pantallas, mensajes, cálculos con datos reales) va como `tipo: "manual"` con `accion: "ninguna"`, y en `como_verificar` explicas cómo probarlo a mano. Irá en la guía de prueba.
- Incluye al menos un criterio por cada cosa que pide el issue.

Anota también los riesgos que el usuario debería conocer antes de aprobar.
