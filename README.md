# Panel IA

Panel local para que agentes de [Claude Code](https://code.claude.com/docs/en/overview) resuelvan los
issues de tus proyectos de **Laragon** (Windows).

Eliges un proyecto, marcas los issues de GitLab (o escribes una petición propia, con capturas si quieres) y
la IA hace todo sola: analiza (viendo también las capturas del issue), implementa, compila el front, revisa
y verifica. Al final te avisa con una **rama local `ia/...`**, que pruebas en tu sitio de siempre
(`http://proyecto.test`). Si algo está mal se lo dices, con capturas si quieres, y lo corrige en la misma
rama. Cuando está bien, **Fusionar** la deja en tu rama como un solo commit con tu formato, lista para
`git push`.

**No se envía nada a GitLab**: el panel solo lee los issues. Las ramas, los commits y el push son tuyos.

> **Paso a paso de instalación y uso con Laragon y VS Code:** [docs/MANUAL.md](docs/MANUAL.md)

## Qué necesitas

- Windows 10 u 11 con [Laragon](https://laragon.org) y tus proyectos (con git) en su carpeta `www`.
- [Git for Windows](https://git-scm.com).
- Node.js 18 o superior: el del sistema o uno agregado a Laragon. `iniciar.bat` lo busca solo.
- [Claude Code](https://code.claude.com/docs/en/setup) instalado y con sesión iniciada (plan Pro, Max,
  Team o Enterprise de Claude, o una cuenta de Claude Console).
- Opcional: un token de GitLab con permiso `read_api` para ver los issues. Sin token puedes crear peticiones
  propias.

## Inicio rápido

1. Descarga o clona este repositorio dentro de la carpeta `www` de Laragon (por ejemplo
   `C:\laragon\www\panel-ia`).
2. Doble clic en `iniciar.bat`. Se abre <http://localhost:4100> y, la primera vez, la pantalla
   **Configuración**.
3. En Configuración revisa que todo esté en verde, pulsa **Crear token en …** (abre tu GitLab con el permiso
   `read_api` ya marcado), pega el token y pulsa **Guardar**. No hay nada más que preparar: el panel trabaja
   con tus proyectos de Laragon tal como están.
4. Elige un proyecto. Su pestaña **Ajustes** te sugiere, según el proyecto, si hay que compilar el front, con
   qué Node y con qué PHP; pulsa **Usar** en lo que quieras y guarda.
5. En **Issues**, marca los issues que quieres resolver y pulsa **Ejecutar con IA**.

## Tus datos se quedan en tu equipo

El repositorio no trae configuración: el panel crea estos archivos al guardar y ninguno se sube
(`.gitignore`).

| Archivo | Qué guarda |
|---|---|
| `.env` | tu token de GitLab y la configuración general (pantalla Configuración) |
| `config/proyectos.json` | los ajustes de cada proyecto (pestaña Ajustes) |
| `datos/` | tareas, capturas, lecciones y guías de diseño |

- El token de GitLab nunca vuelve completo a la página: la pantalla Configuración solo muestra sus últimos
  4 caracteres.
- El panel solo escucha en tu equipo (`127.0.0.1` y `::1`): nadie más en tu red puede usarlo.
- Los agentes son Claude Code: el código que leen se envía a Claude como en cualquier sesión de Claude Code.
- Si haces un fork y lo publicas, ejecuta antes `npm run revisar` (o
  `node herramientas/revisar-publicacion.js tu-empresa tu-nombre`). Lista lo que se subiría y avisa si
  encuentra tokens, claves, archivos personales o las palabras que le pases.

## Qué hace con cada issue

| Etapa | Qué pasa |
|---|---|
| Investigar y planificar | Un solo agente lee el issue, sus comentarios y **sus imágenes** (el panel descarga las capturas del issue), ubica lo que ya existe y arma el plan con **criterios de aceptación ejecutables** y la explicación breve del commit. Si el issue es demasiado ambiguo, se detiene y te lo dice. |
| Aprobación | Solo si activas "Aprobar cada plan": el panel espera a que apruebes el plan. Por defecto no espera. |
| Crear rama | Crea `ia/<número>-<título>` desde la rama base que elegiste. |
| Implementar | Un agente implementa todo el plan de corrido (como tú en VS Code). |
| Probar | `php -l` en los PHP cambiados, validación de JSON, compilación del front y, si lo configuraste, las pruebas del proyecto. Si algo falla, un agente lo corrige. |
| Revisar | Un agente revisa el código **sin corregirlo** (compara también con las capturas); otro corrige lo que encontró. |
| QA de criterios | El panel **ejecuta** las verificaciones automáticas. Los criterios manuales van a la guía de prueba. |
| Finalizar | Deja un solo commit con tu formato, vuelve el proyecto a tu rama y te avisa en Windows con la rama lista para probar. |
| Ajuste | Cuando pruebas la rama y le dices qué está mal, un agente lo corrige en la misma rama, responde cada pedido y se repiten las verificaciones. |

Mientras una tarea trabaja, la IA usa **la carpeta real del proyecto**: no edites ese proyecto hasta que
termine (el panel te lo avisa). Solo corre una tarea a la vez por proyecto; las demás esperan en cola. Para
empezar a implementar, el proyecto no debe tener cambios sin commitear.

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
   mientras la IA trabajaba, la pone al día primero (lo compilado se regenera solo); si hay un choque real, no
   toca nada y te dice en qué archivos. El comando `git push` queda copiado.
5. **Deshacer fusión:** mientras no la hayas subido, devuelve tu rama a como estaba.

## Configuración

- **Configuración** (barra superior): muestra qué falta (Claude Code, Git, Laragon, PHP, conexión con GitLab)
  con su enlace de descarga, el botón para crear el token en tu GitLab, cómo trabaja la IA (aprobar el plan,
  modelo, formato de los commits con vista previa) y una sección Avanzado. Se guarda en `.env`.
- **Ajustes** (pestaña de cada proyecto): versión de PHP, Node para compilar, comando para compilar el front,
  comando de pruebas, repos relacionados, API que genera los PDF e instrucciones para los agentes, con
  sugerencias sacadas del propio proyecto. Se guarda en `config/proyectos.json`.
- **Opciones avanzadas** (velocidad, modelo y esfuerzo por agente, rondas de revisión): se ponen a mano en
  `.env`; la lista está en el [manual](docs/MANUAL.md#opciones-avanzadas). Sin ellas, todo usa valores por
  defecto pensados para ir rápido.

### Formato de los commits

Por defecto `Issue | #123 | explicación breve` para un issue y `Feature | explicación` o `Fix | explicación`
para una petición propia. Se cambia en Configuración (o en `.env`) con `{numero}`, `{tipo}` y `{texto}`:

```
FORMATO_COMMIT_ISSUE=Issue | #{numero} | {texto}
FORMATO_COMMIT_PETICION={tipo} | {texto}
```

### Compilar el front

Si el proyecto versiona lo compilado (`public/js/app.js`…), pon el comando en **Ajustes** (por ejemplo
`npm run prod`). Cuando la IA toca archivos Vue, JS o estilos, el panel compila con el Node que tiene activo
Laragon (o el que elijas) y lo incluye en el commit. Si la compilación falla, el error va al agente de
corrección.

### API que genera los PDF

Si tu sistema manda documentos a otro proyecto (un API) que arma los PDF, indícalo en **Ajustes**: "API que
genera los PDF" y, si la tienes, "Copia local de ese API" (la que usa tu proyecto en local). Si un issue toca
un PDF o una plantilla, la IA cambia el API **encima de lo que ya tengas sin commitear** y aplica lo mismo en
la copia local. El panel no hace ramas, commits ni push en el API: eso lo haces tú. Solo lo edita si el plan
lo necesita, lista los archivos que cambió y **Quitar estos cambios del API** los deja como estaban.

## Filtrar issues

En la pestaña **Issues**, como en GitLab: etiqueta, ocultar etiquetas (por ejemplo "Test"), orden, autor,
asignados a ti y ocultar los que ya tienen tarea. Al hacer clic en la etiqueta o en el autor de un issue se
filtra por ellos. Los filtros se recuerdan por proyecto.

Al marcar un issue aparece "Info adicional para la IA": dónde está, cómo reproducirlo, qué espera el
cliente, con capturas. La reciben todos los agentes y manda sobre el texto del issue.

## Que entienda lo que ya existe

- **Mapa del sistema:** antes de investigar, el panel arma un índice de las pantallas del menú → ruta →
  controlador (Laravel: menú Blade y rutas; Odoo: `menuitem`), sin gastar tokens.
- **Enfoque del plan:** por defecto modifica o extiende lo existente; si crea una pantalla nueva debe
  justificarlo, y el revisor reporta como grave lo que duplique algo que ya existe.
- **Guía de diseño:** en la pestaña Lecciones, un agente diseñador estudia tus pantallas y escribe una guía
  que siguen todos los agentes y el revisor.
- **Lecciones:** si activas `LECCIONES=si`, los errores de cada tarea se proponen como reglas que tú apruebas.

## Velocidad y consumo

- Un solo agente analiza y otro implementa continuando esa misma conversación (no vuelve a leer el código).
- Una pasada de revisión con **Sonnet**; el front se compila mientras se revisa.
- Después de un ajuste no hay revisión con IA (el revisor eres tú); solo sintaxis, compilación y pruebas.
- Esfuerzo medio en tareas chicas. El detalle de cada tarea muestra **tiempo, costo y tokens por agente**.
- Los agentes no cargan tu configuración personal de Claude Code (plugins, hooks, estilos de salida).

## Cortes, límite de uso, "Continuar" y "Repetir"

- **Cortes de conexión:** el agente se reintenta solo conservando lo que ya editó; si la conexión sigue caída,
  la tarea queda en pausa y vuelve a intentar cada 10 minutos.
- **Límite de uso de Claude:** la tarea queda en pausa, el proyecto vuelve a tu rama y continúa sola desde
  donde quedó cuando se reinicia el límite.
- **Continuar** sigue desde donde quedó sin repetir lo hecho. **Repetir** empieza de cero.

## Consultar la base de datos (solo lectura)

Para revisar datos reales (por ejemplo, el registro que creaste al probar), los agentes tienen
`herramientas/consultar-bd.js`, que usa los datos de conexión del **`.env` de cada proyecto** y no puede
modificar nada: solo acepta `SELECT`, `SHOW`, `DESCRIBE` y `EXPLAIN`, abre la sesión de MySQL en modo solo
lectura y devuelve como máximo 200 filas. Solo MySQL. Se apaga en Configuración.

## Qué puede y qué no puede hacer la IA

- Edita archivos **solo dentro de la carpeta del proyecto** (y del API de los PDF, si lo configuraste y el
  plan lo necesita). En la terminal tiene comandos de solo lectura, git de lectura, `php -l` y el comando de
  pruebas que configures.
- No puede hacer commits (los hace el panel), cambiar de rama, hacer push, instalar dependencias, ejecutar
  migraciones, escribir en la base de datos ni borrar archivos (el panel solo borra los que ella agregó).
- `PERMITIR_CODIGO=si` le deja ejecutar fragmentos (`php -r`, `node -e`). Viene apagado porque el texto de un
  issue podría inducirla a ejecutar algo en tu equipo.

El costo que muestra el panel es una estimación en dólares equivalente a la API; con una suscripción de Claude
se descuenta de los límites de tu plan.

## Limitaciones

- Solo Windows con Laragon.
- Los issues se leen de GitLab (gitlab.com o uno propio). Con proyectos de GitHub u otros, usa "Petición
  propia".
- La IA trabaja en la carpeta real del proyecto (no en copias), por eso es una tarea a la vez por proyecto.

## Archivos

```
iniciar.bat          arranca el panel (busca Node 18 o superior)
servidor.js          servidor web y API local
lib/pipeline.js      etapas de cada tarea (el orquestador)
lib/claude.js        ejecuta los agentes con `claude -p`
lib/config.js        lee y guarda .env y config/proyectos.json
lib/ajustes.js       pantalla Configuración y Ajustes de cada proyecto
lib/api.js           cambios en el API que genera los PDF
lib/criterios.js     verificaciones automáticas de los criterios de aceptación
lib/git.js           ramas y commits
lib/gitlab.js        lectura de issues y de sus imágenes
lib/proyectos.js     descubre los proyectos de Laragon
lib/php.js           elige la versión de PHP y de Node de cada proyecto
herramientas/        consulta de solo lectura a MySQL y revisión antes de publicar
prompts/             instrucciones de cada agente (se pueden editar)
web/                 la página
docs/MANUAL.md       instalación y uso paso a paso
```
