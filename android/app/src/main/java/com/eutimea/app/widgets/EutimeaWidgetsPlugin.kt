package com.eutimea.app.widgets

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.getcapacitor.PermissionState
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Bridge for src/lib/nativeWidgetPlugin.ts. Calls are serialized there; storage is synchronized here. */
@CapacitorPlugin(
    name = "EutimeaWidgets",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")],
)
class EutimeaWidgetsPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    /** Notification state without LocalNotifications, for when that plugin fails on a device.
     *  `display`: granted (the app can post), prompt (Android 13+ can still ask) or denied. */
    @PluginMethod
    fun notificationState(call: PluginCall) = call.resolve(notificationResult())

    @PluginMethod
    fun requestNotifications(call: PluginCall) {
        if (Build.VERSION.SDK_INT >= 33 && !hasRuntimePermission()) {
            requestPermissionForAlias("notifications", call, "notificationsAnswered")
        } else call.resolve(notificationResult())
    }

    @PermissionCallback
    private fun notificationsAnswered(call: PluginCall) = call.resolve(notificationResult())

    /** The app's own notification page in the system settings, not the Settings home. */
    @PluginMethod
    fun openNotificationSettings(call: PluginCall) {
        try {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
            call.resolve(JSObject().put("opened", true))
        } catch (_: Exception) {
            try {
                context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + context.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                call.resolve(JSObject().put("opened", true))
            } catch (_: Exception) { call.resolve(JSObject().put("opened", false)) }
        }
    }

    private fun hasRuntimePermission(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun notificationResult(): JSObject {
        val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
        val granted = hasRuntimePermission()
        val permission = if (Build.VERSION.SDK_INT >= 33) getPermissionState("notifications") else PermissionState.GRANTED
        val display = when {
            enabled && granted -> "granted"
            Build.VERSION.SDK_INT >= 33 && !granted && permission != PermissionState.DENIED -> "prompt"
            else -> "denied"
        }
        return JSObject().put("display", display)
    }

    @PluginMethod
    fun update(call: PluginCall) {
        val snapshot = call.getObject("snapshot") ?: return call.reject("invalid_widget_snapshot")
        scope.launch {
            try {
                WidgetStore.save(context, JSONObject(snapshot.toString()))
                EutimeaWidgets.refresh(context)
                EutimeaWidgets.scheduleTicks(context)
                Notifier.reschedule(context)
                if (WidgetStore.pending(context).isNotEmpty()) EutimeaWidgets.enqueueCompletions(context)
                call.resolve()
            } catch (_: Exception) { call.reject("invalid_widget_snapshot") }
        }
    }

    @PluginMethod
    fun pending(call: PluginCall) {
        val account = call.getString("account") ?: return call.reject("invalid_account")
        scope.launch {
            val items = JSArray()
            if (WidgetStore.account(context) == account) {
                WidgetStore.pending(context).forEach { items.put(JSObject().put("key", it.key).put("done", it.done).put("at", it.at)) }
            }
            call.resolve(JSObject().put("items", items))
        }
    }

    @PluginMethod
    fun acknowledge(call: PluginCall) {
        val account = call.getString("account") ?: return call.reject("invalid_account")
        val array = call.getArray("items") ?: JSArray()
        scope.launch {
            val items = (0 until array.length()).mapNotNull { i ->
                array.optJSONObject(i)?.let { WidgetStore.Pending(it.getString("key"), it.getBoolean("done"), it.getLong("at")) }
            }
            WidgetStore.acknowledge(context, account, items)
            call.resolve()
        }
    }

    @PluginMethod
    fun clear(call: PluginCall) {
        scope.launch {
            WidgetStore.clear(context)
            EutimeaWidgets.cancelAll(context)
            Notifier.reschedule(context)
            androidx.core.app.NotificationManagerCompat.from(context).cancelAll()
            EutimeaWidgets.refresh(context)
            call.resolve()
        }
    }
}
