package com.eutimea.app.debug

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.eutimea.app.widgets.EutimeaWidgets
import com.eutimea.app.widgets.WidgetStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

/** Debug only: loads files/debug-snapshot.json (synthetic data) into the widget store, or clears it. */
class DebugSnapshotReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                if (intent.getBooleanExtra("clear", false)) WidgetStore.clear(context)
                else WidgetStore.save(context, JSONObject(File(context.filesDir, "debug-snapshot.json").readText()))
                EutimeaWidgets.refresh(context)
                if (!intent.getBooleanExtra("clear", false)) EutimeaWidgets.scheduleTicks(context)
                com.eutimea.app.widgets.Notifier.reschedule(context)
            } finally { pending.finish() }
        }
    }
}
