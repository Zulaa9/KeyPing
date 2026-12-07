package dev.zula.keyping;

import android.content.Context;
import android.os.Build;
import android.util.AttributeSet;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.ViewStructure;

import com.getcapacitor.CapacitorWebView;

/**
 * WebView de KeyPing. Todo lo que se escribe aquí puede ser un secreto (contraseñas visibles, API keys,
 * notas, la contraseña maestra), así que:
 *  - se pide al teclado que no aprenda ni sincronice lo tecleado (IME_FLAG_NO_PERSONALIZED_LEARNING) y que
 *    no ofrezca sugerencias ni lo pase a pantalla completa de extracción;
 *  - no se entrega la estructura de la página al servicio de autorrelleno del sistema, que podría ofrecer
 *    guardar la contraseña maestra en la cuenta de Google o en otro gestor.
 */
public class KeypingWebView extends CapacitorWebView {

    public KeypingWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        InputConnection connection = super.onCreateInputConnection(outAttrs);
        if (outAttrs != null) {
            outAttrs.imeOptions |= EditorInfo.IME_FLAG_NO_EXTRACT_UI;
            if (Build.VERSION.SDK_INT >= 26) outAttrs.imeOptions |= EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING;
            // Sin sugerencias ni corrección en campos de texto (los numéricos y demás se dejan como están).
            if ((outAttrs.inputType & EditorInfo.TYPE_MASK_CLASS) == EditorInfo.TYPE_CLASS_TEXT) {
                outAttrs.inputType |= EditorInfo.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
                outAttrs.inputType &= ~EditorInfo.TYPE_TEXT_FLAG_AUTO_CORRECT;
            }
        }
        return connection;
    }

    @Override
    public void onProvideAutofillVirtualStructure(ViewStructure structure, int flags) {
        // Nada: el servicio de autorrelleno no ve los campos de la app.
    }
}
