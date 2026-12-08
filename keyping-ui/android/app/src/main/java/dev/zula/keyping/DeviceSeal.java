package dev.zula.keyping;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Sello del dispositivo: todo lo que KeyPing guarda en su almacenamiento privado va cifrado, además, con una
 * clave que solo existe en este teléfono. La clave de datos (32 bytes aleatorios) se guarda envuelta por una
 * clave AES-256-GCM del Android Keystore, que no se puede extraer (hardware seguro cuando el teléfono lo tiene).
 * Una copia de los archivos de la app sacada del teléfono no sirve para probar contraseñas maestras en otro
 * equipo: falta la clave del Keystore.
 *
 * No sustituye a la contraseña maestra: la bóveda sigue cifrada con la clave derivada de ella, por dentro.
 * Para llevar los datos a otro dispositivo se usa la exportación, que no depende de este sello.
 */
final class DeviceSeal {

    static final String WRAPPED_KEY_FILE = "kp-device.key";

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "keyping-device-v1";
    private static final String AES_GCM = "AES/GCM/NoPadding";
    private static final int IV_LEN = 12;
    private static final int TAG_BITS = 128;
    private static final int KEY_LEN = 32;
    // Cabeceras con bytes que no aparecen en los archivos de texto anteriores (JSON o base64).
    private static final byte[] MAGIC_SEALED = { 0x00, 'K', 'P', 'S', 0x01 };
    private static final byte[] MAGIC_WRAPPED = { 0x00, 'K', 'P', 'W', 0x01 };

    private final Context context;
    private final File dir;
    private final SecureRandom random = new SecureRandom();
    private byte[] dataKey;

    DeviceSeal(Context context, File dir) {
        this.context = context;
        this.dir = dir;
    }

    static boolean isSealed(byte[] content) {
        return startsWith(content, MAGIC_SEALED);
    }

    /** Cifra el contenido de un archivo. El nombre va autenticado: un archivo no se puede hacer pasar por otro. */
    synchronized byte[] seal(String name, byte[] plain) throws GeneralSecurityException, IOException {
        byte[] iv = new byte[IV_LEN];
        random.nextBytes(iv);
        Cipher cipher = Cipher.getInstance(AES_GCM);
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(dataKey(true), "AES"), new GCMParameterSpec(TAG_BITS, iv));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return concat(MAGIC_SEALED, iv, cipher.doFinal(plain));
    }

    /**
     * Devuelve el contenido en claro. Un archivo sin cabecera es de una versión anterior (sin sello) y se
     * devuelve tal cual. Lanza si el sello no verifica o falta la clave del dispositivo: quien llama no debe
     * tratarlo como «no hay datos».
     */
    synchronized byte[] open(String name, byte[] stored) throws GeneralSecurityException, IOException {
        if (!isSealed(stored)) return stored;
        int start = MAGIC_SEALED.length;
        if (stored.length < start + IV_LEN + TAG_BITS / 8) throw new GeneralSecurityException("sealed-too-short");
        Cipher cipher = Cipher.getInstance(AES_GCM);
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(dataKey(false), "AES"),
            new GCMParameterSpec(TAG_BITS, stored, start, IV_LEN));
        cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
        return cipher.doFinal(stored, start + IV_LEN, stored.length - start - IV_LEN);
    }

    // ---------------- Clave de datos ----------------

    private byte[] dataKey(boolean createIfMissing) throws GeneralSecurityException, IOException {
        if (dataKey != null) return dataKey;
        File file = new File(dir, WRAPPED_KEY_FILE);
        if (file.exists()) {
            byte[] wrapped = readAll(file);
            if (!startsWith(wrapped, MAGIC_WRAPPED) || wrapped.length < MAGIC_WRAPPED.length + IV_LEN + KEY_LEN) {
                throw new GeneralSecurityException("wrapped-key-invalid");
            }
            SecretKey master = keystoreKey(false);
            if (master == null) throw new GeneralSecurityException("keystore-key-missing");
            Cipher cipher = Cipher.getInstance(AES_GCM);
            int start = MAGIC_WRAPPED.length;
            cipher.init(Cipher.DECRYPT_MODE, master, new GCMParameterSpec(TAG_BITS, wrapped, start, IV_LEN));
            byte[] key = cipher.doFinal(wrapped, start + IV_LEN, wrapped.length - start - IV_LEN);
            if (key.length != KEY_LEN) throw new GeneralSecurityException("wrapped-key-invalid");
            dataKey = key;
            return dataKey;
        }
        // Sin clave envuelta: solo se crea una nueva al escribir. Si hubiera archivos sellados con una clave que
        // ya no está, generar otra no los recupera y abrirlos fallará con un error claro.
        if (!createIfMissing || sealedFilesExist()) throw new GeneralSecurityException("device-key-missing");
        byte[] key = new byte[KEY_LEN];
        random.nextBytes(key);
        byte[] wrapped;
        try {
            wrapped = wrap(key, keystoreKey(true));
        } catch (GeneralSecurityException | RuntimeException e) {
            // Una clave del Keystore que se generó pero no funciona (pasa en algunos chips StrongBox) todavía no
            // protege nada: se descarta y se crea otra en el entorno seguro normal.
            deleteKeystoreKey();
            wrapped = wrap(key, generate(false));
        }
        writeAtomic(file, wrapped);
        dataKey = key;
        return dataKey;
    }

    /** Hay datos sellados con una clave que ya no está: crear otra los daría por perdidos para siempre. */
    private boolean sealedFilesExist() {
        File[] files = dir.listFiles();
        if (files == null) return false;
        byte[] head = new byte[MAGIC_SEALED.length];
        for (File f : files) {
            if (!f.isFile() || WRAPPED_KEY_FILE.equals(f.getName())) continue;
            try (InputStream in = new FileInputStream(f)) {
                if (in.read(head) == head.length && isSealed(head)) return true;
            } catch (IOException ignored) {
                // No se puede leer: no cuenta.
            }
        }
        return false;
    }

    private void deleteKeystoreKey() {
        try {
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            store.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // No existía.
        }
    }

    /** Envuelve la clave de datos y comprueba que el Keystore la devuelve igual. */
    private byte[] wrap(byte[] key, SecretKey master) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(AES_GCM);
        // El Keystore genera el IV (no admite uno elegido por la app con las opciones por defecto).
        cipher.init(Cipher.ENCRYPT_MODE, master);
        byte[] iv = cipher.getIV();
        if (iv == null || iv.length != IV_LEN) throw new GeneralSecurityException("keystore-iv");
        byte[] wrapped = concat(MAGIC_WRAPPED, iv, cipher.doFinal(key));
        // Comprobación antes de dar la clave por buena: si el Keystore no puede devolverla, mejor saberlo ahora
        // que después de haber sellado la bóveda con ella.
        Cipher check = Cipher.getInstance(AES_GCM);
        check.init(Cipher.DECRYPT_MODE, master, new GCMParameterSpec(TAG_BITS, iv));
        if (!Arrays.equals(check.doFinal(wrapped, MAGIC_WRAPPED.length + IV_LEN, wrapped.length - MAGIC_WRAPPED.length - IV_LEN), key)) {
            throw new GeneralSecurityException("keystore-roundtrip");
        }
        return wrapped;
    }

    private SecretKey keystoreKey(boolean createIfMissing) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        if (!createIfMissing) return null;
        // StrongBox (chip de seguridad dedicado) si el teléfono lo tiene; si no, o si falla, el entorno seguro
        // normal (TEE).
        if (Build.VERSION.SDK_INT >= 28 && context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)) {
            try {
                return generate(true);
            } catch (Exception e) {
                try { store.deleteEntry(KEY_ALIAS); } catch (Exception ignored) { /* no llegó a crearse */ }
            }
        }
        return generate(false);
    }

    private SecretKey generate(boolean strongBox) throws GeneralSecurityException {
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
            KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE);
        if (strongBox && Build.VERSION.SDK_INT >= 28) spec.setIsStrongBoxBacked(true);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(spec.build());
        return generator.generateKey();
    }

    // ---------------- Utilidades ----------------

    /** Temporal + fsync + rename: nunca deja un archivo a medias. */
    static void writeAtomic(File target, byte[] data) throws IOException {
        File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(data);
            out.getFD().sync();
        }
        if (!tmp.renameTo(target)) {
            tmp.delete();
            throw new IOException("rename-failed");
        }
    }

    static byte[] readAll(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream((int) Math.max(32, file.length()));
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static boolean startsWith(byte[] data, byte[] prefix) {
        if (data == null || data.length < prefix.length) return false;
        for (int i = 0; i < prefix.length; i++) if (data[i] != prefix[i]) return false;
        return true;
    }

    private static byte[] concat(byte[] a, byte[] b, byte[] c) {
        byte[] out = new byte[a.length + b.length + c.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        System.arraycopy(c, 0, out, a.length + b.length, c.length);
        return out;
    }
}
