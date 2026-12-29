package com.eutimea.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import androidx.core.view.ViewCompat;
import com.eutimea.app.widgets.EutimeaWidgetsPlugin;
import com.eutimea.app.widgets.Notifier;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import ee.forgr.capacitor.social.login.GoogleProvider;
import ee.forgr.capacitor.social.login.ModifiedMainActivityForSocialLoginPlugin;
import ee.forgr.capacitor.social.login.SocialLoginPlugin;

public class MainActivity extends BridgeActivity implements ModifiedMainActivityForSocialLoginPlugin {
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
     * Google may ask for consent on its own screen after the account is picked. The plugin only hears
     * the answer through here; without it the sign-in never finishes.
     */
    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode < GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MIN || requestCode >= GoogleProvider.REQUEST_AUTHORIZE_GOOGLE_MAX) return;
        PluginHandle handle = getBridge() == null ? null : getBridge().getPlugin("SocialLogin");
        if (handle != null && handle.getInstance() instanceof SocialLoginPlugin) {
            ((SocialLoginPlugin) handle.getInstance()).handleGoogleLoginIntent(requestCode, data);
        }
    }

    @Override
    public void IHaveModifiedTheMainActivityForTheUseWithSocialLoginPlugin() {}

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
