# Conexión con Claude (MCP de estructura) · KeyPing 2.1

Claude puede **ver y ordenar la estructura** de la bóveda, nunca sus valores. Está **apagada por defecto**
(Ajustes › Conexión con Claude).

## Qué ve y qué no

| Ve | No ve nunca |
| --- | --- |
| Nombre, tipo, carpeta, proyectos, entorno y etiquetas de cada ficha | Contraseñas, claves, tokens ni ningún valor de campo (tampoco los visibles) |
| Credenciales: nombre, papel, variable `.env`, entorno, caducidad y si aún les falta el valor | Usuario y correo (solo si existen) |
| Dominio del enlace de acceso | Adjuntos, notas ni historial |

## Qué puede hacer

| Herramienta | Qué hace | Confirmación |
| --- | --- | --- |
| `keyping_get_structure` | Estructura completa o filtrada por proyecto o carpeta | No (solo lectura) |
| `keyping_env_variables` | Nombres de variables de un proyecto/entorno y credenciales sin variable | No (solo lectura) |
| `keyping_move_to_folder` | Mover fichas a una carpeta | Sí |
| `keyping_set_projects` | Añadir, quitar o sustituir proyectos | Sí |
| `keyping_rename` | Renombrar una ficha | Sí |
| `keyping_merge_into_service` | Juntar en una ficha de servicio (con copia previa de la bóveda) | Sí |
| `keyping_update_credential` | Nombre, papel, variable o entorno de una credencial (no su valor) | Sí |
| `keyping_create_cards` | Crear hasta 50 fichas de servicio **vacías** de una vez (2.2) | Sí, un solo cuadro para todas |

No hay herramientas para leer valores, escribir valores ni borrar. Los valores se añaden en KeyPing (por ejemplo,
con «Importar .env», que clasifica las variables en el propio equipo, o editando las fichas vacías).

### Fichas vacías (2.2)

Claude prepara la estructura y la persona solo pega los valores. Cada ficha lleva nombre y, si se quiere, carpeta,
proyectos, entorno, etiquetas, enlace de acceso y caducidad; cada credencial, nombre, papel, variable `.env`, entorno,
caducidad, enlace a la consola y si es visible (ids que no son secretos). Una API key suelta es una ficha con una sola
credencial de papel `apiKey`: una ficha de tipo «API key» exige valor y, vacía, no sobreviviría a una exportación.

- No hay ningún parámetro para un valor: cualquier propiedad desconocida (`value`, `password`…) se rechaza.
- Todo se valida antes de preguntar (variable `.env`, enlaces, fechas `AAAA-MM-DD`, papel, nombres repetidos).
- Un solo cuadro «Crear N ficha(s) vacías…» con la lista; si se acepta, se guardan todas de una vez (o ninguna).
- Las que ya existen con el mismo nombre en la misma carpeta se saltan, también si se pide dos veces.
- Las credenciales vacías no salen en «Copiar .env» hasta que tienen valor; `keyping_get_structure` las marca con
  `missingValue` para que Claude diga cuáles faltan.

## Cómo funciona

- Al activarla, KeyPing escucha en un **socket local** (`keyping-mcp.sock` en la carpeta de datos, permisos 0600) o,
  en Windows, en una **tubería con nombre**. No abre ningún puerto de red.
- Claude lanza el propio ejecutable de KeyPing con `--keyping-mcp-bridge --data-dir <carpeta>`: ese proceso no abre
  ventanas, habla MCP por stdio y reenvía las llamadas a la app abierta. (`ELECTRON_RUN_AS_NODE` no sirve: el fuse
  `runAsNode` está desactivado a propósito.)
- El puente se identifica con un token aleatorio que la app escribe al activarse en `keyping-mcp-token` (0600) y borra
  al apagarse. Sin token no se atiende nada. El token no viaja nunca por la conexión: la app y el puente se
  demuestran mutuamente que lo conocen (HMAC con valores aleatorios de un solo uso), de modo que un programa que
  ocupe el nombre de la tubería no lo recibe.
- La conexión solo está abierta con la bóveda desbloqueada: al bloquear se cierra y el token se borra. El ajuste
  va sellado con la clave de la sesión; cambiarlo a mano en el archivo de ajustes no la activa.
- En Windows, Electron escribe una línea en blanco por la salida estándar al arrancar el puente, antes del primer
  mensaje. Los clientes MCP (probado con el SDK oficial, el que usan Claude Desktop y Claude Code) la descartan y
  siguen; no se puede evitar desde la app.
- Con KeyPing bloqueado, Claude no ve nada. Cada cambio abre un cuadro nativo «Permitir / No permitir» y, si se
  rechaza, no se toca la bóveda.

## Configuración en Claude

Ajustes › Conexión con Claude muestra la configuración exacta de este equipo, con botones para copiarla en Claude
Desktop (`claude_desktop_config.json`) o como comando de Claude Code (`claude mcp add keyping --scope user -- …`).

## Pruebas

- `npm run test:core` (`core/tests/v21-mcp.test.ts`) y `npm run test:electron` (`electron/tests/mcp.test.ts`).
- `npm run test:desktop-e2e`: app real con bóveda temporal y el puente real lanzado como lo haría Claude.
- Probado en Linux (también con la app empaquetada y los fuses activos). **Pendiente** en Windows, macOS y en la
  versión de Microsoft Store (MSIX), donde lanzar el ejecutable desde fuera del paquete puede no estar permitido.
