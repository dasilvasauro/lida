package io.github.dasilvasauro.lida;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * Reconhecimento de voz nativo do celular (Android SpeechRecognizer) para criação rápida de tarefas.
 */
@CapacitorPlugin(
    name = "LidaSpeech",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class LidaSpeechPlugin extends Plugin {

    private SpeechRecognizer recognizer;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
        ret.put("granted", ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
        } else {
            requestPermissionForAlias("audio", call, "audioPermCallback");
        }
    }

    @PermissionCallback
    private void audioPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("audio") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("audio", call, "startAfterPerm");
            return;
        }
        String lang = call.getString("lang", "pt-BR");
        beginRecognition(lang, call);
    }

    @PermissionCallback
    private void startAfterPerm(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) {
            beginRecognition(call.getString("lang", "pt-BR"), call);
        } else {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "permission");
            call.resolve(ret);
        }
    }

    private void beginRecognition(String lang, PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (recognizer != null) {
                    recognizer.destroy();
                    recognizer = null;
                }
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) { notifyListeners("speechReady", new JSObject()); }
                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {
                        JSObject o = new JSObject();
                        o.put("rms", rmsdB);
                        notifyListeners("speechRms", o);
                    }
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() { notifyListeners("speechEnd", new JSObject()); }
                    @Override public void onError(int error) {
                        JSObject o = new JSObject();
                        o.put("code", error);
                        o.put("message", errorText(error));
                        notifyListeners("speechError", o);
                    }
                    @Override public void onResults(Bundle results) {
                        ArrayList<String> list = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        JSObject o = new JSObject();
                        o.put("text", list != null && !list.isEmpty() ? list.get(0) : "");
                        notifyListeners("speechResult", o);
                    }
                    @Override public void onPartialResults(Bundle partialResults) {
                        ArrayList<String> list = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        JSObject o = new JSObject();
                        o.put("text", list != null && !list.isEmpty() ? list.get(0) : "");
                        notifyListeners("speechPartial", o);
                    }
                    @Override public void onEvent(int eventType, Bundle params) {}
                });
                Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
                intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                recognizer.startListening(intent);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("reason", e.getMessage());
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                try {
                    if (recognizer != null) recognizer.stopListening();
                } catch (Exception ignored) {}
            });
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (recognizer != null) {
            try {
                recognizer.destroy();
            } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    private static String errorText(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_AUDIO: return "Erro no áudio do microfone";
            case SpeechRecognizer.ERROR_NO_MATCH: return "Não entendi o que foi dito";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "Tempo de fala esgotado";
            case SpeechRecognizer.ERROR_NETWORK: return "Verifique a conexão para reconhecimento de voz";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "Permissão de microfone necessária";
            default: return "Erro ao reconhecer voz";
        }
    }
}
