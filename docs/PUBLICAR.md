# Publicar el panel en GitHub

Checklist y comandos para subir los cambios a <https://github.com/AndyTR03/Panel-IA> (rama `main`).
**El repositorio es público:** todo lo que se suba lo puede ver cualquiera. Ejecuta esto solo cuando decidas
publicar; el panel nunca hace push por su cuenta.

## 1. Antes de subir (no cambia nada)

En PowerShell, dentro de la carpeta del panel:

```
cd C:\laragon\www\panel-ia

# Lo que se subiría, y si hay tokens, claves o archivos personales. Debe terminar en
# "Sin tokens, claves ni archivos personales."
npm run revisar

# Lo mismo, buscando además tus palabras: nombre de tu empresa, tu nombre, tus dominios, clientes, NIT...
node herramientas/revisar-publicacion.js <empresa> <tu-nombre> <dominio> <cliente>

# Estos deben salir como ignorados (cada uno con la línea de .gitignore que lo ignora).
git check-ignore -v .env config/proyectos.json datos/ contexto.txt

# Pruebas automáticas y revisión del equipo, como en el CI. Las pruebas deben terminar en "fail 0".
npm test
npm run doctor -- --ci
```

Tus accesos (token de GitLab, clave de MySQL, usuario y clave de la empresa de prueba) viven solo en `.env` y
`config/proyectos.json`, que `.gitignore` deja fuera. En este equipo, además, git **cancela el commit** si encuentra
un token, una clave o uno de esos archivos: `.git/hooks/pre-commit` corre la misma revisión que `npm run revisar`.
En GitHub, el CI la repite en cada subida.

Revisa a mano:

- [ ] `README.md`, `docs/` y `config/proyectos.example.json` sin nombres de clientes, dominios internos, rutas
      `C:\Users\...` ni capturas con datos reales.
- [ ] Ninguna captura o archivo adjunto nuevo fuera de `datos/` (que no se sube).
- [ ] Si alguna vez pegaste el token de GitLab en un chat, un issue o un archivo compartido: revócalo en GitLab
      (Preferencias → Tokens de acceso) y crea otro. Cuesta un minuto.

## 2. Commits por tema

Revisa primero qué cambió con `git status`. Luego, un commit por tema (ajusta las rutas si hay archivos nuevos):

```
git add LICENSE .gitignore .env.example config/proyectos.example.json package.json package-lock.json iniciar.bat herramientas/doctor.js .github/
git commit -m "Instalación: ejemplos de configuración, doctor, dependencias automáticas y CI"

git add lib/ herramientas/ servidor.js test/
git commit -m "Pipeline: tareas en paralelo, seguridad, empresa de prueba con DIAN simulada y pruebas automáticas"

git add prompts/
git commit -m "Prompts de los agentes"

git add web/
git commit -m "Interfaz: varias tareas a la vez, pestaña Opciones y Markdown seguro"

git add README.md docs/
git commit -m "Documentación: instalación paso a paso y publicación"

git status
```

**Debes ver** al final: `nothing to commit, working tree clean` (o solo archivos que decidiste no subir).

## 3. Versión, etiqueta y subida

```
npm version 0.2.0 --no-git-tag-version
git add package.json package-lock.json
git commit -m "Versión 0.2.0"
git tag -a v0.2.0 -m "Panel IA 0.2.0"

git push origin main
git push origin v0.2.0
```

Luego, en GitHub → **Releases** → **Draft a new release** → etiqueta `v0.2.0`, con notas breves: qué incluye,
requisitos (Windows, Laragon, Node 18+, Claude Code) y el enlace a `docs/INSTALACION.md`.

En **Actions** el CI debe quedar en verde (sintaxis, pruebas, revisión de secretos y `doctor --ci`). El CI usa
`npm ci`, que necesita `package-lock.json` en el repositorio: va en el primer commit de arriba.

## 4. Licencia y visibilidad

| Decisión | Opciones |
|---|---|
| Licencia | Ya va `LICENSE` con MIT: cualquiera puede usarlo gratis. Sin ese archivo, aunque el repositorio sea público, legalmente nadie podría reutilizar el código. |
| Visibilidad | Hoy es **público**. Si el panel debe quedarse en tu equipo de trabajo, cámbialo a privado en Settings → General → Danger Zone antes del push. |

## 5. Después

- Prueba la instalación en un equipo limpio siguiendo solo `docs/INSTALACION.md`: es la prueba real de que
  cualquiera puede configurarlo.
- Para las próximas versiones repite los puntos 1 a 3 con el número nuevo.
