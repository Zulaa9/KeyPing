package dev.zula.keyping;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Desbloqueo con huella (o cara, si el teléfono la considera biometría fuerte). Opcional y apagado por defecto.
 *
 * Al activarlo, la clave de la sesión de la bóveda se cifra con una clave AES-256-GCM del Android Keystore que:
 *   - no se puede extraer del teléfono,
 *   - solo funciona justo después de una autenticación biométrica fuerte (cada uso, sin periodo de gracia),
 *   - queda invalidada para siempre si se registra una huella nueva en el teléfono.
 * El resultado se guarda en las preferencias privadas de la app. Sin la huella ese dato no se puede descifrar,
 * ni siquiera con acceso al almacenamiento de la app.
 *
 * La contraseña maestra sigue siendo la única forma de abrir la bóveda en otro dispositivo, tras registrar una
 * huella nueva o tras cambiar la contraseña.
 */
final class BiometricVault {

    interface Result {
        /** secret: el dato descifrado al desbloquear; "" al activar; null si se canceló o falló. */
        void done(String secret);
    }

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "keyping-biometric-v1";
    private static final String AES_GCM = "AES/GCM/NoPadding";
    private static final int TAG_BITS = 128;
    private static final String PREFS = "keyping-biometric";
    private static final String PREF_BLOB = "blob";
    private static final String PREF_IV = "iv";
    private static final int MAX_SECRET = 4096;

    private final Context context;
    private CancellationSignal pending;

    BiometricVault(Context context) {
        this.context = context;
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Hay sensor de biometría fuerte y al menos una huella registrada. */
    boolean available() {
        try {
            BiometricManager bm = context.getSystemService(BiometricManager.class);
            if (bm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
            }
            return legacyCanAuthenticate(bm);
        } catch (Exception e) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean legacyCanAuthenticate(BiometricManager bm) {
        return bm.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
    }

    boolean enabled() {
        SharedPreferences p = prefs();
        if (!p.contains(PREF_BLOB) || !p.contains(PREF_IV)) return false;
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            return ks.containsAlias(KEY_ALIAS);
        } catch (Exception e) {
            return false;
        }
    }

    void disable() {
        cancelPending();
        prefs().edit().clear().commit();
        try {
            KeyStore ks = KeyStore.getInstance(KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
        } catch (Exception ignored) {
            // Sin el dato guardado la clave ya no sirve para nada.
        }
    }

    private SecretKey newKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);
        KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // 0 segundos: cada operación exige su propia autenticación. Solo biometría fuerte (no el PIN).
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        } else {
            legacyAuthPerUse(spec);
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        gen.init(spec.build());
        return gen.generateKey();
    }

    @SuppressWarnings("deprecation")
    private static void legacyAuthPerUse(KeyGenParameterSpec.Builder spec) {
        spec.setUserAuthenticationValidityDurationSeconds(-1);
    }

    private SecretKey existingKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        return (SecretKey) ks.getKey(KEY_ALIAS, null);
    }

    /** Pide la huella y guarda `secret` cifrado. */
    void enable(Activity activity, String secret, String title, String cancel, Result result) {
        if (secret == null || secret.isEmpty() || secret.length() > MAX_SECRET || !available()) {
            result.done(null);
            return;
        }
        final byte[] plain = secret.getBytes(StandardCharsets.UTF_8);
        try {
            prefs().edit().clear().commit();
            Cipher cipher = Cipher.getInstance(AES_GCM);
            cipher.init(Cipher.ENCRYPT_MODE, newKey());
            prompt(activity, cipher, title, cancel, authed -> {
                try {
                    if (authed == null) {
                        disable();
                        result.done(null);
                        return;
                    }
                    byte[] ct = authed.doFinal(plain);
                    prefs().edit()
                        .putString(PREF_BLOB, Base64.encodeToString(ct, Base64.NO_WRAP))
                        .putString(PREF_IV, Base64.encodeToString(authed.getIV(), Base64.NO_WRAP))
                        .apply();
                    result.done("");
                } catch (Exception e) {
                    disable();
                    result.done(null);
                } finally {
                    Arrays.fill(plain, (byte) 0);
                }
            });
        } catch (Exception e) {
            Arrays.fill(plain, (byte) 0);
            disable();
            result.done(null);
        }
    }

    /** Pide la huella y entrega el secreto guardado. */
    void unlock(Activity activity, String title, String cancel, Result result) {
        if (!enabled()) {
            result.done(null);
            return;
        }
        try {
            SharedPreferences p = prefs();
            final byte[] ct = Base64.decode(p.getString(PREF_BLOB, ""), Base64.NO_WRAP);
            byte[] iv = Base64.decode(p.getString(PREF_IV, ""), Base64.NO_WRAP);
            SecretKey key = existingKey();
            if (key == null) throw new IllegalStateException("no-key");
            Cipher cipher = Cipher.getInstance(AES_GCM);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
            prompt(activity, cipher, title, cancel, authed -> {
                if (authed == null) {
                    result.done(null);
                    return;
                }
                byte[] plain = null;
                try {
                    plain = authed.doFinal(ct);
                    result.done(new String(plain, StandardCharsets.UTF_8));
                } catch (Exception e) {
                    // Dato manipulado o clave que ya no corresponde: no hay nada que recuperar.
                    disable();
                    result.done(null);
                } finally {
                    if (plain != null) Arrays.fill(plain, (byte) 0);
                }
            });
        } catch (KeyPermanentlyInvalidatedException e) {
            // Se registró una huella nueva: lo guardado se descarta y hay que usar la contraseña maestra.
            disable();
            result.done(null);
        } catch (Exception e) {
            disable();
            result.done(null);
        }
    }

    private interface Authed {
        void done(Cipher cipher);
    }

    void cancelPending() {
        CancellationSignal signal = pending;
        pending = null;
        if (signal != null) {
            try {
                signal.cancel();
            } catch (Exception ignored) {
                // Ya había terminado.
            }
        }
    }

    private void prompt(Activity activity, Cipher cipher, String title, String cancel, Authed next) {
        if (activity == null || activity.isFinishing()) {
            next.done(null);
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                cancelPending();
                final boolean[] finished = { false };
                BiometricPrompt.Builder builder = new BiometricPrompt.Builder(activity)
                    .setTitle(title == null || title.isEmpty() ? "KeyPing" : title)
                    .setNegativeButton(cancel == null || cancel.isEmpty() ? "Cancel" : cancel, activity.getMainExecutor(), (dialog, which) -> {
                        if (!finished[0]) {
                            finished[0] = true;
                            next.done(null);
                        }
                    });
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG);
                }
                final CancellationSignal signal = new CancellationSignal();
                pending = signal;
                builder.build().authenticate(new BiometricPrompt.CryptoObject(cipher), signal, activity.getMainExecutor(),
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult res) {
                            if (finished[0]) return;
                            finished[0] = true;
                            if (pending == signal) pending = null;
                            BiometricPrompt.CryptoObject obj = res.getCryptoObject();
                            next.done(obj == null ? null : obj.getCipher());
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence message) {
                            if (finished[0]) return;
                            finished[0] = true;
                            if (pending == signal) pending = null;
                            next.done(null);
                        }
                    });
            } catch (Exception e) {
                next.done(null);
            }
        });
    }
}
