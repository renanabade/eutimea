package com.eutimea.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.core.view.ViewCompat;
import com.eutimea.app.widgets.EutimeaWidgetsPlugin;
import com.eutimea.app.widgets.Notifier;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        setIntent(asShareLink(getIntent()));
        registerPlugin(EutimeaWidgetsPlugin.class);
        super.onCreate(savedInstanceState);
        // Since Capacitor 8.3 SystemBars pads the decor view for system bars and the keyboard on
        // every Android version. Before Android 15 the window already fits the system bars, and on
        // Android 8/9 that padding keeps the keyboard from opening (ionic-team/capacitor#8459).
        // Below Android 15 the system handles insets again, as it did up to Capacitor 8.2.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(), null);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(asShareLink(intent));
    }

    /**
     * Text shared from another app arrives as SEND. The app reads links (appUrlOpen), so it becomes
     * com.eutimea.app://share?text=…; the web side asks what to make of it and never saves on its own.
     */
    private Intent asShareLink(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction()) || intent.getType() == null || !intent.getType().startsWith("text/plain")) return intent;
        CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (shared == null || shared.toString().trim().isEmpty()) return intent;
        String text = shared.toString().trim();
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (subject != null && !subject.trim().isEmpty() && !text.startsWith(subject.trim())) text = subject.trim() + "\n" + text;
        if (text.length() > 5000) text = text.substring(0, 5000);
        Uri link = new Uri.Builder().scheme("com.eutimea.app").authority("share").appendQueryParameter("text", text).build();
        return new Intent(Intent.ACTION_VIEW, link, this, MainActivity.class);
    }

    @Override
    public void onResume() {
        super.onResume();
        // Opening the app is what the away notices count from; off the main thread (it reads the snapshot).
        final android.content.Context app = getApplicationContext();
        new Thread(() -> Notifier.INSTANCE.markOpened(app)).start();
    }
}
