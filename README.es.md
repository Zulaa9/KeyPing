# KeyPing

[English](./README.md) | [Espanol](./README.es.md)

Web: **[keyping.zula.dev](https://keyping.zula.dev)**

**KeyPing es un gestor de contrasenas de escritorio centrado en privacidad, enfocado en detectar contrasenas debiles, reutilizadas y riesgosas, manteniendo todos los datos en local y offline.**

[![Release](https://img.shields.io/github/v/release/Zulaa9/KeyPing?label=release)](https://github.com/Zulaa9/KeyPing/releases)
[![Plataforma](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20Android-0f172a)](https://github.com/Zulaa9/KeyPing/releases)
[![Stack](https://img.shields.io/badge/stack-Angular%20%2B%20Electron-2563eb)](./keyping-ui)
[![Licencia](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

## Estado del proyecto

Desarrollo activo. Las funcionalidades base son estables y se estan mejorando de forma continua en UX, seguridad y cobertura de tests.

## Capturas

Versiones 1.3.0 y 1.3.1 con datos inventados.

Añadir una cuenta con el generador integrado (1.3.1):

![Añadir una cuenta con el generador de contraseñas](docs/screenshots/1.3.1/es-flujo-anadir.gif)

![Ficha de una cuenta con el enlace directo para cambiar la contraseña](docs/screenshots/1.3.0/es-detalle-enlace.png)
![Historial de contraseñas de una cuenta](docs/screenshots/1.3.0/es-historial.png)
![Salud de contraseñas](docs/screenshots/1.3.0/es-salud.png)
![Panel de inicio](docs/screenshots/1.3.0/es-panel.png)
![Lista de contraseñas agrupada por carpetas](docs/screenshots/1.3.0/es-lista.png)
![Generador de contraseñas flotante](docs/screenshots/1.3.0/es-generador.png)

## Funcionalidades

- Boveda cifrada solo local (AES-256-GCM)
- Tipos de entrada (2.0): contraseñas, API keys y notas seguras
- Carpetas anidadas sin límite de niveles (`Trabajo/Cliente/Producción`), con arrastrar y soltar
- Campos personalizados (texto, enlace u oculto), etiquetas, fecha de caducidad con aviso, entradas fijadas y recientes
- Adjuntos cifrados dentro de la bóveda (códigos de recuperación, documentos), hasta 5 MB por archivo y 25 MB en total
- Copiar una carpeta como bloque `.env` (pide la contraseña maestra, portapapeles protegido) o guardarla como archivo `.env`
- Plantillas para crear entradas con los mismos campos
- Búsqueda en campos personalizados, etiquetas y rutas de carpeta; lista compacta
- Combobox para carpetas y etiquetas: elegir, buscar o crear
- Deteccion de similitud y reutilizacion de contrasenas
- Analisis y puntuacion de salud de contrasenas
- Historial de versiones por contrasena
- Busqueda y filtros avanzados
- Portapapeles seguro con auto-limpieza y limpieza de historial (Windows en modo best effort)
- Importacion/exportacion cifrada en modo offline
- Auto-actualizaciones via GitHub Releases
- Onboarding interactivo y modo demo
- Interfaz ES / EN

## Por que KeyPing

La mayoria de gestores de contrasenas se centran en almacenamiento y autocompletado.

KeyPing se centra en higiene de contrasenas:

- detectar contrasenas debiles
- identificar credenciales reutilizadas
- destacar patrones de riesgo
- mejorar la seguridad del vault con el tiempo

Todo manteniendo los datos en local y offline.

## Seguridad

### Cifrado local

La boveda se cifra en disco con AES-256-GCM.

### Sin dependencia de nube

No requiere sincronizacion cloud obligatoria, ni almacenamiento externo de secretos, ni cuenta.

### Derivacion de la clave (Argon2id)

Desde la 2.1 la clave de la bóveda se deriva con Argon2id (64 MiB de memoria, 2 pasadas, sal aleatoria de 32 bytes; los parámetros van en `kp-auth.json`), que encarece muchísimo probar contraseñas con tarjetas gráficas o hardware dedicado frente a PBKDF2. Las bóvedas de versiones anteriores (PBKDF2-HMAC-SHA512 con `600000` iteraciones, o el archivo de clave heredado con `120000`) se siguen abriendo y pasan a Argon2id tras el primer desbloqueo correcto, en dos fases para que una migración interrumpida se complete en el siguiente. Una bóveda migrada ya no se abre con KeyPing 2.0 o anterior. En equipos rápidos KeyPing sube la memoria de las bóvedas nuevas (en pasos de 32 MiB, hasta 256 MiB) mientras el desbloqueo siga tardando alrededor de un segundo. Los archivos exportados (`.kpenc`) también usan Argon2id desde la 2.1 (formato `keyping-export-v4`, 64 MiB fijos para que los abra el móvil); la 2.0 y anteriores los rechazan por el nombre del formato, y la 2.1 sigue importando los v2 y v3. En Android, el desbloqueo con huella es opcional y viene apagado: la clave de la bóveda se guarda cifrada con una clave del Android Keystore que solo funciona justo después de una comprobación biométrica fuerte y que queda invalidada si se registra una huella nueva.

### Auto-limpieza del portapapeles

Los secretos copiados se limpian tras el timeout solo si el contenido actual sigue coincidiendo con el secreto copiado. Tambien se limpian al momento cuando se bloquea la boveda.

### Proteccion frente a fuerza bruta

El bloqueo maestro aplica retardos progresivos tras intentos fallidos de desbloqueo. El contador lo guarda el proceso principal y se mantiene al reiniciar la app (maximo una hora).

### Enlaces seguros

Los enlaces de inicio de sesion y de cambio de contrasena solo admiten `http` y `https`. Se rechazan otros esquemas (`javascript:`, `file:`, `data:`...), rutas locales y enlaces con credenciales incrustadas, y siempre se abren en el navegador del sistema.

### Adjuntos

Los adjuntos se guardan dentro del archivo cifrado de la bóveda, nunca como archivos sueltos en disco. Límites: 5 MB por archivo y 25 MB por bóveda. Los campos ocultos y las API keys no llegan a las listas de la interfaz: cada valor se lee cuando se pide y las copias pasan por el portapapeles protegido.

### Checks de integridad de boveda

La app valida estructura de boveda, detecta anomalias/corrupcion de timestamps y avisa si una entrada apunta a un adjunto cuyo contenido falta.

### Pasar a la 2.0 y volver atrás

La primera vez que la 2.0 abre una bóveda 1.x guarda una copia en `keyping-vault.kp.bak-1` antes de migrarla. Una 1.3.1 todavía abre una bóveda 2.0, pero si la guarda pierde los adjuntos, las carpetas explícitas y las plantillas (los campos de las entradas se conservan). La 2.0 avisa de los adjuntos perdidos en el check de integridad. Las exportaciones usan el formato `.kpenc` v3 solo si la bóveda usa funciones de la 2.0; si no, siguen en v2 y la 1.3.1 puede importarlas. La autoactualización nunca baja de versión.

## Instalacion

Descarga binarios desde GitHub Releases:

- Releases: https://github.com/Zulaa9/KeyPing/releases
- Windows: instalador `.exe` (NSIS)
- Linux: `AppImage`
- Android: `.apk` (firmado, Android 7 o superior)

Por ahora no hay versión para macOS.

Web con enlaces de descarga y cómo verificarlos: https://keyping.zula.dev

## App móvil (Android)

En `keyping-ui/mobile` está la app móvil, diseñada para el teléfono (Angular + Capacitor). Comparte la bóveda y la exportación con el escritorio (`keyping-ui/core`), así que el mismo archivo `.kpenc` pasa las contraseñas del ordenador al móvil y al revés. En un ordenador nuevo, la primera pantalla ofrece **Importar una bóveda existente**: eliges el `.kpenc` y su contraseña maestra, y la bóveda del escritorio se crea con esa misma contraseña y todas las entradas. No tiene permiso de internet, bloquea las capturas de pantalla y se bloquea al pasar a segundo plano.

Disponible desde la 1.3.1 como APK firmado (`KeyPing-<versión>.apk`) en GitHub Releases y en https://keyping.zula.dev, con su línea en `SHA256SUMS.txt`. Desde la 2.0 muestra API keys, notas, campos personalizados y adjuntos (solo consulta); los campos, etiquetas y adjuntos se editan en el escritorio. No se actualiza sola: instala el APK nuevo encima del anterior. Todavía no está en Google Play. Detalles: [keyping-ui/docs/MOVIL.md](keyping-ui/docs/MOVIL.md).

## Integridad de releases

Cada release incluye `SHA256SUMS.txt` con el SHA-256 de cada instalador. Comprueba la descarga antes de instalar:

```bash
sha256sum -c --ignore-missing SHA256SUMS.txt
```

En Windows (PowerShell), compara el resultado con la línea de `SHA256SUMS.txt`:

```powershell
Get-FileHash .\KeyPing-Setup-<versión>.exe -Algorithm SHA256
```

### Actualizaciones automáticas firmadas

Desde la 1.3.0 los metadatos de actualización (`latest.yml`, `latest-linux.yml`) van firmados con una clave Ed25519 cuya parte pública está dentro de la app. KeyPing se niega a descargar o instalar una actualización cuya versión, nombres de archivo, tamaños o sumas SHA-512 no estén cubiertos por una firma válida, de modo que un archivo manipulado en una release no puede instalarse automáticamente. Para quien publica: [docs/RELEASE.md](docs/RELEASE.md).

### Firmas GPG (releases antiguas)

Las releases v1.0.0 a v1.0.2 incluyen además `SHA256SUMS.txt.asc`, firmado con la clave GPG `D70937B0AD7411A9E6A66337A5F10A1A37AAEBE9`. Las releases posteriores no llevan firma GPG; usa las sumas de arriba y, para las actualizaciones automáticas, la verificación Ed25519 integrada.

## Arquitectura

- **Frontend**: Angular (componentes standalone)
- **Runtime de escritorio**: Electron
- **Puente IPC**: preload seguro (`contextIsolation` activado)
- **Boveda**: archivo local cifrado gestionado por el proceso principal de Electron

Resumen de flujo:

1. La UI solicita acciones a traves del IPC del preload.
2. El proceso principal valida y ejecuta operaciones seguras.
3. El modulo de boveda cifra/descifra almacenamiento local.
4. La UI recibe metadatos saneados y estado de operacion.

## Desarrollo

Requisitos:

- Node.js 20+
- npm 10+

Ejecucion local:

```bash
cd keyping-ui
npm install
npm run dev
```

Comandos utiles:

- `npm run build` -> build de produccion + empaquetado (Windows)
- `npm run build:linux` -> build de produccion + empaquetado AppImage (Linux)
- `npm run test` -> tests de Angular
- `npm run test:electron` -> tests unitarios de Electron
- `npm run test:core` -> tests del núcleo compartido y compatibilidad del `.kpenc`
- `npm run test:mobile-e2e` -> pruebas de extremo a extremo de la app móvil (simulador en navegador)
- `npm run android:apk` -> APK de depuración de Android (se instala como la app aparte «KeyPing pruebas»; requiere Android SDK y JDK 21)
- `npm run android:release` -> APK de Android firmado en `dist/build/` (necesita tu clave de subida en las variables `KEYPING_ANDROID_*`)

## Roadmap

- Integraciones opcionales de breach-check (con enfoque de privacidad)
- Mayor cobertura de tests automaticos en IPC/boveda
- Mejor UX de resolucion de conflictos en importacion
- Pipeline de firma y notarizacion en macOS
- Modo portable opcional
- Mas mejoras de accesibilidad y navegacion por teclado

## Contribuir

Se aceptan issues y PRs.

Para reportar bugs, incluye:

- SO y version
- Version de KeyPing
- Pasos de reproduccion
- Comportamiento esperado vs actual

## Licencia

MIT. Consulta [LICENSE](./LICENSE).

## Terceros Y Marcas

- Avisos de terceros: [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
- Aviso de marca y branding: [TRADEMARK.md](./TRADEMARK.md)

## Autor

Unax Zulaika Fuente

- GitHub: https://github.com/Zulaa9
- Proyecto: https://github.com/Zulaa9/KeyPing
