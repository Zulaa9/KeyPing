package dev.zula.keyping;

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeypingNativePlugin.class);
        super.onCreate(savedInstanceState);
        // Todas las pantallas pueden mostrar secretos: se bloquean las capturas y la grabación de
        // pantalla, y la vista de apps recientes muestra la ventana en blanco.
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        // Android 12+: ninguna otra app puede dibujar ventanas superpuestas encima de KeyPing (tapjacking).
        // Necesita el permiso HIDE_OVERLAY_WINDOWS del manifiesto; si el sistema lo negara, la app arranca igual
        // (queda la protección de filterTouchesWhenObscured).
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                getWindow().setHideOverlayWindows(true);
            } catch (SecurityException ignored) {
                // Sin el permiso: se sigue sin esta protección.
            }
        }
        // El autorrelleno del sistema no participa: podría ofrecer guardar la contraseña maestra en otro gestor.
        if (Build.VERSION.SDK_INT >= 26) {
            getWindow().getDecorView().setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        if (bridge != null && bridge.getWebView() != null) {
            // Si otra ventana tapa la app, los toques no cuentan.
            bridge.getWebView().setFilterTouchesWhenObscured(true);
            // La app solo carga sus propios archivos empaquetados: sin acceso a file:// ni a content://.
            bridge.getWebView().getSettings().setAllowFileAccess(false);
            bridge.getWebView().getSettings().setAllowContentAccess(false);
            bridge.getWebView().getSettings().setSaveFormData(false);
        }
        // Atrás del sistema: cierra la pantalla de la app (historial de la WebView). En la pantalla
        // principal la app pasa a segundo plano (y se bloquea) en lugar de cerrarse.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView() != null && bridge.getWebView().canGoBack()) {
                    bridge.getWebView().goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }
}
