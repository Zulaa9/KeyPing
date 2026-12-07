package dev.zula.keyping;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.content.SharedPreferences;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

/**
 * Servicios nativos de KeyPing para Android. Sin red: solo almacenamiento privado, portapapeles,
 * abrir enlaces http(s) en el navegador del sistema y entregar archivos de exportación.
 */
@CapacitorPlugin(name = "KeypingNative")
public class KeypingNativePlugin extends Plugin {

    private static final String DATA_DIR = "keyping";
    private static final String EXPORT_DIR = "exports";
    private static final String CLIP_LABEL = "KeyPing";
    // Solo los archivos que usa la app (kp-auth.json, keyping-vault.kp, ...): nada de rutas.
    private static final Pattern SAFE_NAME = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");
    private static final Pattern SAFE_EXPORT = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\.(kpenc|keyping)$");

    private static final String PREFS = "keyping-native";
    private static final String PREF_CLIP_PENDING = "clipPending";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable pendingClear;
    private DeviceSeal seal;
    private BiometricVault biometric;
    private String pendingSaveData;

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /**
     * Al arrancar: si la app se cerró (o el sistema la mató) con un secreto todavía en el portapapeles, la
     * limpieza programada murió con el proceso; se hace ahora. También se borra la última exportación que
     * quedó en caché para compartir.
     */
    @Override
    public void load() {
        super.load();
        try {
            if (prefs().getBoolean(PREF_CLIP_PENDING, false)) clearIfOwned();
        } catch (Exception ignored) {
            // Sin acceso al portapapeles en este momento: se reintenta en la próxima copia o arranque.
        }
        clearExportCache();
        sealExistingFiles();
    }

    // ---------------- Desbloqueo con huella ----------------

    private synchronized BiometricVault biometric() {
        if (biometric == null) biometric = new BiometricVault(getContext().getApplicationContext());
        return biometric;
    }

    @PluginMethod
    public void biometricStatus(PluginCall call) {
        JSObject res = new JSObject();
        boolean available = biometric().available();
        res.put("available", available);
        res.put("enabled", available && biometric().enabled());
        call.resolve(res);
    }

    @PluginMethod
    public void biometricEnable(PluginCall call) {
        biometric().enable(getActivity(), call.getString("secret"), call.getString("title"), call.getString("cancel"), secret -> {
            JSObject res = new JSObject();
            res.put("ok", secret != null);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void biometricUnlock(PluginCall call) {
        biometric().unlock(getActivity(), call.getString("title"), call.getString("cancel"), secret -> {
            JSObject res = new JSObject();
            res.put("ok", secret != null);
            if (secret != null) res.put("secret", secret);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void biometricDisable(PluginCall call) {
        biometric().disable();
        call.resolve();
    }

    private void clearExportCache() {
        try {
            File[] old = new File(getContext().getCacheDir(), EXPORT_DIR).listFiles();
            if (old != null) for (File f : old) f.delete();
        } catch (Exception ignored) {
            // Nada que borrar.
        }
    }

    /**
     * Reloj que no se puede cambiar desde los ajustes del teléfono: milisegundos desde el arranque (cuenta
     * también el tiempo en reposo) y número de arranques. Lo usa el retardo por intentos fallidos, que con la
     * hora del sistema se saltaba adelantando el reloj.
     */
    @PluginMethod
    public void monotonicClock(PluginCall call) {
        int boot = 0;
        try {
            boot = Settings.Global.getInt(getContext().getContentResolver(), Settings.Global.BOOT_COUNT, 0);
        } catch (Exception ignored) {
            // Sin contador de arranques.
        }
        // Sin contador no se puede distinguir un arranque de otro: tras reiniciar, la espera guardada parecería
        // enorme. La app usa entonces solo la hora del sistema, como antes.
        if (boot <= 0) {
            call.reject("no-boot-count");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("elapsed", SystemClock.elapsedRealtime());
        ret.put("boot", boot);
        call.resolve(ret);
    }

    // ---------------- Almacenamiento privado (Context.getFilesDir()/keyping) ----------------

    private File dataFile(String name) throws IOException {
        if (name == null || !SAFE_NAME.matcher(name).matches()) throw new IOException("invalid-name");
        // La clave del dispositivo es solo del sello: la app web no la lee ni la escribe.
        if (DeviceSeal.WRAPPED_KEY_FILE.equals(name) || name.endsWith(".tmp")) throw new IOException("invalid-name");
        return new File(dataDir(), name);
    }

    private File dataDir() throws IOException {
        File dir = new File(getContext().getFilesDir(), DATA_DIR);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("mkdir-failed");
        return dir;
    }

    private synchronized DeviceSeal seal() throws IOException {
        if (seal == null) seal = new DeviceSeal(getContext(), dataDir());
        return seal;
    }

    /**
     * Los archivos que dejó una versión anterior (sin sello) se sellan al arrancar. Si alguno falla se queda
     * como estaba: se sigue pudiendo leer y se sellará la próxima vez que la app lo escriba.
     */
    private void sealExistingFiles() {
        try {
            File[] files = dataDir().listFiles();
            if (files == null) return;
            for (File f : files) {
                String name = f.getName();
                if (!f.isFile() || DeviceSeal.WRAPPED_KEY_FILE.equals(name) || !SAFE_NAME.matcher(name).matches()) continue;
                if (name.endsWith(".tmp")) { f.delete(); continue; } // resto de una escritura interrumpida
                try {
                    // Solo la cabecera: no se lee entera una bóveda ya sellada en cada arranque.
                    byte[] head = new byte[8];
                    int n;
                    try (InputStream in = new FileInputStream(f)) { n = in.read(head); }
                    if (DeviceSeal.isSealed(n > 0 ? java.util.Arrays.copyOf(head, n) : new byte[0])) continue;
                    DeviceSeal.writeAtomic(f, seal().seal(name, DeviceSeal.readAll(f)));
                } catch (Exception ignored) {
                    // Se deja sin tocar.
                }
            }
        } catch (Exception ignored) {
            // Sin carpeta de datos todavía: nada que sellar.
        }
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        try {
            File f = dataFile(call.getString("name"));
            JSObject ret = new JSObject();
            if (!f.exists()) {
                ret.put("data", JSObject.NULL);
            } else {
                ret.put("data", new String(seal().open(f.getName(), DeviceSeal.readAll(f)), StandardCharsets.UTF_8));
            }
            call.resolve(ret);
        } catch (java.security.GeneralSecurityException e) {
            // El archivo existe pero no se puede abrir con la clave de este dispositivo. Nunca se contesta
            // «no hay datos»: la app ofrecería crear una bóveda nueva encima.
            call.reject("device-key-error");
        } catch (Exception e) {
            call.reject("read-error");
        }
    }

    /** Escritura atómica: temporal + fsync + rename (nunca deja la bóveda a medias). */
    @PluginMethod
    public void writeFile(PluginCall call) {
        try {
            File f = dataFile(call.getString("name"));
            String data = call.getString("data", "");
            DeviceSeal.writeAtomic(f, seal().seal(f.getName(), data.getBytes(StandardCharsets.UTF_8)));
            call.resolve();
        } catch (Exception e) {
            call.reject("write-error");
        }
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        try {
            File f = dataFile(call.getString("name"));
            if (f.exists() && !f.delete()) throw new IOException("delete-failed");
            call.resolve();
        } catch (Exception e) {
            call.reject("delete-error");
        }
    }

    // ---------------- Portapapeles sensible con autolimpieza ----------------

    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text", "");
        long ttl = Math.max(1000, Math.min(120000, call.getLong("ttlMs", 20000L)));
        ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = ClipData.newPlainText(CLIP_LABEL, text);
        // Android 13+: el sistema no muestra el contenido en la vista previa del portapapeles.
        PersistableBundle extras = new PersistableBundle();
        if (Build.VERSION.SDK_INT >= 33) {
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
        } else {
            extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
        }
        clip.getDescription().setExtras(extras);
        cm.setPrimaryClip(clip);
        prefs().edit().putBoolean(PREF_CLIP_PENDING, true).apply();
        if (pendingClear != null) handler.removeCallbacks(pendingClear);
        pendingClear = this::clearIfOwned;
        handler.postDelayed(pendingClear, ttl);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearClipboardIfOwned(PluginCall call) {
        if (pendingClear != null) {
            handler.removeCallbacks(pendingClear);
            clearIfOwned();
        }
        call.resolve();
    }

    private void clearIfOwned() {
        pendingClear = null;
        prefs().edit().putBoolean(PREF_CLIP_PENDING, false).apply();
        ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
        ClipDescription desc = cm.getPrimaryClipDescription();
        // Si el sistema no deja leer la descripción (app en segundo plano), se borra igualmente:
        // es preferible perder un texto ajeno copiado en esos segundos que dejar el secreto.
        if (desc != null && !CLIP_LABEL.contentEquals(desc.getLabel() == null ? "" : desc.getLabel())) return;
        if (Build.VERSION.SDK_INT >= 28) {
            cm.clearPrimaryClip();
        } else {
            cm.setPrimaryClip(ClipData.newPlainText("", ""));
        }
    }

    // ---------------- Enlaces ----------------

    /** Abre el enlace en el navegador del sistema. Solo http y https. */
    @PluginMethod
    public void openExternal(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Uri uri = Uri.parse(call.getString("url", ""));
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            if ((!scheme.equals("https") && !scheme.equals("http")) || uri.getHost() == null || uri.getUserInfo() != null) {
                ret.put("ok", false);
                call.resolve(ret);
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    // ---------------- Exportación: guardar con el selector del sistema o compartir ----------------

    @PluginMethod
    public void saveFile(PluginCall call) {
        String filename = call.getString("filename", "");
        if (!SAFE_EXPORT.matcher(filename).matches()) {
            call.reject("invalid-name");
            return;
        }
        pendingSaveData = call.getString("data", "");
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        startActivityForResult(call, intent, "onSaveResult");
    }

    @ActivityCallback
    private void onSaveResult(PluginCall call, ActivityResult result) {
        JSObject ret = new JSObject();
        String data = pendingSaveData;
        pendingSaveData = null;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null || data == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        try (OutputStream out = getContext().getContentResolver().openOutputStream(result.getData().getData(), "wt")) {
            if (out == null) throw new IOException("no-stream");
            out.write(data.getBytes(StandardCharsets.UTF_8));
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String filename = call.getString("filename", "");
        if (!SAFE_EXPORT.matcher(filename).matches()) {
            call.reject("invalid-name");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), EXPORT_DIR);
            // Solo un archivo compartido cada vez: los anteriores se borran.
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete();
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("mkdir-failed");
            File file = new File(dir, filename);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(call.getString("data", "").getBytes(StandardCharsets.UTF_8));
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/octet-stream");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, filename);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(chooser);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("share-error");
        }
    }

    // ---------------- Importación: abrir un archivo con el selector del sistema ----------------

    private static final int MAX_IMPORT_BYTES = 25 * 1024 * 1024;

    /** Lee el archivo elegido en Java y devuelve su texto: la WebView no pierde el resultado aunque
     * la actividad pase por segundo plano mientras el selector está abierto. */
    @PluginMethod
    public void pickFile(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        // .kpenc no tiene tipo MIME registrado: se acepta cualquiera y se valida el contenido.
        intent.setType("*/*");
        startActivityForResult(call, intent, "onPickResult");
    }

    @ActivityCallback
    private void onPickResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            ret.put("ok", false);
            call.resolve(ret);
            return;
        }
        Uri uri = result.getData().getData();
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("no-stream");
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[16384];
            int n;
            while ((n = in.read(chunk)) != -1) {
                buf.write(chunk, 0, n);
                if (buf.size() > MAX_IMPORT_BYTES) {
                    ret.put("ok", false);
                    ret.put("error", "too-large");
                    call.resolve(ret);
                    return;
                }
            }
            ret.put("ok", true);
            ret.put("name", displayName(uri));
            ret.put("data", new String(buf.toByteArray(), StandardCharsets.UTF_8));
        } catch (Exception e) {
            ret.put("ok", false);
            ret.put("error", "read-error");
        }
        call.resolve(ret);
    }

    private String displayName(Uri uri) {
        try (android.database.Cursor c = getContext().getContentResolver().query(uri,
                new String[] { android.provider.OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String name = c.getString(0);
                if (name != null) return name.length() > 128 ? name.substring(0, 128) : name;
            }
        } catch (Exception ignored) {
            // Sin nombre visible: no es necesario para importar.
        }
        return "";
    }

    // ---------------- Ciclo de vida ----------------

    @Override
    protected void handleOnDestroy() {
        // La actividad se cierra: la limpieza programada no llegaría a ejecutarse.
        if (pendingClear != null) {
            handler.removeCallbacks(pendingClear);
            try {
                clearIfOwned();
            } catch (Exception ignored) {
                // Queda marcada como pendiente y se limpia en el próximo arranque (load).
            }
        }
        clearExportCache();
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // La capa web bloquea la bóveda al recibirlo (además de visibilitychange).
        notifyListeners("paused", new JSObject());
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int n;
        while ((n = in.read(chunk)) != -1) buf.write(chunk, 0, n);
        return buf.toByteArray();
    }
}
