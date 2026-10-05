# Manual de instalación y uso

Guía paso a paso para dejar el Panel IA funcionando con Laragon, GitLab, Claude Code y VS Code en Windows.
Si ya tienes todo instalado, salta al [paso 5](#5-descarga-e-inicia-el-panel).

## Índice

1. [Laragon y tus proyectos](#1-laragon-y-tus-proyectos)
2. [Git](#2-git)
3. [Node.js 18 o superior](#3-nodejs-18-o-superior)
4. [Claude Code](#4-claude-code)
5. [Descarga e inicia el panel](#5-descarga-e-inicia-el-panel)
6. [Configuración general](#6-configuración-general)
7. [Token de GitLab](#7-token-de-gitlab)
8. [Ajustes de cada proyecto](#8-ajustes-de-cada-proyecto)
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
lo necesitan (eso se elige en los [Ajustes de cada proyecto](#8-ajustes-de-cada-proyecto)).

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

El repositorio no trae configuración ni ejemplos: el panel trabaja directamente con tus proyectos de Laragon y
guarda lo que configures al pulsar **Guardar**.

## 6. Configuración general

La pantalla **Configuración** (también en el botón de arriba a la derecha) se lee de arriba abajo. Solo
necesitas el token de GitLab: lo demás se detecta solo.

**Estado** comprueba todo y, si algo sale en rojo, dice qué hacer y trae el enlace de descarga:

| Comprobación | Si sale en rojo |
|---|---|
| Claude Code | Instálalo e inicia sesión ([paso 4](#4-claude-code)) y pulsa "Volver a comprobar". Si está instalado pero no lo encuentra, pon en Avanzado → Comando de Claude Code la ruta que muestra `where claude` en una terminal. |
| Git | Instálalo ([paso 2](#2-git)) y reinicia el panel. |
| Laragon | Se busca en `C:\laragon` y en otras unidades. Si está en otra carpeta, ponla en Avanzado → Carpeta de Laragon. |
| PHP de Laragon | Revisa la carpeta de Laragon: las versiones de PHP están en `bin\php`. |
| Proyectos | Tus proyectos (con git) deben estar en la carpeta `www` de Laragon, o indica otra en Avanzado. |
| GitLab | Falta el token o no sirve: ver [paso 7](#7-token-de-gitlab). |

**1. Token de GitLab:** el botón **Crear token en …** abre tu GitLab con todo listo ([paso 7](#7-token-de-gitlab)).

**2. Cómo trabaja la IA:**

- **Aprobar cada plan:** "No" (por defecto) = la IA trabaja sola y te avisa con la rama lista. "Sí" = se
  detiene después de planificar para que apruebes el plan.
- **Modelo:** el predeterminado de tu Claude Code, Opus, Sonnet o Haiku.
- **Commit de un issue / de una petición propia:** cómo se escribe el commit. `{numero}` es el número del
  issue, `{texto}` la explicación breve y `{tipo}` Feature o Fix. Debajo ves cómo queda mientras escribes.

**Avanzado** (cerrado; se abre solo si algo de eso falla): carpeta de Laragon, carpeta de proyectos, comando de
Claude Code, alias de GitLab, consultas de solo lectura a MySQL, avisos de Windows y las carpetas que quieres
ocultar de la lista de proyectos.

Todo se guarda en el archivo `.env` del panel, que se crea la primera vez que pulsas **Guardar** y solo lleva
lo que cambiaste. Lo demás usa valores por defecto pensados para ir rápido.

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
| `MAX_RONDAS_REVISION` | `1` | Pasadas de revisión de código con IA. |
| `MAX_REINTENTOS_PRUEBAS` | `3` | Intentos de corregir las verificaciones automáticas que fallan. |
| `REVISAR_AJUSTES` | `no` | Revisión con IA después de cada ajuste (por defecto el revisor eres tú). |
| `COMMITS` | `uno` | `por_paso`: deja un commit por paso y por corrección en vez de uno solo. |
| `QA_IA` | `no` | Un agente revisa también los criterios manuales leyendo el código. |
| `GUIA_IA` | `no` | Un agente redacta la guía de prueba (si no, se arma sola con los criterios). |
| `LECCIONES` | `no` | Al terminar cada tarea, un agente propone reglas para no repetir errores. |
| `CLAUDE_MODELO_<AGENTE>` | revisar: `sonnet` | Modelo de un tipo de agente: `ANALIZAR`, `IMPLEMENTAR`, `CORREGIR`, `REVISAR`, `COMENTARIOS` (ajustes), `PREGUNTAR`… |
| `CLAUDE_ESFUERZO`, `CLAUDE_ESFUERZO_<AGENTE>` | según el agente | Esfuerzo de razonamiento: `low`, `medium`, `high`, `xhigh` o `max`. |
| `ESFUERZO_SEGUN_TAMANO` | `si` | En tareas chicas (hasta 2 pasos y 4 archivos), implementar y ajustar usan esfuerzo medio. |
| `AISLAR_AGENTES` | `si` | Los agentes no cargan tu configuración personal de Claude Code (plugins, hooks, estilos). |
| `PERMITIR_CODIGO` | `no` | Deja que los agentes ejecuten `php -r` y `node -e`. Apagado porque el texto de un issue podría inducirlos a ejecutar algo en tu equipo. |
| `MINUTOS_MAX_POR_AGENTE` | `120` | Corta un agente que se quedó colgado. |
| `MAX_TAREAS_PARALELO` | `1` | Tareas a la vez en proyectos distintos (en el mismo proyecto siempre es una). |
| `MYSQL_LECTURA_USUARIO`, `MYSQL_LECTURA_CLAVE` | vacío | Usuario de MySQL con solo permiso `SELECT`, en vez del de cada proyecto. |
| `MYSQL_HOST`, `MYSQL_PUERTO`, `MYSQL_BIN` | vacío | Otro servidor de MySQL u otro `mysql.exe`. |

## 7. Token de GitLab

El panel lee los issues con un token personal de **solo lectura**. No sube nada a GitLab.

El panel sabe cuál es tu GitLab por el remoto `origin` de tus proyectos (por ejemplo, si un proyecto tiene
`origin = https://git.empresa.com/grupo/sistema.git`, tu GitLab es `git.empresa.com`).

1. En **Configuración → 1. Token de GitLab**, pulsa **Crear token en …**. Se abre la página de tokens de tu
   GitLab con el nombre "Panel IA" y el permiso **`read_api`** ya marcados (si no has iniciado sesión en
   GitLab, primero te la pide).
2. Elige una fecha de vencimiento si quieres y pulsa **Create token**. Cópialo: GitLab lo muestra una sola vez.
3. Pégalo en **Token** y pulsa **Guardar**. La sección Estado debe mostrar "conectado como tu-usuario".

Si tus proyectos todavía no tienen remoto, no aparece el botón: escribe la dirección de tu GitLab (por ejemplo
`gitlab.com`) y pulsa **Crear token**. Si tu GitLab es antiguo y el enlace no abre la página de tokens, entra a
tu avatar → **Editar perfil** → **Access tokens** y crea uno con el permiso `read_api`.

Si algunos proyectos tienen un remoto con un nombre viejo del mismo servidor, usa Avanzado → **Alias de GitLab**
(`nombre_viejo=nombre_nuevo`).

Sin token, o con proyectos sin remoto de GitLab, puedes trabajar igual con **Peticiones propias** (pestaña
Issues → "Petición propia"): describes lo que quieres, con capturas si hace falta, y la IA lo hace como si
fuera un issue.

## 8. Ajustes de cada proyecto

Elige un proyecto en la lista de la izquierda y abre su pestaña **Ajustes**. Un proyecto sin ajustes funciona
igual; el panel revisa su `composer.json`, `package.json`, `phpunit.xml` y `.env` y te **sugiere** lo que
conviene (por ejemplo, "compila con `npm run prod` porque guarda `public/js/app.js` en git" o "usa Node 14 porque
tiene laravel-mix 3"). Pulsa **Usar** en cada sugerencia que quieras y luego **Guardar ajustes**.

- **Versión de PHP:** la que usan los agentes para `php -l`, artisan y las pruebas. Automática = la que pide
  `composer.json` (primero la que tienes activa en Laragon, si cumple).
- **Node para compilar:** el Node de Laragon con el que se compila el front de este proyecto. Los proyectos
  con laravel-mix o webpack antiguos suelen necesitar Node 14.
- **Comando para compilar el front:** por ejemplo `npm run prod`. Ponlo solo si el proyecto versiona lo
  compilado (`public/js/app.js`…): cuando la IA toca archivos Vue, JS o estilos, el panel compila y lo
  incluye en el commit. Antes, ejecuta `npm install` una vez en el proyecto.
- **Comando de pruebas:** por ejemplo `php vendor/bin/phpunit`. **Cuidado:** ponlo solo si las pruebas usan
  una base de datos de pruebas; con tu base local, las pruebas que limpian la base podrían borrar datos.
- **Repos relacionados:** otros proyectos que los agentes pueden **leer** (nunca modificar) para entender cómo
  se conectan, por ejemplo un API que consume este sistema. Si el `.env` del proyecto apunta a otro proyecto
  de Laragon (`http://otro.test`), el panel lo sugiere.
- **API que genera los PDF** y **Copia local de ese API:** si tu sistema manda los documentos a otro proyecto
  que arma los PDF, la IA puede cambiar ese API cuando un issue lo necesita. Lo hace encima de lo que tengas
  sin commitear y sin hacer commits: el commit del API lo haces tú. La copia local (la que usa tu proyecto
  en tu equipo) recibe el mismo cambio para que lo pruebes.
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
   **Probar en local**: la carpeta pasa a la rama `ia/...`. En VS Code verás esa rama en la barra inferior
   y los archivos con los cambios.
4. **Revisa los cambios** en VS Code (vista Control de código fuente, o en la terminal
   `git diff master...ia/123-...`) o con **Ver cambios** en el panel.
5. **Prueba** en `http://<tu-proyecto>.test`. Si la tarea indica pasos previos (migraciones, `composer install`),
   ejecútalos en la terminal de VS Code.
6. ¿Algo no está bien? En el detalle de la tarea:
   - **Preguntar:** dudas sobre el código de la rama, sin cambiar nada.
   - **Pedir ajuste:** qué corregir, con capturas (Ctrl+V). La IA lo corrige en la misma rama.
7. Cuando esté bien, **Fusionar**: tu rama base queda con un solo commit con tu formato, y el proyecto vuelve
   a tu rama. El comando `git push` queda copiado: súbelo desde VS Code (Sincronizar / Push) o pegándolo en
   la terminal. **El panel nunca sube nada.**
8. Si te arrepientes antes de subir, **Deshacer fusión** deja tu rama como estaba.

Para volver a tu rama sin fusionar, usa **Volver a…** en el panel (o cambia de rama en VS Code cuando la IA
no esté trabajando).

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
| "GitLab rechazó el token (401)" | El token venció o se copió mal: crea otro ([paso 7](#7-token-de-gitlab)). |
| "No se pudo conectar con …" | El GitLab del remoto no responde. Si es otro nombre de tu servidor, usa Alias de GitLab. |
| "tiene archivos con cambios sin commitear" | Haz commit o stash en ese proyecto antes de lanzar o fusionar una tarea. |
| `http://proyecto.test` no abre | Laragon debe estar iniciado. Recarga Apache/Nginx desde el menú de Laragon. |
| "El puerto 4100 ya está en uso" | El panel ya está abierto en otra ventana. O cambia `PUERTO` en `.env` (y en `.htaccess`). |
| El front no compila | Revisa el comando y el Node en los Ajustes del proyecto, y que el proyecto tenga `node_modules` (`npm install`). |
| Una tarea quedó "interrumpida" | Se cerró el panel con la IA trabajando. Pulsa **Restaurar mi rama** o **Continuar**. |
| "Se alcanzó el límite de uso de Claude" | La tarea se pausa y continúa sola cuando se reinicia el límite de tu plan. |

## 12. Privacidad y seguridad

- Tu token y tu configuración están en `.env` y `config/proyectos.json`; tus tareas, capturas y lecciones en
  `datos/`. Ninguno se sube al repositorio (`.gitignore`). No compartas esos archivos.
- El panel solo escucha en tu equipo (`localhost`): nadie más en tu red puede usarlo.
- Solo lee de GitLab. Las ramas, commits y fusiones son locales; el push lo haces tú.
- Los agentes no pueden hacer commits, push, instalar dependencias, ejecutar migraciones, escribir en la base
  de datos ni ejecutar código arbitrario (salvo que actives `PERMITIR_CODIGO=si` en `.env`).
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
