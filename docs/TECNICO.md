# Detalle técnico

Para quien administra el panel o programa. Para usarlo no hace falta leer esto: basta con el
[README](../README.md) y el [manual](MANUAL.md).

## Cómo trabaja

Eliges un proyecto, marcas los issues de GitLab o GitHub (o escribes una petición propia, con capturas si quieres) y la
IA hace todo sola: analiza (viendo también las capturas del issue), implementa, compila el front, revisa y
verifica. Al final te avisa con una **rama local `ia/...`**, que pruebas en tu sitio de siempre
(`http://proyecto.test`). Si algo está mal se lo dices y lo corrige en la misma rama. Cuando está bien,
**Fusionar** la deja en tu rama como un solo commit con tu formato, lista para `git push`. No se envía nada a
GitLab ni a GitHub: el panel solo lee los issues.

## Tus datos se quedan en tu equipo

El repositorio no trae configuración, solo ejemplos comentados (`.env.example` y
`config/proyectos.example.json`): el panel crea estos archivos al guardar y ninguno se sube (`.gitignore`).

| Archivo | Qué guarda |
|---|---|
| `.env` | tus tokens de GitLab o GitHub y la configuración general (pantalla Configuración) |
| `config/proyectos.json` | los ajustes de cada proyecto (pestaña Opciones) |
| `datos/` | tareas, capturas, lecciones y guías de diseño |

- Los tokens nunca vuelven completos a la página: la pantalla Configuración solo muestra sus últimos
  4 caracteres.
- El panel solo escucha en tu equipo (`127.0.0.1` y `::1`): nadie más en tu red puede usarlo.
- Los agentes son Claude Code u OpenCode: el código que leen se envía al modelo que elijas (con Ollama, no sale
  de tu equipo).
- Si haces un fork y lo publicas, ejecuta antes `npm run revisar` (o
  `node herramientas/revisar-publicacion.js tu-empresa tu-nombre`). Lista lo que se subiría y avisa si
  encuentra tokens, claves, archivos personales o las palabras que le pases.

## Qué hace con cada issue

| Etapa | Qué pasa |
|---|---|
| Investigar y planificar | Un solo agente lee el issue, sus comentarios y **sus imágenes** (el panel descarga las capturas del issue), ubica lo que ya existe (si es un error, busca primero la **causa raíz** con evidencia: dónde nace, con números y el commit que lo introdujo), piensa el cambio como negocio (qué gana, a quién afecta, qué reglas no puede romper) y arma el plan con **criterios de aceptación ejecutables** y la explicación breve del commit. Si el issue es demasiado ambiguo, se detiene y te lo dice. |
| Aprobación | Solo si activas "Aprobar cada plan": el panel espera a que apruebes el plan. Por defecto no espera. |
| Crear rama | Crea `ia/<número>-<título>` desde la rama base que elegiste. |
| Implementar | Un agente implementa todo el plan de corrido (como tú en VS Code) y, antes de entregar, revisa su propio cambio con una lista de lo que suelen encontrar el revisor y tú. |
| Probar | `php -l` en los PHP cambiados, validación de JSON, plantillas Blade compiladas, PHPStan en las líneas cambiadas, compilación del front y, si lo configuraste, las pruebas del proyecto y la **prueba en el navegador** (abre las pantallas que tocó la rama con un usuario de prueba). Si algo falla, un agente lo corrige. Nada de esto usa tokens. |
| Revisar | Dos revisiones **sin corregir nada**. Mientras se prueba la rama, la **revisión independiente** (`/code-review` de Claude Code, la misma que usas en el chat) mira solo el código, sin el issue ni el plan, como un revisor externo al estilo de CodeRabbit. Después, el revisor del panel revisa con todo el contexto (capturas, reglas del negocio, lecciones), confirma o descarta cada hallazgo de la independiente y suma los suyos. Otro agente corrige lo confirmado. Si el plan toca dinero, impuestos o stock, hay una segunda revisión después de la corrección. |
| QA de criterios | El panel **ejecuta** las verificaciones automáticas. Los criterios manuales van a la guía de prueba. |
| Lecciones | Si hubo errores (revisión, pruebas, criterios mal planteados o ajustes que pediste), un agente los convierte en reglas que los agentes usan desde la próxima tarea. |
| Finalizar | Deja un solo commit con tu formato, vuelve el proyecto a tu rama y te avisa en Windows con la rama lista para probar. |
| Ajuste | Cuando pruebas la rama y le dices qué está mal, un agente lo corrige en la misma rama, responde cada pedido y se repiten las verificaciones. |

Mientras una tarea trabaja, la IA usa **la carpeta real del proyecto**: no edites ese proyecto hasta que
termine (el panel te lo avisa). Sin copia aparte corre una tarea a la vez por proyecto; las demás esperan en
cola. Para empezar a implementar, el proyecto no debe tener cambios sin commitear.

Si quieres seguir trabajando en tu carpeta, marca **Trabajar en una copia aparte** en Opciones: la IA trabaja en
un *git worktree* (`datos/copias/<proyecto>`), que comparte las ramas con tu carpeta, y "Probar en local" sigue
abriendo la rama `ia/...` en `http://proyecto.test`.

**Varias tareas a la vez** (Opciones → *Tareas a la vez en este proyecto*, 1 a 4; guarda `paralelo` en
`config/proyectos.json` y activa `copia`): cada tarea toma una copia libre (`datos/copias/<proyecto>`,
`<proyecto>~2`…), de preferencia la que ya usó (ahí está su conversación con la IA). Cada copia tiene su propio
`node_modules` (`npm ci` la primera vez). Comparten la empresa de prueba (`panelqa_*`), que se prepara con candado.
El límite global es `MAX_TAREAS_PARALELO` (Configuración → *Tareas a la vez*); al subir un proyecto por encima
del total, el total sube solo. Fusionar y deshacer funcionan igual que con una copia (solo apartan tu carpeta);
"Poner al día" necesita una copia libre; limpiar ramas fusionadas espera a que terminen todas.

## Probar, preguntar, pedir ajustes y fusionar

En la pestaña **Tareas**, en la tarjeta de cada issue:

1. **Probar en local:** la carpeta del proyecto cambia a esa rama y la ves en `http://proyecto.test`. Si hay
   algo que hacer antes (migraciones, dependencias), aparece en grande.
2. **Preguntar:** en "Conversación sobre esta rama" (detalle de la tarea) le preguntas lo que quieras, como en
   Claude Code: cómo funciona, qué pasa si…, dónde quedó algo. La IA lee el código de la rama y responde
   **sin cambiar nada**, y recuerda lo que ya le preguntaste.
3. **Pedir ajuste:** escribe qué está mal o qué falta, como se lo dirías a un compañero. Puedes **pegar
   capturas con Ctrl+V**, arrastrarlas o adjuntarlas. La IA lo corrige en la misma rama y te avisa. Sin límite
   de ajustes.
4. **Fusionar:** la rama queda en tu rama base como **un solo commit** con tu formato. Si tu rama avanzó
   mientras la IA trabajaba, la pone al día primero (lo compilado se regenera solo). Si tu rama cambió las mismas
   líneas, **un agente une los dos cambios** (conserva lo nuevo de tu rama y pone encima lo de la IA) y el panel
   comprueba que no queden marcas de conflicto ni errores de sintaxis; si no puede unirlos con seguridad, no toca
   nada y te dice en qué archivos. Lo que unió la IA queda en el detalle de la tarea para que lo pruebes antes de
   subir. El comando `git push` queda copiado.
5. **Deshacer fusión:** mientras no la hayas subido, devuelve tu rama a como estaba.

Al fusionar, la rama `ia/` se borra (su contenido ya está en tu rama; "Deshacer fusión" la vuelve a crear) y la tarea
pasa a **Terminadas**, al final de la lista. Con **Marcar como terminada** haces lo mismo con una tarea que no
fusionaste desde el panel; su rama se borra solo si ya está entera en tu rama base. En **Ramas IA**, **Borrarlas**
quita de una vez las ramas `ia/` viejas que ya están en tu rama base.

Si después creas otra tarea del mismo issue (más ajustes o algo nuevo), la IA recibe lo que hizo la tarea anterior
(commit, archivos, ajustes) y parte de ahí.

## Configuración

- **Configuración** (barra superior): muestra qué falta (Claude Code, Git, Laragon, PHP, conexión con GitLab o
  GitHub) con su enlace de descarga, los botones para crear el token en GitLab o GitHub, cómo trabaja la IA (aprobar el plan,
  modelo, formato de los commits con vista previa) y una sección Avanzado. Se guarda en `.env`.
- **Opciones** (pestaña de cada proyecto): versión de PHP, Node para compilar, comando para compilar el front,
  comando de pruebas, repos que puede editar (por ejemplo la documentación), repos que solo puede leer, API que
  genera los PDF e instrucciones para los agentes, con
  sugerencias sacadas del propio proyecto. Se guarda en `config/proyectos.json`.
- **Issues en otro repo:** si los issues de un proyecto se crean en otro repositorio (del mismo GitLab o de
  GitHub), pon su ruta en `config/proyectos.json`: `"issues": "grupo/subgrupo/repo"` (en GitHub, `"dueño/repo"`).
  El panel los lee de ahí y el commit lleva la referencia completa (`Issue | grupo/subgrupo/repo#30 | ...`) para
  que GitLab o GitHub lo enlacen.
- **Commits sin hooks de git:** si un proyecto tiene un hook (por ejemplo commitlint) que rechaza tu formato de
  commits, pon `"sinHooks": true` en su entrada de `config/proyectos.json`: los commits del panel en ese proyecto
  (y en su copia aparte) usan `--no-verify`.
- **Motor de los agentes:** Claude Code (por defecto) u OpenCode, para usar otro modelo, también uno local de
  Ollama. Se elige para todo el panel (`MOTOR`, `OPENCODE_MODELO`) o por proyecto en sus Opciones; el panel no crea
  ni entrena modelos, solo elige qué programa ejecuta a los agentes. Detalle en el
  [manual](MANUAL.md#motor-de-los-agentes-claude-code-u-opencode).
- **Opciones avanzadas** (velocidad, modelo y esfuerzo por agente, rondas de revisión): se ponen a mano en
  `.env`; la lista está en el [manual](MANUAL.md#opciones-avanzadas). Sin ellas, todo usa valores por
  defecto pensados para ir rápido.

### Formato de los commits

Por defecto `Issue | #123 | explicación breve` para un issue y `Feature | explicación` o `Fix | explicación`
para una petición propia. Se cambia en Configuración (o en `.env`) con `{numero}`, `{tipo}` y `{texto}`:

```
FORMATO_COMMIT_ISSUE=Issue | #{numero} | {texto}
FORMATO_COMMIT_PETICION={tipo} | {texto}
```

### Compilar el front

Si el proyecto versiona lo compilado (`public/js/app.js`…), pon el comando en **Opciones** (por ejemplo
`npm run prod`). Cuando la IA toca archivos Vue, JS o estilos, el panel compila con el Node que tiene activo
Laragon (o el que elijas) y lo incluye en el commit. Si la compilación falla, el error va al agente de
corrección.

### API que genera los PDF

Si tu sistema manda documentos a otro proyecto (un API) que arma los PDF, indícalo en **Opciones**: "API que
genera los PDF" y, si la tienes, "Copia local de ese API" (la que usa tu proyecto en local). Si un issue toca
un PDF o una plantilla, la IA cambia el API y aplica lo mismo en la copia local.

El API y los demás **repos que puede editar** (la documentación, el código de un módulo) se trabajan igual que el
proyecto: en una copia aparte (`datos/copias-otros/<repo>`) y en una rama `ia/` con el mismo nombre que la de la
tarea, así que lo que tengas sin commitear en ellos no se toca. El panel hace los commits con el formato de petición
propia (`Feature | ...`), **sin el número del issue** (el issue es del proyecto). **Probar en local** abre esa rama en
la carpeta de cada repo, **Fusionar** la lleva a su rama como un solo commit (el `git push` de cada repo queda copiado)
y **Deshacer fusión** la devuelve. Solo los edita si el plan lo necesita; **Quitar estos cambios** borra su rama.

## Filtrar issues

En la pestaña **Issues**, igual con GitLab o GitHub: etiqueta, ocultar etiquetas (por ejemplo "Test"), orden, autor,
asignados a ti y ocultar los que ya tienen tarea. Al hacer clic en la etiqueta o en el autor de un issue se
filtra por ellos. Los filtros se recuerdan por proyecto.

Al marcar un issue aparece "Info adicional para la IA": dónde está, cómo reproducirlo, qué espera el
cliente, con capturas. La reciben todos los agentes y manda sobre el texto del issue.

## Que entienda lo que ya existe

- **Mapa del sistema:** antes de investigar, el panel arma un índice de las pantallas del menú → ruta →
  controlador (Laravel: menú Blade y rutas; Odoo: `menuitem`), sin gastar tokens.
- **Enfoque del plan:** por defecto modifica o extiende lo existente; si crea una pantalla nueva debe
  justificarlo, y el revisor reporta como grave lo que duplique algo que ya existe.
- **Manual del sistema:** si en Opciones agregaste el repo de documentación del proyecto (por ejemplo
  `docu-mi-sistema`, con una carpeta por módulo), el panel arma solo un índice por módulo. El agente que analiza lo
  recibe, lee las páginas del módulo que toca el issue y esas páginas pasan a todos los agentes de la tarea: así
  entienden cómo funciona para el usuario y qué reglas no romper. El plan dice además qué gana el negocio y qué
  reglas respeta, y el revisor las controla. Si actualizas el manual, la próxima tarea ya lo usa. Para usar otra
  carpeta, pon `"documentacion": "repo/carpeta"` en `config/proyectos.json`.
- **Memoria de Claude Code:** lo que le enseñaste a Claude Code en el chat de ese proyecto (su memoria en
  `~/.claude/projects/<proyecto>/memory`) también lo usan los agentes, aunque trabajen en la copia. El análisis lee
  el índice, elige las notas que aplican al issue y esas notas pasan a todos los agentes de la tarea. Si una nota
  choca con cómo trabaja el panel (commits, ramas, migraciones), manda el panel.
- **Guía de diseño:** en la pestaña Conocimiento, un agente diseñador estudia tus pantallas y escribe una guía que
  siguen todos los agentes y el revisor.
- **Aprende de cada tarea:** después de cada tarea y de cada ajuste que pidas, un agente convierte lo que salió
  mal en reglas cortas (lecciones) que todos los agentes usan desde la próxima tarea. Si el mismo error vuelve a
  pasar, la lección se refuerza en vez de duplicarse. Las revisas en Conocimiento ("Aprendida sola"); con
  `LECCIONES_AUTO=no` esperan a que las aceptes.

## Velocidad y consumo

- Un solo agente analiza y otro implementa continuando esa misma conversación (no vuelve a leer el código), salvo
  que ya pase de `MAX_CONTEXTO_CONTINUAR` tokens: cada turno relee todo el contexto, así que una conversación larga
  cuesta más a cada paso. Entonces empieza una nueva con el plan y lo que encontró el análisis. Igual en los ajustes.
- Esfuerzo: `xhigh` para analizar (de ahí sale el plan), `high` para implementar, revisar, corregir y ajustar, medio
  para responder preguntas, y bajo para los de apoyo (lecciones, guía). En
  tareas chicas, implementar y ajustar van en medio (`ESFUERZO_SEGUN_TAMANO`).
- Las lecciones tienen tema: todas las tareas reciben las generales y, de las demás, solo las de los temas que eligió
  el análisis.
- Una pasada de revisión; el front se compila mientras se revisa (con prueba en el navegador se compila antes,
  porque las pantallas usan lo compilado).
- La revisión independiente (`REVISION_INDEPENDIENTE`, por defecto `xhigh`) corre una vez por tarea, a la vez que
  las pruebas, así que casi no alarga la tarea. En una rama de unas 650 líneas tardó 8 min y unos 3 USD de uso, y
  encontró errores de negocio que la revisión del panel había dejado pasar. Con `high` es más rápida y encuentra
  menos; con `no` se apaga. Solo funciona con Claude Code (con OpenCode se omite).
- Blade, PHPStan y la prueba en el navegador no usan tokens: tardan unos 10 s y 15 a 40 s por ronda. Solo cuesta
  tokens lo que encuentran (una corrección más) y las capturas que ve el revisor cuando la rama cambia pantallas
  (hasta 6, unos 7 000 tokens).
- Después de un ajuste no hay revisión con IA (el revisor eres tú); solo sintaxis, compilación y pruebas.
- El detalle de cada tarea muestra **tiempo, costo y tokens por agente**.
- Los agentes no cargan tu configuración personal de Claude Code (plugins, hooks, estilos de salida).

## Cortes, límite de uso, "Continuar" y "Repetir"

- **Cortes de conexión:** el agente se reintenta solo conservando lo que ya editó; si la conexión sigue caída,
  la tarea queda en pausa y vuelve a intentar cada 10 minutos.
- **Límite de uso de Claude:** la tarea queda en pausa, el proyecto vuelve a tu rama y continúa sola desde
  donde quedó cuando se reinicia el límite.
- **Repetir** empieza de cero con una tarea nueva que reemplaza a la anterior (se borran la tarea vieja y su rama).
- **Pausar** detiene una tarea que trabaja o espera en cola: guarda lo hecho en su rama y deja el proyecto en
  tu rama. Si la pausas en la cola (antes de que empiece), las demás siguen sin esperarla. Si la pausas mientras
  trabaja, con copia aparte arranca la siguiente de la cola; sin copia no arranca otra en ese proyecto hasta que
  la continúes (sirve para probar otra rama un rato).
- **Primero** pasa una tarea en cola al frente: arranca antes que las demás en espera.
- **Continuar** sigue desde donde quedó sin repetir lo hecho, en la misma conversación. **Repetir** empieza de cero.

## Consultar la base de datos (solo lectura)

Para revisar datos reales (por ejemplo, el registro que creaste al probar), los agentes tienen
`herramientas/agentes/consultar-bd.js`, que usa los datos de conexión del **`.env` de cada proyecto** y no puede
modificar nada: solo acepta `SELECT`, `SHOW`, `DESCRIBE` y `EXPLAIN`, abre la sesión de MySQL en modo solo
lectura y devuelve como máximo 200 filas. Solo MySQL. Se apaga en Configuración.

## Prueba en el navegador

Con un usuario de prueba en el proyecto (`"qa": { "host", "usuario", "clave" }` en `config/proyectos.json`), el
panel sirve la carpeta de la tarea con `php -S`, entra con Edge o Chrome sin ventana (`playwright-core`) y abre
las pantallas que tocó la rama. Junta lo que verías al probar: errores 500 con su archivo y línea, errores de
JavaScript y de Vue, respuestas que fallan y líneas nuevas del log de Laravel, y toma capturas de escritorio y
celular. Después del login bloquea todo lo que no sea GET: no guarda datos. Lo que ya fallaba en la rama base no
se le carga a la tarea. Se apaga con `NAVEGADOR=no`.

Los agentes que implementan, ajustan y corrigen usan además `herramientas/agentes/navegar.js` para **usar la aplicación
como una persona** antes de entregar: abren la pantalla, hacen clic, llenan formularios, leen totales y miran las
capturas. Si cambiaron el front, la herramienta lo compila primero.

Con una **empresa de prueba con guardado** (`"qa": { ..., "guardado": { ... } }`, ver
`config/proyectos.example.json`) pueden guardar de verdad un documento completo y revisar registros, totales y
asientos, sin tocar nada real:

```
navegador ─► app de la tarea (php -S) ─► bases panelqa_* (usuario MySQL que solo ve panelqa_*)
                     │
                     └─► API de prueba (php -S, storage copiado) ─► DIAN simulada del panel ─► "aceptado"
                                                                     (nada sale del equipo)
correo → log · SMTP de las copias borrado · HTTP externo → proxy inexistente
```

Las copias se rehacen una vez al día; antes de abrir, una sonda confirma que la aplicación y el API de verdad
usan las copias. Cada envío a la DIAN simulada queda en `datos/sandbox/dian-simulada.log`.

PHPStan está en `herramientas/php/phpstan` (no se instala nada en tus proyectos). En un equipo nuevo, ejecuta una
vez `composer install` en esa carpeta; sin él, el panel simplemente no lo usa (`npm run doctor` avisa si falta).

## Probar cálculos con números

`herramientas/agentes/probar-vue.js` carga el `<script>` de un componente Vue (con sus helpers `.js`), ejecuta sus
métodos con datos de prueba y compara los resultados con los esperados, sin compilar ni abrir el navegador.
El plan puede traer criterios con `accion: "casos"` (el panel los ejecuta en el QA) y los agentes la usan para
probar sus cálculos antes de entregar. El código corre en un contexto aislado, sin acceso a archivos ni a la red.
Para usarla a mano, en la carpeta del proyecto:

```
node C:\laragon\www\panel-ia\herramientasgentes\probar-vue.js resources/js/views/.../archivo.vue casos.json
node C:\laragon\www\panel-ia\herramientasgentes\probar-vue.js --ayuda
```

## Qué puede y qué no puede hacer la IA

- Edita archivos **solo dentro de la carpeta del proyecto** (y de los otros repos que le permitiste editar, como
  la documentación o el API de los PDF, solo cuando el plan o el ajuste lo necesita y sin commits). En la terminal tiene comandos de solo lectura, git de lectura, `php -l` y el comando de
  pruebas que configures.
- No puede hacer commits (los hace el panel), cambiar de rama, hacer push, instalar dependencias, ejecutar
  migraciones, escribir en la base de datos ni borrar archivos (el panel solo borra los que ella agregó). Lo único
  que guarda es lo que hace con la herramienta del navegador en la empresa de prueba (copias `panelqa_*`).
- `PERMITIR_CODIGO=si` le deja ejecutar fragmentos (`php -r`, `node -e`). Viene apagado porque el texto de un
  issue podría inducirla a ejecutar algo en tu equipo.
- Estas reglas son un **freno, no un aislamiento**: la IA igual corre código del proyecto cuando compila, cuando
  pasa las pruebas que configuraste y cuando abre las pantallas en el navegador. Usa el panel con issues de tu
  equipo, no con textos de desconocidos.

El costo que muestra el panel es una estimación en dólares equivalente a la API; con una suscripción de Claude
se descuenta de los límites de tu plan.

## Issues de otros sitios

Los issues pasan por `lib/issues/index.js`: el resto del panel no sabe si vienen de GitLab o de GitHub. El
proveedor sale del remoto del proyecto (`lib/proyectos.js` → `analizarRemoto`). Para sumar otro (Gitea,
Bitbucket, Azure DevOps…):

1. Un archivo en `lib/issues/` que exporte lo mismo que `gitlab.js` y `github.js`: `NOMBRE`, `tieneToken`,
   `listarIssues`, `listarEtiquetas`, `listarMiembros`, `obtenerIssue`, `imagenesDelIssue` y `probarToken`.
2. Agregarlo a `PROVEEDORES` en `lib/issues/index.js` y reconocer su remoto en `analizarRemoto`.
3. Su token en `.env` (`lib/config.js` y `CLAVES` en `lib/ajustes.js`) y su nombre en `FUENTES` de `web/app.js`.
4. Pruebas con respuestas simuladas, como `test/issues.test.js`.

Lo mismo con los motores de IA: `lib/motor.js` elige entre `lib/claude.js` y `lib/opencode.js`, y OpenCode ya
habla con muchos proveedores (Ollama local, OpenRouter, OpenAI, Gemini…).

## Limitaciones

- Solo Windows con Laragon.
- Los issues se leen de GitLab (gitlab.com o uno propio) y de GitHub (github.com; GitHub Enterprise todavía no).
  Con otros (Bitbucket, Gitea…), usa "Petición propia" o agrega su proveedor (ver "Issues de otros sitios").
- Sin copia aparte, una tarea a la vez por proyecto (usa tu carpeta). Con copia, hasta 4 (una copia cada una).

## Archivos

```
iniciar.bat              arranca el panel (busca Node 18 o superior e instala lo que falta)
servidor.js              servidor web y API local (solo este equipo)
package.json             dependencias y comandos: npm start, npm test, npm run doctor, npm run revisar

lib/                     el panel
  pipeline.js            cola de tareas y acciones de la página (encolar, pausar, aprobar, ajustes, archivar…)
  orquestador/           las etapas de cada tarea; cada archivo usa solo los de arriba de esta lista
    errores.js           errores que terminan una tarea de distinta forma (falla, cancelada, pausada)
    formato-commit.js    asunto y mensajes de los commits (FORMATO_COMMIT_*)
    esquemas.js          forma JSON de la respuesta de cada agente
    markdown.js          planes, criterios e investigaciones en Markdown
    puestos.js           dónde trabaja cada tarea (tu carpeta o sus copias) y el único estado: `activos`
    comun.js             fechas, avisos en la tarea, etapas y comandos que se cortan al cancelar
    contexto.js          el contexto de la tarea: carpeta, PHP, Node, usuario de prueba
    prompts.js           el texto que recibe cada agente (a partir de prompts/*.md)
    copias.js            crear las copias de trabajo y sus node_modules
    agente.js            ejecutar un agente: esfuerzo, sesión que continúa y reintentos
    verificaciones.js    compilar el front, sintaxis, PHPStan, pruebas y prueba en el navegador
    ramas.js             entrar y salir de la rama de la tarea, commits del panel
    fase-analisis.js     investigar, planificar y fijar criterios
    calidad.js           ciclo de calidad: verificaciones, navegador, criterios, revisión y correcciones
    revision-independiente.js  /code-review de Claude Code sobre el diff, sin el issue ni el plan
    cierre.js            entrega, lecciones, commits unificados y la carpeta de vuelta
    fase-implementacion.js  implementar el plan
    fase-comentarios.js  aplicar los ajustes pedidos sobre una tarea entregada
    guia-diseno.js       guía de diseño del proyecto
    fusion.js            poner al día, fusionar, deshacer y resolver conflictos
  claude.js              ejecuta los agentes con `claude -p` (y sus permisos)
  opencode.js            ejecuta los agentes con OpenCode (Ollama u otro proveedor)
  motor.js               elige Claude Code u OpenCode por proyecto
  config.js              lee y guarda .env y config/proyectos.json
  ajustes.js             pantalla Configuración y pestaña Opciones de cada proyecto
  env.js                 lector de archivos .env (lo comparten el panel y las herramientas)
  laragon.js             versiones activas de Laragon (PHP, Node, MySQL)
  herramientas.js        rutas de herramientas/ y comandos que pueden usar los agentes
  front.js               qué es fuente y qué es compilado del front; errores de webpack y Vite
  tareas.js              guarda cada tarea y su bitácora en datos/tareas/
  adjuntos.js            imágenes de cada tarea (del issue y de tus ajustes)
  lecciones.js           reglas aprendidas de los errores, por proyecto
  memoria.js             memoria de Claude Code del proyecto (lo que le enseñaste en el chat)
  mapa.js                índice de lo que ya existe en el proyecto (menú → ruta → controlador)
  documentacion.js       manual del sistema (repos docu-*) para los agentes
  diseno.js              guía de diseño de cada proyecto
  modulos.js             módulos Laravel del proyecto (los del repo y los que se instalan aparte)
  repos-extra.js         cambios en el API que genera los PDF y en otros repos editables
  sandbox.js             empresa de prueba con guardado (copias panelqa_*, storage del API, comprobaciones)
  dian-simulada.js       DIAN simulada: recibe los envíos del API de prueba y los da por aceptados
  criterios.js           verificaciones automáticas de los criterios de aceptación
  estatico.js            plantillas Blade y PHPStan en lo que cambió la rama
  pantallas.js           elige qué pantallas abrir según los archivos cambiados
  navegador.js           prueba en el navegador (Edge o Chrome sin ventana) y servidor PHP de prueba
  git.js                 ramas, commits y copias de trabajo (git worktree)
  issues/                issues de cualquier proveedor detrás de una sola interfaz (index.js)
    gitlab.js            GitLab: API v4 con token read_api
    github.js            GitHub: API REST con token fine-grained o la sesión de GitHub CLI
  proyectos.js           descubre los proyectos de Laragon y prepara los que no tienen git
  php.js                 elige la versión de PHP y de Node de cada proyecto
  avisos.js              avisos de Windows
  util.js                procesos, JSON y utilidades comunes

herramientas/
  agentes/               comandos que ejecuta la IA (los únicos fuera del proyecto que puede usar)
    navegar.js           usar la aplicación en un navegador, con o sin guardado en la empresa de prueba
    consultar-bd.js      consulta de solo lectura a MySQL
    probar-vue.js        probar con números los cálculos de un componente Vue
  php/                   ayudantes PHP que corre el panel
    servidor-laravel.php, config-laravel.php, rutas-laravel.php, compilar-blade.php
    phpstan/             PHPStan del panel (composer install una vez; vendor/ no se sube)
  doctor.js              revisa el equipo (npm run doctor)
  revisar-publicacion.js revisa que no se suban claves ni datos personales (npm run revisar)

prompts/                 instrucciones de cada agente (se pueden editar; los que empiezan con _ son partes comunes)
web/                     la página: index.html, app.js, markdown.js (texto seguro), estilos.css
test/                    pruebas automáticas (npm test; sin dependencias, con node:test)
config/                  proyectos.example.json (ejemplo); proyectos.json es tuyo y no se sube
docs/                    INSTALACION.md, MANUAL.md, TECNICO.md (este), PUBLICAR.md
datos/                   tu trabajo: tareas, copias de trabajo, lecciones, empresa de prueba (no se sube)
```

`lib/pipeline.js` es la puerta de entrada: `servidor.js` solo usa lo que exporta. Los módulos de `lib/orquestador/`
no lo requieren (así no hay require circular); lo único que `fusion.js` necesita de la cola (`programar` y
`pedirAjuste`) se lo pasa `pipeline.js` al cargarse con `conectar()`.

## Glosario (nombres en el código)

| En la página | En el código | Por qué |
|---|---|---|
| Pedir ajuste / Ajuste | `comentarios`, fase `comentarios`, `prompts/comentarios.md` | Viene de los comentarios de un Merge Request. Está en las tareas guardadas y en claves del `.env` (`CLAUDE_MODELO_COMENTARIOS`…), por eso no se renombra. |
| Opciones (pestaña del proyecto) | `ajustes` (`lib/ajustes.js`, `#proyecto/ajustes`) | Nombre interno de la configuración por proyecto. |
| Copia de trabajo | `copia`, `dirCopia`, "puesto" | Cada tarea en paralelo usa un puesto: `datos/copias/<proyecto>`, `<proyecto>~2`… |
| API de los PDF | `cfg.api` | El proyecto que arma los PDF y envía a la DIAN. |
| Otros repos (API, documentación…) | `t.api`, `reposExtra`, `quitarCambiosApi` | Cambios de la tarea fuera del proyecto. Las funciones nuevas usan "otros" (`asuntoOtros`). |
| Empresa de prueba | `sandbox`, `panelqa_*`, `datos/sandbox` | Copias de las bases donde la IA puede guardar sin tocar las reales. |

## Pruebas

`npm test` corre las pruebas de `test/` (también en GitHub Actions): el Markdown de la página contra textos
maliciosos, la consulta de solo lectura a MySQL, el servidor (solo este equipo, cabecera propia, direcciones mal
escritas), el reparto de copias entre tareas en paralelo y los módulos comunes. No necesitan Laragon ni MySQL.
