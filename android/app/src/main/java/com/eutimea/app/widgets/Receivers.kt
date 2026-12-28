package com.eutimea.app.widgets

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ToggleAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val key = parameters[KeyParam] ?: return
        val done = parameters[DoneParam] ?: return
        // setDone publishes to the open widgets before sealing to disk: the tap shows at once.
        val saved = withContext(Dispatchers.IO) { WidgetStore.setDone(context, key, done) }
        if (!saved) return
        EutimeaWidgets.enqueueCompletions(context)
        if (done) androidx.core.app.NotificationManagerCompat.from(context).cancel(Notifier.idOf(key))
        // Widgets without an open session only redraw when asked.
        EutimeaWidgets.refresh(context)
        if (done) withContext(Dispatchers.IO) { WidgetStore.snapshot(context)?.let { Notifier.celebrateIfComplete(context, it) } }
    }
}

abstract class EutimeaWidgetReceiver : GlanceAppWidgetReceiver() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        EutimeaWidgets.scheduleTicks(context)
    }
}

class RhythmWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = RhythmWidget() }
class TodayWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = TodayWidget() }
class WeekWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = WeekWidget() }
class AgendaWeekWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = AgendaWeekWidget() }
class StreakWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = StreakWidget() }
class ShoppingWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = ShoppingWidget() }
class NowWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = NowWidget() }
class DiscreetWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = DiscreetWidget() }
class CalendarWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = CalendarWidget() }
class TasksWidgetReceiver : EutimeaWidgetReceiver() { override val glanceAppWidget: GlanceAppWidget = TasksWidget() }

/** After an app update the launcher keeps the old drawings until the provider redraws them. */
class WidgetPackageReplacedReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(context: Context, intent: android.content.Intent) {
        if (intent.action != android.content.Intent.ACTION_MY_PACKAGE_REPLACED) return
        val pending = goAsync()
        kotlinx.coroutines.CoroutineScope(Dispatchers.Default).launch {
            try { EutimeaWidgets.refresh(context); EutimeaWidgets.scheduleTicks(context) } finally { pending.finish() }
        }
    }
}
