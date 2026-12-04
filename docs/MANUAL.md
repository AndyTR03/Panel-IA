# Manual de instalación y uso

Guía paso a paso para dejar el Panel IA funcionando con Laragon, GitLab o GitHub, Claude Code y VS Code en Windows.
Si ya tienes todo instalado, salta al [paso 5](#5-descarga-e-inicia-el-panel).

## Índice

1. [Laragon y tus proyectos](#1-laragon-y-tus-proyectos)
2. [Git](#2-git)
3. [Node.js 18 o superior](#3-nodejs-18-o-superior)
4. [Claude Code](#4-claude-code)
5. [Descarga e inicia el panel](#5-descarga-e-inicia-el-panel)
6. [Configuración general](#6-configuración-general)
7. [Token de GitLab o GitHub](#7-token-de-gitlab-o-github)
8. [Opciones de cada proyecto](#8-opciones-de-cada-proyecto)
9. [El día a día con VS Code](#9-el-día-a-día-con-vs-code)
10. [Que arranque junto con Laragon](#10-que-arranque-junto-con-laragon)
11. [Problemas comunes](#11-problemas-comunes)
12. [Privacidad y seguridad](#12-privacidad-y-seguridad)
13. [Actualizar el panel](#13-actualizar-el-panel)

---

## 1. Laragon y tus proyectos

1. Instala [Laragon](https://laragon.org). La carpeta por defecto es `C:\laragon`; si eliges otra, la
   indicarás en la Configuración del panel.
2. Abre Laragon y pulsa **Iniciar todo** (Apache o Nginx y MySQL).
3. Cada proyecto va en su propia carpeta dentro de `C:\laragon\www` y debe ser un repositorio git
   (por ejemplo, clonado con `git clone`). El panel solo muestra las carpetas que tienen git.
4. Laragon crea una dirección para cada carpeta: `C:\laragon\www\<tu-proyecto>` se ve en
   `http://<tu-proyecto>.test`. Ahí es donde vas a probar lo que haga la IA. Si la dirección no abre, en
   Laragon usa **Menú → Apache (o Nginx) → Recargar** o reinicia Laragon.

## 2. Git

Instala [Git for Windows](https://git-scm.com) con las opciones por defecto. Luego, en una terminal,
configura tu nombre y correo (son los que llevan los commits que hace el panel en tu equipo):

```
git config --global user.name "Tu Nombre"
git config --global user.email "tu-correo@ejemplo.com"
```

Comprueba que funciona con `git --version`.

## 3. Node.js 18 o superior

El panel necesita **Node 18 o superior**. Tienes dos opciones:

- Instalarlo desde [nodejs.org](https://nodejs.org) (versión LTS).
- O agregar una versión nueva a Laragon: descarga el `.zip` de Node para Windows x64 desde nodejs.org y
  descomprímelo en `C:\laragon\bin\nodejs\` (quedará algo como `C:\laragon\bin\nodejs\node-v20.x.x-win-x64`).

No hace falta cambiar el Node que tiene activo Laragon: `iniciar.bat` usa el del sistema si es 18 o superior
y, si no, el más nuevo que encuentre en Laragon. Así tus proyectos pueden seguir compilando con Node 14 si
lo necesitan (eso se elige en las [Opciones de cada proyecto](#8-opciones-de-cada-proyecto)).

## 4. Claude Code

Los agentes del panel son Claude Code ejecutándose en segundo plano. Necesitas un plan **Pro, Max, Team o
Enterprise** de Claude, o una cuenta de **Claude Console** (el plan gratuito no incluye Claude Code).

1. Instálalo. En **PowerShell**:

   ```
   irm https://claude.ai/install.ps1 | iex
   ```

   También puedes usar `winget install Anthropic.ClaudeCode`. Más opciones en la
   [documentación oficial](https://code.claude.com/docs/en/setup).
2. Abre una terminal nueva y ejecuta `claude`. Se abre el navegador para iniciar sesión con tu cuenta. Al
   terminar, sal con `/exit`. El panel usa esa misma sesión.
3. Comprueba la instalación con `claude --version` (o `claude doctor` para un diagnóstico completo).

Lo que hacen los agentes del panel se descuenta de los límites de tu plan, igual que si usaras Claude Code tú.

## 5. Descarga e inicia el panel

1. Clona o descarga este repositorio en `C:\laragon\www\panel-ia` (puede ir en otra carpeta, pero dentro de
   `www` además funciona `http://panel-ia.test`, que redirige al panel).

   ```
   cd C:\laragon\www
   git clone <url-de-este-repositorio> panel-ia
   ```

2. Doble clic en **`iniciar.bat`**. Se abre una ventana negra: es el panel. **No la cierres** mientras lo uses;
   para detenerlo, ciérrala o pulsa Ctrl+C.
3. Se abre el navegador en <http://localhost:4100> y, la primera vez, la pantalla **Configuración**.

El panel trabaja directamente con tus proyectos de Laragon y guarda lo que configures al pulsar **Guardar**. Trae
ejemplos para guiarte (`.env.example` y `config/proyectos.example.json`) y `npm run doctor`, que revisa que todo
esté instalado. La guía desde cero está en [INSTALACION.md](INSTALACION.md).

## 6. Configuración general

La pantalla **Configuración** (también en el botón de arriba a la derecha) se lee de arriba abajo. Solo
necesitas el token de GitLab o de GitHub (donde estén tus issues): lo demás se detecta solo.

**Estado** comprueba todo y, si algo sale en rojo, dice qué hacer y trae el enlace de descarga:

| Comprobación | Si sale en rojo |
|---|---|
| Claude Code | Instálalo e inicia sesión ([paso 4](#4-claude-code)) y pulsa "Volver a comprobar". Si está instalado pero no lo encuentra, pon en Avanzado → Comando de Claude Code la ruta que muestra `where claude` en una terminal. |
| Git | Instálalo ([paso 2](#2-git)) y reinicia el panel. |
| Laragon | Se busca en `C:\laragon` y en otras unidades. Si está en otra carpeta, ponla en Avanzado → Carpeta de Laragon. |
| PHP de Laragon | Revisa la carpeta de Laragon: las versiones de PHP están en `bin\php`. |
| Proyectos | Tus proyectos (con git) deben estar en la carpeta `www` de Laragon, o indica otra en Avanzado. |
| GitLab / GitHub | Falta el token o no sirve: ver [paso 7](#7-token-de-gitlab-o-github). Solo aparecen si algún proyecto los usa. |

**1. Issues (GitLab o GitHub):** los botones **Crear token en …** abren GitLab o GitHub con todo listo
([paso 7](#7-token-de-gitlab-o-github)).

**2. Cómo trabaja la IA:**

- **Aprobar cada plan:** "No" (por defecto) = la IA trabaja sola y te avisa con la rama lista. "Sí" = se
  detiene después de planificar para que apruebes el plan.
- **Aprender de los errores** (Sí por defecto): después de cada tarea y de cada ajuste, un agente convierte lo
  que salió mal en lecciones para no repetirlo.
- **Usar lo aprendido sin esperar mi aprobación** (Sí por defecto): las lecciones nuevas se usan desde la próxima
  tarea y las revisas cuando quieras en la pestaña Conocimiento. Con "No" esperan a que las aceptes.
- **Resolver conflictos con IA al fusionar** (Sí por defecto): si tu rama cambió las mismas líneas que la de la
  IA, un agente une los dos cambios. Si no puede, no se fusiona nada.
- **Modelo:** el predeterminado de tu Claude Code, Opus, Sonnet o Haiku.
- **Commit de un issue / de una petición propia:** cómo se escribe el commit. `{numero}` es el número del
  issue, `{texto}` la explicación breve y `{tipo}` Feature o Fix. Debajo ves cómo queda mientras escribes.

**Avanzado** (cerrado; se abre solo si algo de eso falla): carpeta de Laragon, carpeta de proyectos, comando de
Claude Code, alias de GitLab, consultas de solo lectura a MySQL, avisos de Windows y las carpetas que quieres
ocultar de la lista de proyectos.

Todo se guarda en el archivo `.env` del panel, que se crea la primera vez que pulsas **Guardar** y solo lleva
lo que cambiaste. Lo demás usa valores por defecto pensados para ir rápido.

### Motor de los agentes (Claude Code u OpenCode)

El panel no crea ni entrena modelos: solo elige **qué programa** ejecuta a los agentes. Por defecto es Claude Code
(con tu suscripción). Con **OpenCode** los agentes pueden usar cualquier modelo que OpenCode soporte: uno local de
**Ollama** (o LM Studio, vLLM) o uno en la nube (OpenRouter, OpenAI, DeepSeek…). Se instala con
`npm install -g opencode-ai`; para modelos locales, instala [Ollama](https://ollama.com) y descarga uno
(`ollama pull gemma4:12b`). OpenCode no usa tu suscripción de Claude: necesita su propia cuenta o un modelo local.

- Todo el panel: `MOTOR=opencode` y `OPENCODE_MODELO=proveedor/modelo` en `.env` (o Configuración → Avanzado).
- Un proyecto: Opciones del proyecto → **Motor de los agentes** (motor y modelo). Manda sobre lo del panel.
- `OPENCODE_BIN`: comando de OpenCode (vacío = `opencode`). Los modelos disponibles: `opencode models`.

Mismos permisos que con Claude: leen el proyecto y los repos permitidos, editan solo la carpeta de la tarea (y
el API si la tarea lo necesita), usan solo los comandos permitidos y nunca hacen commits, push, `rm`, `npm`,
`composer`, migraciones ni consultas web. El panel no toca tu configuración de OpenCode.

**Con Ollama:**
1. El modelo debe saber usar herramientas (probado: `gemma4:12b`; `qwen2.5-coder` no sirve: escribe las
   llamadas como texto).
2. Sube el contexto: variable de Windows `OLLAMA_CONTEXT_LENGTH=32768` (o más) y reinicia Ollama. Con los 4096
   por defecto, Ollama recorta el pedido y el agente pierde las instrucciones (el panel avisa).
3. Opcional: `OLLAMA_KEEP_ALIVE=30m`, para no esperar minutos cada vez que vuelve a cargar el modelo.

Un modelo local es bastante más lento y menos preciso que Claude: sirve para tareas chicas. Para trabajo real
con OpenCode, usa un modelo en la nube.

### Opciones avanzadas

No hacen falta para empezar. Si quieres cambiar alguna, agrégala al `.env` del panel como `NOMBRE=valor` y
reinicia el panel.

| Opción | Por defecto | Qué hace |
|---|---|---|
| `PUERTO` | `4100` | Puerto del panel. Si lo cambias, ajusta también `.htaccess`. |
| `ABRIR_NAVEGADOR` | `si` | Abre el navegador al iniciar el panel. |
| `LARAGON_PHP_DIR` | `bin\php` de Laragon | Carpeta con las versiones de PHP, si no es la de Laragon. |
| `ANALISIS` | `un_agente` | `separado`: un agente investiga y otro planifica (más lento). |
| `IMPLEMENTACION` | `un_agente` | `por_paso`: un agente distinto por cada paso del plan (más lento). |
| `CONTINUAR_SESION` | `si` | La implementación continúa la conversación del análisis y no vuelve a leer el código. |
| `MAX_CONTEXTO_CONTINUAR` | `120000` | Tokens a partir de los cuales la implementación o un ajuste empieza una conversación nueva en vez de continuar una larga. |
| `MAX_RONDAS_REVISION` | `1` | Pasadas de revisión de código con IA. |
| `RONDAS_REVISION_DINERO` | `2` | Pasadas de revisión cuando el plan toca dinero, impuestos o stock (o trae casos con números). |
| `PROBAR_CALCULOS` | `si` | Los agentes prueban cálculos de componentes Vue con `herramientas/agentes/probar-vue.js` (contexto aislado, sin archivos ni red). |
| `MAX_REINTENTOS_PRUEBAS` | `3` | Intentos de corregir las verificaciones automáticas que fallan. |
| `REVISAR_AJUSTES` | `no` | Revisión con IA después de cada ajuste (por defecto el revisor eres tú). |
| `REVISION_INDEPENDIENTE` | `xhigh` | Revisión de código con `/code-review` de Claude Code, sin ver el issue ni el plan (como un revisor externo), mientras se prueba la rama. El revisor del panel confirma o descarta cada hallazgo. `high` es más rápida; `no` la apaga. |
| `ANALISIS_ESTATICO` | `si` | Sin IA: compila las plantillas Blade que cambió la rama y pasa PHPStan (nivel 1, solo errores seguros en las líneas cambiadas). Un error nuevo va a la corrección como una prueba fallida. |
| `NAVEGADOR` | `si` | Sin IA: si el proyecto tiene usuario de prueba (`qa`), abre en Edge o Chrome sin ventana las pantallas que tocó la rama y manda a corregir los errores nuevos (500, JavaScript, log de Laravel). |
| `NAVEGADOR_PANTALLAS` | `6` | Pantallas que abre como máximo en cada prueba. |
| `NAVEGADOR_MOVIL` | `si` | Además de la captura de escritorio, una de celular (390 px). |
| `COMMITS` | `uno` | `por_paso`: deja un commit por paso y por corrección en vez de uno solo. |
| `QA_IA` | `no` | Un agente revisa también los criterios manuales leyendo el código. |
| `GUIA_IA` | `no` | Un agente redacta la guía de prueba (si no, se arma sola con los criterios). |
| `LECCIONES` | `si` | Después de cada tarea y de cada ajuste, un agente convierte los errores en lecciones. |
| `LECCIONES_AUTO` | `si` | Las lecciones nuevas se usan desde la próxima tarea sin esperar tu aprobación. |
| `FUSION_IA` | `si` | Al fusionar, un agente une los cambios cuando tu rama y la de la IA tocaron las mismas líneas. |
| `CLAUDE_MODELO_<AGENTE>` | el de tu Claude Code | Modelo de un tipo de agente: `ANALIZAR`, `IMPLEMENTAR`, `CORREGIR`, `REVISAR`, `COMENTARIOS` (ajustes), `PREGUNTAR`… |
| `CLAUDE_ESFUERZO`, `CLAUDE_ESFUERZO_<AGENTE>` | `xhigh` al analizar; `high` al implementar, revisar, corregir y ajustar; `medium` al preguntar; `low` en lecciones y guía | Esfuerzo de razonamiento: `low`, `medium`, `high`, `xhigh` o `max`. |
| `ESFUERZO_SEGUN_TAMANO` | `si` | `si`: en tareas chicas (hasta 2 pasos y 4 archivos), implementar y ajustar usan esfuerzo medio. |
| `AISLAR_AGENTES` | `si` | Los agentes no cargan tu configuración personal de Claude Code (plugins, hooks, estilos). |
| `PERMITIR_CODIGO` | `no` | Deja que los agentes ejecuten `php -r` y `node -e`. Apagado porque el texto de un issue podría inducirlos a ejecutar algo en tu equipo. |
| `MINUTOS_MAX_POR_AGENTE` | `120` | Corta un agente que se quedó colgado. |
| `MAX_TAREAS_PARALELO` | `1` | Tareas a la vez sumando todos los proyectos (se cambia en **Configuración**). Cuántas en un mismo proyecto se elige en sus **Opciones**; el ajuste de la rama que tienes abierta no cuenta. |
| `MYSQL_LECTURA_USUARIO`, `MYSQL_LECTURA_CLAVE` | vacío | Usuario de MySQL con solo permiso `SELECT`, en vez del de cada proyecto. |
| `MYSQL_HOST`, `MYSQL_PUERTO`, `MYSQL_BIN` | vacío | Otro servidor de MySQL u otro `mysql.exe`. |

## 7. Token de GitLab o GitHub

El panel lee los issues con un token personal de **solo lectura**. No sube nada a GitLab ni a GitHub. Solo hace
falta el de donde estén tus issues.

El panel sabe de dónde leerlos por el remoto `origin` de cada proyecto: si es `github.com`, de GitHub; si es
otro servidor (por ejemplo `origin = https://git.empresa.com/grupo/sistema.git`), de ese GitLab.

**GitLab**

1. En **Configuración → 1. Issues**, pulsa **Crear token en …**. Se abre la página de tokens de tu
   GitLab con el nombre "Panel IA" y el permiso **`read_api`** ya marcados (si no has iniciado sesión en
   GitLab, primero te la pide).
2. Elige una fecha de vencimiento si quieres y pulsa **Create token**. Cópialo: GitLab lo muestra una sola vez.
3. Pégalo en **Token de GitLab** y pulsa **Guardar**. La sección Estado debe mostrar "conectado como tu-usuario".

Si tus proyectos todavía no tienen remoto, no aparece el botón: escribe la dirección de tu GitLab (por ejemplo
`gitlab.com`) y pulsa **Crear token**. Si tu GitLab es antiguo y el enlace no abre la página de tokens, entra a
tu avatar → **Editar perfil** → **Access tokens** y crea uno con el permiso `read_api`.

Si algunos proyectos tienen un remoto con un nombre viejo del mismo servidor, usa Avanzado → **Alias de GitLab**
(`nombre_viejo=nombre_nuevo`).

**GitHub**

1. En **Configuración → 1. Issues → GitHub**, pulsa **Crear token en GitHub**. Se abre GitHub con el nombre
   "Panel IA" y el permiso **Issues: solo lectura** ya puestos.
2. En **Repository access** elige tus repositorios (o "All repositories") y pulsa **Generate token**. Cópialo:
   GitHub lo muestra una sola vez.
3. Pégalo en **Token de GitHub** y pulsa **Guardar**. La sección Estado debe mostrar "conectado como tu-usuario".

Si ya usas GitHub CLI (`gh auth login`), no hace falta pegar nada: el panel usa esa sesión. Los repositorios
públicos se leen incluso sin token (GitHub permite 60 consultas por hora así).

Sin token, o con proyectos sin remoto de GitLab ni de GitHub, puedes trabajar igual con **Peticiones propias** (pestaña
Issues → "Petición propia"): describes lo que quieres, con capturas si hace falta, y la IA lo hace como si
fuera un issue.

## 8. Opciones de cada proyecto

Elige un proyecto en la lista de la izquierda y abre su pestaña **Opciones**. Un proyecto sin opciones funciona
igual; el panel revisa su `composer.json`, `package.json`, `phpunit.xml` y `.env` y te **sugiere** lo que
conviene (por ejemplo, "compila con `npm run prod` porque guarda `public/js/app.js` en git" o "usa Node 14 porque
tiene laravel-mix 3"). Pulsa **Usar** en cada sugerencia que quieras y luego **Guardar opciones**.

- **Versión de PHP:** la que usan los agentes para `php -l`, artisan y las pruebas. Automática = la que pide
  `composer.json` (primero la que tienes activa en Laragon, si cumple).
- **Node para compilar:** el Node de Laragon con el que se compila el front de este proyecto. Los proyectos
  con laravel-mix o webpack antiguos suelen necesitar Node 14.
- **Comando para compilar el front:** por ejemplo `npm run prod`. Ponlo solo si el proyecto versiona lo
  compilado (`public/js/app.js`…): cuando la IA toca archivos Vue, JS o estilos, el panel compila y lo
  incluye en el commit. Antes, ejecuta `npm install` una vez en el proyecto.
- **Comando de pruebas:** por ejemplo `php vendor/bin/phpunit`. **Cuidado:** ponlo solo si las pruebas usan
  una base de datos de pruebas; con tu base local, las pruebas que limpian la base podrían borrar datos.
- **Repos que puede editar:** otros proyectos que un issue puede necesitar cambiar junto con este, por ejemplo la
  documentación del sistema (`docu-mi-sistema`). La IA solo los edita cuando el plan o el ajuste lo necesita, igual
  que el proyecto: en una copia aparte (`datos/copias-otros/<repo>`, un *git worktree*) y en una rama `ia/` con el
  mismo nombre que la de la tarea, así que lo que tengas sin commitear en esos repos no se toca. El panel hace los
  commits con el formato de petición propia (`Feature | ...` o `Fix | ...`), **sin el número del issue**, porque el
  issue es del proyecto. **Probar en local** abre esa rama en la carpeta de cada repo (y **Volver** la deja como
  estaba), **Fusionar** la lleva a su rama como un solo commit (si tu rama avanzó, la pone encima; si choca con
  cambios tuyos sin commitear, no fusiona nada y te dice en qué archivos) y **Deshacer fusión** la devuelve. El
  detalle de la tarea lista qué archivos cambió en cada uno y **Quitar estos cambios** borra esa rama. Si existe una
  carpeta de documentación con el nombre del proyecto, el panel la sugiere.
- **Repos que solo puede leer:** otros proyectos que los agentes pueden **leer** (nunca modificar) para entender cómo
  se conectan, por ejemplo un API que consume este sistema. Si el `.env` del proyecto apunta a otro proyecto
  de Laragon (`http://otro.test`), el panel lo sugiere.
- **API que genera los PDF** y **Copia local de ese API:** si tu sistema manda los documentos a otro proyecto
  que arma los PDF, la IA puede cambiar ese API cuando un issue lo necesita, en su propia rama `ia/` como los
  repos que puede editar (mismo commit sin número de issue, mismo Probar en local y Fusionar). La copia local (la
  que usa tu proyecto en tu equipo, si es otro repo) recibe el mismo cambio en su rama para que lo pruebes.
- **Usuario de prueba (navegador):** por ahora solo en `config/proyectos.json`, como `"qa": { "host": "demo.mi-sistema.test",
  "usuario": "demo@correo.com", "clave": "..." }`. Con él, después de implementar y de cada ajuste el panel sirve la
  carpeta de la tarea con el PHP del proyecto, entra con ese usuario y abre las pantallas que tocó la rama: las que
  pide el plan (`pantallas`) y las que encuentra solo siguiendo los archivos cambiados (controlador → ruta, vista →
  controlador, componente Vue → vista que lo usa). No guarda datos: después del login bloquea todo lo que no sea
  GET. Los errores que encuentra se comparan con la rama base (la abre un momento y vuelve): solo los nuevos van a
  la corrección, con la captura de la pantalla. Si la rama agrega una migración y la pantalla falla porque falta
  la tabla o la columna, solo te avisa. El revisor ve las capturas de escritorio y celular cuando la rama cambia
  pantallas. Todo queda en la sección **Prueba en el navegador** del detalle de la tarea. Usa una empresa de
  prueba (multiempresa: el host elige la empresa), nunca la de un cliente.

  Los agentes que implementan, ajustan y corrigen también tienen una herramienta para **usar la aplicación como
  una persona** (`herramientas/agentes/navegar.js`): abren la pantalla que cambiaron, hacen clic, llenan el formulario,
  leen totales y miran capturas de escritorio y celular antes de entregar. Si cambiaron Vue, JS o CSS, la
  herramienta compila el front primero (y deja los compilados como estaban al terminar: el commit lo hace el panel).
- **Empresa de prueba con guardado** (**opcional**; sin ella el panel funciona igual y la IA prueba las pantallas
  sin guardar). Pensada para sistemas de facturación con varias empresas y un API que envía a la DIAN: con ella
  la herramienta acepta `--guardar` y el agente puede guardar de verdad un documento completo (factura, nota,
  pago) y revisar después registros, totales y asientos. Todo pasa en copias, nunca en lo real:
  - Las bases se copian una vez al día a bases `panelqa_*` (las sentencias de `sql` apuntan la empresa de prueba
    a la copia y apagan servicios externos; las de `verificar` deben dar 0 o no se abre nada).
  - La aplicación y el API se sirven con `php -S` y un usuario de MySQL (`panelqa`) que **solo** tiene permisos
    sobre `panelqa_*`; antes de abrir, una sonda confirma la base, el usuario y el correo que de verdad usaría la
    aplicación (`comprobar`). Si algo no cuadra, no se abre.
  - El API de prueba manda los documentos a la **DIAN simulada** del panel
    (`http://localhost:4100/dian-simulada/`), que responde como el servicio real y los da por aceptados. Nada
    sale del equipo: cada envío queda en `datos/sandbox/dian-simulada.log`.
  - El correo va al log (y el SMTP guardado en las copias se borra), las llamadas HTTP salen por un proxy que no
    existe, y los archivos que genera el API (XML, PDF, ZIP) van a una copia de su `storage` en `datos/sandbox/`,
    nunca a la carpeta real. Si la tarea cambió el API, se prueba con el código de la tarea.
  - Requiere que el panel esté abierto (la DIAN simulada vive en él) y MySQL de Laragon encendido.

  **Cómo activarla** (se hace una vez, a mano, en `config/proyectos.json`):
  1. Primero el **usuario de prueba** de arriba (`qa` con `host`, `usuario` y `clave`), y comprueba en una tarea
     que el panel abre las pantallas.
  2. Copia el bloque `guardado` de `config/proyectos.example.json` dentro de tu `qa` y cámbialo a tu sistema:
     - `bases`: cada base real → el nombre de su copia. Las copias **deben** empezar con `panelqa_`.
     - `usuarios` (opcional): si una empresa entra a MySQL con su propio usuario, ese usuario → el de la copia.
     - `sql`: lo que se cambia en las copias para que la empresa de prueba use las copias y no envíe nada afuera
       (dirección de la DIAN → `{dian}`, datos del correo vacíos, otras integraciones a `http://127.0.0.1:9`).
     - `verificar`: consultas que deben dar 0 si la copia quedó aislada (por ejemplo, ninguna empresa apunta a
       una base real). Si alguna no da 0, no se abre nada.
     - `entorno`: variables del `.env` que cambian solo al abrir la aplicación de prueba (`DB_DATABASE`…).
     - `comprobar`: lo que la aplicación debe usar de verdad (base, usuario `panelqa`, correo `log`). Es
       obligatorio: sin eso el panel no puede confirmar que usa las copias.
     - `api` (opcional): lo mismo para el API que envía a la DIAN (`repo` es su carpeta en Laragon; `variable`, la
       del `.env` de tu sistema con la dirección del API; `ruta`, la parte de la dirección después del puerto).
       Si tu sistema no tiene un API aparte, quita este bloque.
  3. Enciende MySQL en Laragon y deja el panel abierto. La primera tarea que lo use crea el usuario `panelqa` y las
     copias (tarda según el tamaño de las bases; usa el usuario de MySQL del `.env` del proyecto, en Laragon
     `root`). Después se rehacen solas una vez al día.
  4. Para saber que funcionó: la tarea muestra "Empresa de prueba lista", y cada envío queda en
     `datos/sandbox/dian-simulada.log`.
- **Instrucciones para los agentes:** reglas que deben seguir siempre en este proyecto. Por ejemplo: "los
  textos de la interfaz van en español", "las consultas siempre filtran por la empresa actual".

Se guardan en `config/proyectos.json`, en tu equipo. Un proyecto sin ajustes funciona igual: solo no compila
el front ni corre pruebas.

## 9. El día a día con VS Code

El panel trabaja en la **carpeta real** de cada proyecto, la misma que abres en VS Code. Así se combinan:

1. **Abre el proyecto en VS Code** como siempre: Archivo → Abrir carpeta → `C:\laragon\www\<tu-proyecto>`.
   Antes de lanzar una tarea, deja el proyecto **sin cambios sin commitear** (haz commit o stash).
2. **En el panel**, pestaña **Issues**: marca los issues (puedes agregar "Info adicional para la IA" con
   capturas) y pulsa **Ejecutar con IA**. Mientras la IA trabaja, **no edites ese proyecto** ni cambies de
   rama: el panel lo indica con un aviso azul.
3. Cuando termina, recibes un aviso de Windows y la tarea queda **Lista para probar**. Pulsa
   **Probar en local**: la carpeta pasa a la rama `ia/...` y el panel **la deja lista sola**: instala las
   dependencias (`composer install`, `npm install`), completa el `.env` con lo nuevo de `.env.example` y la
   clave, compila las pantallas, crea la base de datos si no existe, corre las migraciones (y los seeders si la
   base es nueva) y comprueba que la página de inicio abra. Una ventana muestra cada paso. En VS Code verás esa
   rama en la barra inferior y los archivos con los cambios.
4. **Revisa los cambios** en VS Code (vista Control de código fuente, o en la terminal
   `git diff master...ia/123-...`) o con **Ver cambios** en el panel.
5. **Prueba** con el botón **Abrir** de esa ventana: `http://<tu-proyecto>.test` o, si Laragon todavía no creó
   esa dirección (proyecto nuevo), un servidor del panel en `http://127.0.0.1:<puerto>` que queda encendido
   mientras el panel esté abierto. Si un paso falla:
   - **Por el código de la rama** (una migración, un seeder, la página da error 500): pulsa **Que la IA lo
     arregle**. El panel le pasa el error como un ajuste y, cuando termina, vuelve a preparar la rama solo.
   - **Por el equipo** (MySQL apagado, sin internet, la versión de PHP o de Node): la ventana dice qué tocar en
     Laragon; luego pulsa **Reintentar**.
   - **Cargar datos de prueba** vuelve a correr los seeders en una base que ya tiene datos.
6. ¿Algo no está bien? En el detalle de la tarea:
   - **Preguntar:** dudas sobre el código de la rama, sin cambiar nada.
   - **Pedir ajuste:** qué corregir, con capturas (Ctrl+V). La IA lo corrige en la misma rama.
7. Cuando esté bien, **Fusionar**: tu rama base queda con un solo commit con tu formato, y el proyecto vuelve
   a tu rama. El comando `git push` queda copiado: súbelo desde VS Code (Sincronizar / Push) o pegándolo en
   la terminal. **El panel nunca sube nada.**
8. Si te arrepientes antes de subir, **Deshacer fusión** deja tu rama como estaba.

**Seguir trabajando mientras la IA trabaja.** En **Opciones** del proyecto marca **Trabajar en una copia
aparte**. La IA pasa a trabajar en `datos/copias/<tu-proyecto>`, un *git worktree*: otra carpeta conectada al
mismo repositorio. Tu carpeta queda libre (no hace falta dejarla sin cambios) y las ramas `ia/...` aparecen
igual en ella, así que **Probar en local** funciona como siempre. Si pides un ajuste sobre la rama que estás
probando, el ajuste se hace **en tu carpeta**, sin esperar a que la copia termine lo que tenga en curso (no
cuenta para `MAX_TAREAS_PARALELO`): mientras dure no edites archivos ni cambies de rama, y tu carpeta debe
estar sin cambios sin commitear (lo compilado se descarta solo). Lo que git ignora (`.env`, `vendor`, `node_modules`…) se toma de tu carpeta. **Fusionar** y
**Deshacer fusión** también funcionan mientras la IA trabaja en la copia: solo esperan si hay un ajuste corriendo en
tu carpeta, si la rama base es una rama `ia/`, o (al deshacer) si la tarea de la copia ya trae ese commit.

**Varias tareas a la vez.** En **Opciones** del proyecto elige **Tareas a la vez en este proyecto** (hasta 4). Cada
tarea trabaja en su propia copia (`datos/copias/<tu-proyecto>`, `<tu-proyecto>~2`, `~3`…), así que no se pisan; la
copia aparte se activa sola. La primera vez cada copia tarda unos minutos (instala los paquetes de npm) y ocupa
espacio en disco. El total para todos los proyectos juntos está en **Configuración → Tareas a la vez**: si eliges
más en un proyecto, el total sube solo. Cada tarea es su propia rama `ia/`: las pruebas y fusionas una por una
como siempre. Más tareas a la vez terminan antes, pero gastan tu plan de IA más rápido.
9. La tarea fusionada pasa a **Terminadas** (al final de la pestaña Tareas) y su rama `ia/` se borra, porque ya está en
   tu rama. Si más adelante el issue necesita otro cambio, crea una tarea nueva del mismo issue: la IA recibe lo que se
   hizo antes y parte de ahí.

Para volver a tu rama sin fusionar, usa **Volver a…** en el panel (o cambia de rama en VS Code cuando la IA
no esté trabajando).

**¿Quieres probar otra rama mientras la IA trabaja en ese proyecto?** Pulsa **Pausar** en la tarea: guarda lo
que lleva en su rama y deja el proyecto en tu rama. Si el proyecto trabaja en una copia aparte, arranca la
siguiente tarea de la cola; si no, ninguna otra arranca en ese proyecto. Prueba lo que necesites y luego pulsa
**Continuar**: sigue en la misma conversación, desde donde quedó, sin repetir nada (si otra tarea está
trabajando, espera su turno). Si estaba compilando el front, la pausa espera a que termine esa compilación (en
proyectos grandes, uno o dos minutos) para no dejar archivos compilados a medias.

**¿Quieres cambiar el orden de la cola?** Pulsa **Primero** en una tarea en cola: pasa al frente y arranca antes
que las demás en espera.

La extensión de Claude Code para VS Code es opcional y no hace falta para el panel: los agentes del panel
corren por su cuenta, con tu misma sesión de Claude.

## 10. Que arranque junto con Laragon

En Laragon → **Menú → Procfile**, agrega una línea con la ruta de un Node 18 o superior y la carpeta del panel
(cambia la versión por la que tengas):

```
Panel IA: autorun C:\laragon\bin\nodejs\node-v20.x.x-win-x64\node.exe servidor.js PWD=C:\laragon\www\panel-ia
```

Si no quieres que se abra el navegador cada vez, pon `ABRIR_NAVEGADOR=no` en `.env`.

## 11. Problemas comunes

| Problema | Qué hacer |
|---|---|
| "No encontré Node 18 o superior" al abrir `iniciar.bat` | Instala Node 18+ ([paso 3](#3-nodejs-18-o-superior)). |
| "Claude Code no encontrado" | Ejecuta `claude --version` en una terminal. Si funciona ahí, pon la ruta de `where claude` en Configuración → Comando de Claude Code. |
| Un proyecto no aparece | Debe estar dentro de la carpeta de proyectos y tener git (`git init` o clonado). Revisa "Carpetas que no se muestran". |
| "GitLab (o GitHub) rechazó el token (401)" | El token venció o se copió mal: crea otro ([paso 7](#7-token-de-gitlab-o-github)). |
| "GitHub no encontró el repositorio (404)" | El repositorio es privado: agrega un token de GitHub con acceso a él ([paso 7](#7-token-de-gitlab-o-github)). |
| "GitHub limitó las consultas" | Sin token GitHub permite 60 por hora: agrega un token y el límite sube a 5000. |
| "No se pudo conectar con …" | El GitLab del remoto no responde. Si es otro nombre de tu servidor, usa Alias de GitLab. |
| "tiene archivos con cambios sin commitear" | Haz commit o stash en ese proyecto antes de lanzar o fusionar una tarea. |
| `http://proyecto.test` no abre | Laragon debe estar iniciado. Recarga Apache/Nginx desde el menú de Laragon. |
| "El puerto 4100 ya está en uso" | El panel ya está abierto en otra ventana. O cambia `PUERTO` en `.env` (y en `.htaccess`). |
| El front no compila | Revisa el comando y el Node en las Opciones del proyecto, y que el proyecto tenga `node_modules` (`npm install`). |
| Una tarea quedó "interrumpida" | Se cerró el panel con la IA trabajando. Pulsa **Restaurar mi rama** o **Continuar**. |
| "Se alcanzó el límite de uso de Claude" | La tarea se pausa y continúa sola cuando se reinicia el límite de tu plan. |

## 12. Privacidad y seguridad

- Tu token y tu configuración están en `.env` y `config/proyectos.json`; tus tareas, capturas y lecciones en
  `datos/`. Ninguno se sube al repositorio (`.gitignore`). No compartas esos archivos.
- El panel solo escucha en tu equipo (`localhost`): nadie más en tu red puede usarlo.
- Solo lee de GitLab o GitHub. Las ramas, commits y fusiones son locales; el push lo haces tú.
- Los agentes no pueden hacer commits, push, instalar dependencias, ejecutar migraciones, escribir en la base
  de datos ni ejecutar código arbitrario (salvo que actives `PERMITIR_CODIGO=si` en `.env`). Lo único que pueden
  guardar es lo que hagan con la herramienta del navegador en la empresa de prueba con guardado: copias
  `panelqa_*`, DIAN simulada y correo al log (ver la sección 8).
- Los agentes son Claude Code: el código que leen y los issues se envían a Claude, como en cualquier sesión de
  Claude Code. Úsalo solo con proyectos en los que tengas permitido usar Claude.
- Si haces un fork y lo publicas, ejecuta antes `npm run revisar` (o
  `node herramientas/revisar-publicacion.js tu-empresa tu-nombre` para buscar también esas palabras). Lista
  los archivos que se subirían y avisa si encuentra tokens, claves o archivos personales.

## 13. Actualizar el panel

Cierra el panel y, en su carpeta:

```
git pull
```

Tu `.env`, `config/proyectos.json` y `datos/` no se tocan. Las opciones nuevas usan su valor por defecto hasta que las cambies.
