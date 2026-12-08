# Publicar una versión de KeyPing con actualizaciones firmadas

Desde la 1.3.0, KeyPing solo acepta una actualización automática si su `latest.yml` (Windows) o
`latest-linux.yml` (Linux) lleva una firma Ed25519 válida de una de las claves de
`keyping-ui/electron/updates/update-public-keys.ts`. La firma cubre la versión y, de cada
instalador, el nombre, el tamaño y el SHA-512. Si falta o no cuadra, la app no descarga nada y
muestra «La actualización no tiene una firma válida de KeyPing».

La clave privada **nunca** va a GitHub (ni al repositorio, ni a Secrets, ni a Actions).

## Una sola vez: crear la clave

En tu equipo, dentro de `keyping-ui`:

```bash
npm run update:keygen
```

- Pide una frase de paso (mínimo 12 caracteres) y guarda la clave privada cifrada en
  `~/.keyping-signing/update-ed25519.pem` (en Windows, `C:\Users\<tú>\.keyping-signing\`).
  Otra ruta: variable `KEYPING_UPDATE_KEY`.
- Añade la clave pública a `electron/updates/update-public-keys.ts`. Haz commit de ese archivo.
- **Copia de seguridad**: guarda el `.pem` y la frase en dos sitios distintos fuera del equipo
  (por ejemplo, un USB cifrado y tu gestor de contraseñas). Si la pierdes, las versiones
  instaladas ya no aceptarán actualizaciones y habrá que reinstalar a mano.

Si `update-public-keys.ts` está vacío, `electron-builder` se niega a empaquetar.
Para una compilación de pruebas: `KEYPING_ALLOW_NO_UPDATE_KEY=1` (esa build nunca se actualizará).

## En cada versión

1. Sube la versión en `keyping-ui/package.json` y `package-lock.json`, commit, tag `vX.Y.Z`.
2. **Windows** (en tu equipo): `npm run build`. Después firma el yml junto al instalador:
   ```powershell
   npm run update:sign -- dist/build/latest.yml
   ```
   El script comprueba antes que `KeyPing-Setup-X.Y.Z.exe` de `dist/build` coincide en tamaño y
   SHA-512 con el yml. Sube a la release el `.exe`, el `.exe.blockmap`, el `latest.yml` **firmado**,
   `SHA256SUMS.txt` (y `SHA256SUMS.txt.asc` solo si firmas con GPG; desde la 1.1.0 las releases salen sin él).
3. **Linux** (Actions, al empujar el tag): el workflow sube el AppImage a la release, pero el
   `latest-linux.yml` lo deja como artefacto del workflow (`latest-linux-unsigned`), porque no
   puede firmarlo. En tu equipo:
   ```bash
   mkdir rel && cd rel
   RUN=$(gh run list --repo Zulaa9/KeyPing --workflow release-linux.yml --limit 1 --json databaseId -q '.[0].databaseId')
   gh run download "$RUN" --repo Zulaa9/KeyPing --name latest-linux-unsigned
   gh release download vX.Y.Z --repo Zulaa9/KeyPing --pattern 'KeyPing-*.AppImage'
   cd ../keyping-ui && npm run update:sign -- ../rel/latest-linux.yml
   gh release upload vX.Y.Z ../rel/latest-linux.yml --repo Zulaa9/KeyPing --clobber
   ```
   La firma solo se hace si el AppImage descargado coincide con el yml.
4. **Android** (en tu equipo): con las cuatro variables `KEYPING_ANDROID_*` definidas, `npm run android:release`.
   El script se niega a entregar el APK si no va firmado con el certificado de subida de siempre
   (`d0ab38d4…05bffa0b`, el publicado en `keyping-ui/docs/MOVIL.md`): con otro, Android no lo instala encima de
   la versión anterior y quien actualiza tendría que desinstalar y perder los datos del teléfono. Para rotar la
   clave a propósito, `KEYPING_ANDROID_CERT_SHA256=<nueva huella>`. Sube `KeyPing-X.Y.Z.apk` y regenera
   `SHA256SUMS.txt`.
5. Comprueba lo publicado: descarga los dos yml de la release y
   `npm run update:verify -- latest.yml latest-linux.yml` → debe decir `OK` en ambos.

Mientras el yml no esté subido firmado, las instalaciones 1.3.0+ simplemente no ven la
actualización como instalable (muestran el aviso de firma); no hay riesgo.

## Rotar la clave

1. Con `KEYPING_UPDATE_KEY` apuntando a una ruta nueva, `npm run update:keygen`: se añade la
   clave nueva junto a la antigua.
2. Publica una versión firmada con la clave **antigua** (todas las instalaciones la aceptan y
   reciben la nueva clave pública).
3. A partir de ahí firma con la nueva y, una o dos versiones después, quita la antigua de
   `update-public-keys.ts`.

Si la clave privada se filtra: publica cuanto antes una versión firmada con ella que solo
confíe en una clave nueva, y avisa en el README de la release.

## Firma Authenticode del instalador de Windows (opcional)

No hay certificado de firma de código en el proyecto, así que el `.exe` sale sin firmar y SmartScreen avisa.
Si algún día lo hay, no hace falta tocar nada del repositorio: electron-builder firma solo cuando encuentra
`CSC_LINK` (ruta o base64 del `.pfx`) y `CSC_KEY_PASSWORD` en el entorno de `npm run build`. Compruébalo antes
de subirlo:

```powershell
(Get-AuthenticodeSignature dist\build\KeyPing-Setup-X.Y.Z.exe).Status   # debe decir Valid
```

Firma el instalador **antes** de `npm run update:sign`: firmar cambia el archivo y su SHA-512. La versión de
Microsoft Store (`npm run dist:store`) la firma la propia tienda y no muestra el aviso.

## Avisos para las notas de la 2.1

- La bóveda pasa a Argon2id en el primer desbloqueo. Después **no se abre con KeyPing 2.0 o anterior**; esas
  versiones dirán que la contraseña es incorrecta (desde la 2.1 el mensaje es «actualiza KeyPing»).
- Las exportaciones con contraseña son `keyping-export-v4` (Argon2id). KeyPing 2.0 y anteriores las rechazan
  por el nombre del formato; la 2.1 sigue importando las v2 y v3.
- Android: mínimo Android 10. El APK de la 2.x no se instala encima de la 1.3.1 (clave de firma distinta):
  exportar, desinstalar, instalar e importar.

## Límites

- Las instalaciones 1.2.1 o anteriores no comprueban firmas: la 1.3.0 les llega como hasta ahora.
- La firma protege la actualización automática. Quien descargue el instalador a mano debe seguir
  comprobando `SHA256SUMS.txt`.
- El instalador de Windows sigue sin firma Authenticode (SmartScreen avisará).
