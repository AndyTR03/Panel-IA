# Panel IA

Un panel en tu computador donde le pides cambios a tu proyecto **con tus palabras** y una inteligencia
artificial los hace, los revisa y te los deja listos para probar. No necesitas saber programar.

## Qué necesitas instalar (una sola vez)

| Programa | Para qué sirve |
|---|---|
| Windows 10 u 11 | |
| [Laragon](https://laragon.org) | Es la carpeta donde viven tus proyectos y el programa que los abre en el navegador |
| [Git](https://git-scm.com) | Guarda cada versión de tus cambios, para poder volver atrás |
| [Node.js](https://nodejs.org) 18 o más | Hace funcionar el panel (Laragon completo ya lo trae) |
| [Claude Code](https://code.claude.com/docs/en/setup) y una cuenta de Claude (plan Pro o superior) | Es la IA que hace los cambios |

El paso a paso, con lo que debes ver en cada paso, está en [docs/INSTALACION.md](docs/INSTALACION.md).

## Dónde van tus proyectos

Cada proyecto es una carpeta dentro de `C:\laragon\www`. El panel también va ahí:

```
C:\laragon\www\
├── panel-ia\            ← este panel
├── mi-tienda\           ← tu proyecto
└── otro-proyecto\       ← otro proyecto
```

No hace falta nada más. Si un proyecto te llegó como `.zip`, descomprímelo ahí: la primera vez aparece en la
lista como **Sin preparar** y basta con pulsar **Preparar**. Los proyectos que estén en otras carpetas u otros
discos no aparecen.

## Empezar

1. Descarga el panel (en GitHub: botón **Code → Download ZIP**) y descomprímelo dentro de `C:\laragon\www`.
2. Abre Laragon y pulsa **Iniciar todo**.
3. En la carpeta del panel, doble clic en **`iniciar.bat`**. La primera vez instala solo lo que le falta (necesita
   internet). Se abre el navegador con el panel. **No cierres la ventana negra** mientras lo uses.
4. En la pantalla **Configuración** todo debe estar en verde. Si algo está en rojo, ahí mismo dice qué falta y cómo
   arreglarlo.

## Pedir un cambio

1. Elige tu proyecto en la lista de la izquierda.
2. Pulsa **Petición propia** y escribe lo que quieres, como se lo dirías a una persona. Por ejemplo: *"Agrega
   un botón para vaciar el pedido"*. Puedes pegar capturas con **Ctrl+V**.
3. La IA entiende el pedido, hace el cambio **en una versión aparte** de tu proyecto, lo prueba y lo revisa dos
   veces: una con la revisión de código de Claude Code (`/code-review`), que no ve el pedido, y otra que sí lo
   conoce y confirma lo que encontró la primera. Te avisa cuando termina.
4. Pulsa **Probar en local** para ver tu proyecto con el cambio.
5. ¿Algo no quedó bien? Escríbelo en **Pedir ajuste**, también con tus palabras, y lo corrige.
6. ¿Todo bien? Pulsa **Fusionar** y el cambio queda en tu proyecto.

Si tu equipo anota los pedidos (issues) en **GitLab o GitHub**, también puedes elegirlos desde ahí: se configura en
**Configuración**. Y la IA puede ser **Claude** u otros modelos (también gratis en tu equipo, con Ollama).

¿Quieres que haga **varias tareas a la vez**? En **Opciones** del proyecto elige cuántas (hasta 4). Mientras
tanto, las demás esperan en la cola.

## Qué prueba sola la IA, según tu proyecto

| Tu proyecto | Hace y revisa los cambios | Lo abre en un navegador y lo prueba sola |
|---|---|---|
| HTML y JavaScript (como una tienda o un POS web) | Sí | Todavía no: lo pruebas tú con **Probar en local** |
| Laravel (PHP) | Sí | Sí, con un usuario de prueba que configura quien administra el panel |
| Otro tipo | Sí | No |

## Lo que la IA nunca hace

- **No sube nada a internet** (ni a GitHub ni a GitLab). Tú decides cuándo subir.
- **No daña tu proyecto:** trabaja en una versión aparte. Si no te gusta el resultado, no lo fusionas y listo.
- **No toca tus bases de datos reales** y, cuando prueba, **no envía documentos a la DIAN ni correos**.

## Si algo falla

| Qué pasa | Qué hacer |
|---|---|
| No aparece mi proyecto | Debe ser una carpeta dentro de `C:\laragon\www`. Si dice **Sin preparar**, pulsa **Preparar**. |
| Algo sale en rojo en Configuración | Sigue lo que dice ahí mismo (casi siempre es instalar un programa o iniciar sesión en Claude). |
| La ventana negra se cerró | Vuelve a abrir `iniciar.bat`. |
| `Probar en local` no abre la página | Abre Laragon y pulsa **Iniciar todo**. |

Para quien ayuda con la instalación: en la carpeta del panel, `npm run doctor` revisa todo el equipo y dice qué
falta.

## Más información

- [Instalación paso a paso](docs/INSTALACION.md)
- [Manual de uso](docs/MANUAL.md): cada pantalla y cada botón.
- [Detalle técnico](docs/TECNICO.md): para quien programa o administra (configuración avanzada, empresa de
  prueba, otros modelos de IA como OpenCode u Ollama, archivos del panel).

## Licencia

[MIT](LICENSE): gratis para usar, copiar y modificar, también en empresas. Solo se pide conservar el aviso de la
licencia.
