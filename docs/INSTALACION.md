# Instalación paso a paso

Para dejar el panel funcionando en un computador con Windows 10 u 11. Toma unos 20 minutos y se hace una sola
vez. Cada paso dice qué hacer y qué debes ver.

Cuando un paso pide escribir un comando: abre **PowerShell** (búscalo en el menú Inicio), copia el comando, pégalo
con clic derecho y presiona **Enter**.

## 1. Laragon

1. Descarga [Laragon](https://laragon.org) (la versión **Full**) e instálalo con las opciones que trae.
2. Ábrelo y pulsa **Iniciar todo**.

**Debes ver:** Apache y MySQL en verde dentro de Laragon.

## 2. Git

1. Descarga [Git](https://git-scm.com) e instálalo pulsando **Next** en todo.
2. Dile a Git tu nombre y tu correo (cambia los de ejemplo por los tuyos):

   ```
   git config --global user.name "Tu Nombre"
   git config --global user.email "tu-correo@ejemplo.com"
   ```

**Debes ver:** nada; si no sale un error, quedó listo.

## 3. Claude Code

1. Necesitas una cuenta de [Claude](https://claude.ai) con plan Pro o superior.
2. Instálalo con este comando:

   ```
   irm https://claude.ai/install.ps1 | iex
   ```

3. Cierra PowerShell, ábrelo de nuevo y escribe `claude`. Se abre el navegador: inicia sesión con tu cuenta.
   Vuelve a PowerShell y escribe `/exit`.

**Debes ver:** el mensaje de bienvenida de Claude antes de salir.

## 4. El panel

1. En la página del panel en GitHub pulsa **Code → Download ZIP**.
2. Descomprime el archivo dentro de `C:\laragon\www` (puedes renombrar la carpeta a `panel-ia`).
3. Entra a esa carpeta y haz doble clic en **`iniciar.bat`**. La primera vez instala lo que le falta: espera a que
   termine (necesita internet).

**Debes ver:** una ventana negra (es el panel: no la cierres mientras lo uses) y el navegador abierto en
<http://localhost:4100>, en la pantalla **Configuración**.

Si dice que falta Node.js: instala la versión **LTS** de [nodejs.org](https://nodejs.org) y vuelve a abrir
`iniciar.bat`.

## 5. Revisar que todo esté en verde

En **Configuración**, la parte **Estado** debe estar toda en verde. Si algo está en rojo, ahí mismo dice qué falta.

## 6. Tu primer proyecto

1. Copia la carpeta de tu proyecto dentro de `C:\laragon\www` (si viene en `.zip`, descomprímela ahí).
2. En el panel, búscalo en la lista de la izquierda. Si aparece en **Sin preparar**, pulsa **Preparar**.
3. Elígelo, abre **Petición propia** y escribe lo que quieres cambiar.

**Debes ver:** la tarea avanzar por etapas y, al final, un aviso de Windows de que el cambio está listo para
probar con **Probar en local**.

## Problemas frecuentes

| Qué pasa | Qué hacer |
|---|---|
| `iniciar.bat` dice que no encuentra Node | Instala Node.js LTS (paso 4) y ábrelo de nuevo. |
| No se pudieron instalar las dependencias | Revisa tu internet y abre `iniciar.bat` de nuevo. |
| Claude Code sale en rojo | Repite el paso 3 (escribir `claude` e iniciar sesión). |
| No aparece mi proyecto | Debe estar dentro de `C:\laragon\www`. Si dice **Sin preparar**, pulsa **Preparar**. |
| **Probar en local** no abre la página | En Laragon pulsa **Iniciar todo**. |
| El puerto 4100 está ocupado | El panel ya está abierto en otra ventana negra: usa esa o ciérrala. |

Si quien te ayuda sabe usar la terminal: en la carpeta del panel, `npm run doctor` revisa todo y dice qué falta.

## Actualizar el panel

Descarga de nuevo el ZIP y reemplaza los archivos de la carpeta del panel **menos** `.env`, `config/` y `datos/`
(ahí está tu configuración y tu trabajo). Si lo bajaste con git: `git pull`. Luego abre `iniciar.bat`.

## Opcional y avanzado

Nada de esto hace falta para empezar:

- Leer los issues de GitLab o GitHub: [manual, paso 7](MANUAL.md#7-token-de-gitlab-o-github).
- Usar otro modelo de IA (OpenCode, también gratis en tu equipo con Ollama): [manual, "Motor de los agentes"](MANUAL.md#motor-de-los-agentes-claude-code-u-opencode).
- El usuario de prueba para que la IA abra las pantallas, o la empresa de prueba con guardado (pensada para
  sistemas de facturación con DIAN): [manual, sección 8](MANUAL.md#8-opciones-de-cada-proyecto).
- Todo lo demás: [detalle técnico](TECNICO.md).
