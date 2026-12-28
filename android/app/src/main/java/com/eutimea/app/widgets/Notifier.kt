package com.eutimea.app.widgets

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.eutimea.app.MainActivity
import com.eutimea.app.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

/**
 * The device's own reminders, built from the widget snapshot so they work with the app closed:
 * rhythm reminders at each practice's "Lembrar às", tasks at their time on their day, the day summary (counts
 * only),
 * check-ins in the morning, afternoon and evening naming the next open practice of that period, a note
 * when the day is complete, and a ladder of notices after days away that stops by itself. Calendar reminders stay
 * with the app's LocalNotifications (nativeNotifications.ts).
 * Every alarm checks the snapshot again when it fires: a practice marked anywhere stays silent.
 */
object Notifier {
    private const val CH_RHYTHM = "eutimea.rhythm"
    private const val CH_TASKS = "eutimea.tasks"
    private const val CH_SUMMARY = "eutimea.summary"
    private const val CH_AWAY = "eutimea.away"
    private const val CH_CHECKIN = "eutimea.checkin"
    private const val CH_NOTICES = "eutimea.notices"
    private const val PREFS = "eutimea_notifier"
    private const val MAX_RHYTHM = 40
    private const val MAX_TASKS = 40
    const val ACTION_FIRE = "com.eutimea.app.NOTIFY_FIRE"
    const val ACTION_DONE = "com.eutimea.app.NOTIFY_DONE"
    /** Days without opening the app before each notice; after the last one the ladder stops. */
    private val AWAY_STEPS = listOf(2L, 5L, 10L, 21L)
    /** A practice with its own reminder this close to a check-in is left to that reminder. */
    private const val OWN_REMINDER_MINUTES = 60L
    private val PERIODS = listOf("manha", "tarde", "noite")
    private val AWAY_TIME: LocalTime = LocalTime.of(18, 0)

    fun idOf(key: String): Int = key.hashCode() and 0x7fffffff

    private fun canPost(context: Context): Boolean =
        NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)

    private fun channels(context: Context, snapshot: WidgetSnapshot) {
        if (Build.VERSION.SDK_INT < 26) return
        val manager = context.getSystemService(NotificationManager::class.java)
        listOf(
            NotificationChannel(CH_RHYTHM, snapshot.label("channelRhythm"), NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CH_TASKS, snapshot.label("channelTasks"), NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CH_SUMMARY, snapshot.label("channelSummary"), NotificationManager.IMPORTANCE_LOW),
            NotificationChannel(CH_AWAY, snapshot.label("channelAway"), NotificationManager.IMPORTANCE_LOW),
            NotificationChannel(CH_CHECKIN, snapshot.label("channelCheckin"), NotificationManager.IMPORTANCE_DEFAULT),
            NotificationChannel(CH_NOTICES, snapshot.label("channelNotices"), NotificationManager.IMPORTANCE_DEFAULT),
        ).forEach { it.lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE; manager.createNotificationChannel(it) }
    }

    private fun alarmIntent(context: Context, type: String, code: Int, extras: Map<String, String> = emptyMap()): PendingIntent {
        val intent = Intent(context, NotifyReceiver::class.java).setAction(ACTION_FIRE).putExtra("type", type)
        extras.forEach { (k, v) -> intent.putExtra(k, v) }
        // A distinct data URI keeps one PendingIntent per alarm.
        intent.data = Uri.parse("eutimea-notify://$type/$code")
        return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun at(context: Context, millis: Long, pending: PendingIntent) {
        val alarms = context.getSystemService(AlarmManager::class.java)
        if (Build.VERSION.SDK_INT >= 31 && !alarms.canScheduleExactAlarms()) {
            alarms.setWindow(AlarmManager.RTC_WAKEUP, millis, 5 * 60_000L, pending)
        } else {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pending)
        }
    }

    private fun millisOf(date: LocalDate, time: LocalTime) = date.atTime(time).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()

    /** The app was opened: offline too, when no new snapshot arrives. The away ladder restarts from here. */
    fun markOpened(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong("openedAt", System.currentTimeMillis()).apply()
        reschedule(context)
    }

    private fun lastSeen(context: Context, snapshot: WidgetSnapshot): Long =
        maxOf(snapshot.updatedAt, context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong("openedAt", 0L))

    /** Replaces every alarm from the current snapshot. Cheap; called whenever the snapshot changes or the day turns. */
    @Synchronized // the app opening and a new snapshot can replan at the same time
    fun reschedule(context: Context) {
        val store = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val alarms = context.getSystemService(AlarmManager::class.java)
        store.getStringSet("scheduled", emptySet())!!.forEach { entry ->
            val (type, code) = entry.split(":").let { it[0] to it[1].toInt() }
            alarms.cancel(alarmIntent(context, type, code))
        }
        val scheduled = mutableSetOf<String>()
        val snapshot = WidgetStore.snapshot(context)
        if (snapshot != null) {
            channels(context, snapshot)
            val now = System.currentTimeMillis()
            val today = LocalDate.now()
            if (snapshot.notify.rhythm) {
                (snapshot.rhythm?.days.orEmpty().filter { !it.date.isBefore(today) }.flatMap { day ->
                    day.items.filter { !it.done && it.remind != null }.map { item -> Triple(item, millisOf(day.date, LocalTime.parse(item.remind)), day.date) }
                } + snapshot.rhythmReminders.filter { !it.done && !it.date!!.isBefore(today) }
                    .map { item -> Triple(item, millisOf(item.date!!, LocalTime.parse(item.remind)), item.date) }
                ).filter { it.second > now }.sortedBy { it.second }.take(MAX_RHYTHM).forEach { (item, millis, _) ->
                    val code = idOf(item.key)
                    at(context, millis, alarmIntent(context, "rhythm", code, mapOf("key" to item.key)))
                    scheduled += "rhythm:$code"
                }
            }
            if (snapshot.notify.tasks) {
                // Today's list carries remind only for tasks due today; upcoming lines carry their own day.
                (snapshot.tasks.map { it to snapshot.tasksDate } + snapshot.upcomingTasks.mapNotNull { t -> t.date?.let { t to it } })
                    .filter { (item, date) -> !item.done && item.remind != null && !date.isBefore(today) }
                    .map { (item, date) -> item to millisOf(date, LocalTime.parse(item.remind)) }
                    .filter { it.second > now }.sortedBy { it.second }.take(MAX_TASKS).forEach { (item, millis) ->
                        val code = idOf("task:" + item.key)
                        at(context, millis, alarmIntent(context, "task", code, mapOf("key" to item.key)))
                        scheduled += "task:$code"
                    }
            }
            // Bills and exams: the list already passed the preferences and is capped in the app.
            snapshot.notices.map { it to millisOf(it.date, LocalTime.parse(it.at)) }.filter { it.second > now }.forEach { (notice, millis) ->
                val code = idOf("notice:" + notice.key)
                at(context, millis, alarmIntent(context, "notice", code, mapOf("key" to notice.key)))
                scheduled += "notice:$code"
            }
            snapshot.notify.summary?.let { LocalTime.parse(it) }?.let { time ->
                val day = if (millisOf(today, time) > now) today else today.plusDays(1)
                at(context, millisOf(day, time), alarmIntent(context, "summary", 1))
                scheduled += "summary:1"
            }
            val seen = lastSeen(context, snapshot)
            if (snapshot.notify.away && seen > 0) {
                val opened = Instant.ofEpochMilli(seen).atZone(ZoneId.systemDefault()).toLocalDate()
                AWAY_STEPS.forEachIndexed { step, days ->
                    val millis = millisOf(opened.plusDays(days), AWAY_TIME)
                    if (millis > now) {
                        val code = 2 + step // 2..5; 1 is the summary
                        at(context, millis, alarmIntent(context, "away", code, mapOf("since" to seen.toString(), "step" to "${step + 1}")))
                        scheduled += "away:$code"
                    }
                }
            }
            if (snapshot.rhythm?.inToday != false) {
                for (day in listOf(today, today.plusDays(1))) snapshot.notify.checkins.forEach { (period, time) ->
                    val millis = millisOf(day, LocalTime.parse(time))
                    if (millis > now) {
                        val code = idOf("checkin:$period:$day")
                        at(context, millis, alarmIntent(context, "checkin", code, mapOf("period" to period, "date" to day.toString())))
                        scheduled += "checkin:$code"
                    }
                }
            }
            celebrateIfComplete(context, snapshot)
        }
        store.edit().putStringSet("scheduled", scheduled).apply()
    }

    private fun openIntent(context: Context, path: String, code: Int): PendingIntent = PendingIntent.getActivity(
        context, code,
        Intent(context, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.parse("com.eutimea.app://widget/$path"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun base(context: Context, channel: String, path: String, code: Int) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_stat_eutimea)
        .setAutoCancel(true)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setContentIntent(openIntent(context, path, code))

    /** [notification]: the one the button sits on, cleared with the practice's own reminder. */
    private fun doneAction(context: Context, key: String, id: Int, notification: Int): PendingIntent = PendingIntent.getBroadcast(
        context, id, Intent(context, NotifyReceiver::class.java).setAction(ACTION_DONE).putExtra("key", key).putExtra("notification", notification)
            .setData(Uri.parse("eutimea-notify://done/$id/$notification")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** Rotates the texts of a pool so the same one never comes twice in a row. */
    private fun rotate(context: Context, pool: String, size: Int): Int {
        val store = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val next = (store.getInt("last:$pool", -1) + 1).mod(size)
        store.edit().putInt("last:$pool", next).apply()
        return next
    }

    /**
     * The morning takes its own practices and those without a period; the afternoon its own; the
     * evening closes the day, so it takes everything still open. A practice with its own reminder
     * within an hour is left to it. Nothing open: silence.
     */
    @Suppress("MissingPermission")
    private fun checkin(context: Context, snapshot: WidgetSnapshot, period: String, date: String) {
        if (period !in snapshot.notify.checkins || snapshot.rhythm?.inToday == false) return
        val day = runCatching { LocalDate.parse(date) }.getOrNull()?.takeIf { it == LocalDate.now() } ?: return
        val now = LocalTime.now()
        val open = snapshot.rhythmOn(day).orEmpty().filter { !it.done }.filter { item ->
            when (period) { "manha" -> item.moment == "manha" || item.moment == null; "tarde" -> item.moment == "tarde"; else -> true }
        }.filter { item ->
            val own = item.remind?.let { runCatching { LocalTime.parse(it) }.getOrNull() } ?: return@filter true
            kotlin.math.abs(java.time.Duration.between(now, own).toMinutes()) > OWN_REMINDER_MINUTES
        }
        if (open.isEmpty()) return
        val first = open.first()
        val n = open.size
        val streak = snapshot.rhythm?.streak?.current ?: 0
        // Account streak at risk (ARCHITECTURE §13): in the evening, with the day still uncredited, the
        // notice says so in place of the check-in; it does not add another. A check made after the snapshot
        // (widget, notification) counts as credit.
        val credited = snapshot.accountCreditedOn(day) || snapshot.rhythmOn(day).orEmpty().any { it.done }
        val (title, text) = if (period == "noite" && snapshot.accountStreak >= 1 && !credited) {
            snapshot.fill("riskTitle", "n" to snapshot.accountStreak) to snapshot.fill("riskBody", "practice" to first.title)
        } else if (period == "noite" && streak >= 3 && n == 1 && snapshot.rhythm?.hideProgress != true) {
            snapshot.fill("streakMany", "n" to streak) to snapshot.fill("checkinStreakBody", "practice" to first.title)
        } else {
            // The third text of each period counts practices; with a single one it is skipped.
            val variant = rotate(context, "checkin:$period", if (n > 1) 3 else 2) + 1
            snapshot.label("checkin${period.replaceFirstChar { it.uppercase() }}Title$variant") to
                snapshot.fill("checkin${period.replaceFirstChar { it.uppercase() }}Body$variant", "practice" to first.title, "n" to n)
        }
        val id = idOf("checkin:$period")
        val public = base(context, CH_CHECKIN, "rhythm", id).setContentTitle(snapshot.label("notifyRhythmPublic")).build()
        val builder = base(context, CH_CHECKIN, "rhythm", id).setContentTitle(title).setContentText(text).setPublicVersion(public)
        if (n == 1) builder.addAction(0, snapshot.label("doneButton"), doneAction(context, first.key, idOf(first.key), id))
        NotificationManagerCompat.from(context).notify(id, builder.build())
    }

    /** Off by default. Once a day, when every practice of today is marked before the evening check-in. */
    @Suppress("MissingPermission")
    fun celebrateIfComplete(context: Context, snapshot: WidgetSnapshot) {
        if (!snapshot.notify.complete || !canPost(context)) return
        val today = LocalDate.now()
        val items = snapshot.rhythmOn(today).orEmpty()
        if (items.isEmpty() || items.any { !it.done }) return
        val evening = snapshot.notify.checkins["noite"]?.let { LocalTime.parse(it) } ?: LocalTime.of(19, 0)
        if (!LocalTime.now().isBefore(evening)) return
        val store = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (store.getString("completeSent", null) == today.toString()) return
        store.edit().putString("completeSent", today.toString()).apply()
        channels(context, snapshot)
        NotificationManagerCompat.from(context).notify(3, base(context, CH_CHECKIN, "rhythm", 3)
            .setContentTitle(snapshot.label("completeTitle")).setContentText(snapshot.label("completeBody")).build())
    }

    @Suppress("MissingPermission") // canPost() checks POST_NOTIFICATIONS first.
    fun fire(context: Context, type: String, intent: Intent) {
        val snapshot = WidgetStore.snapshot(context) ?: return
        if (!canPost(context)) return
        channels(context, snapshot)
        val manager = NotificationManagerCompat.from(context)
        when (type) {
            "rhythm" -> {
                if (!snapshot.notify.rhythm) return
                val key = intent.getStringExtra("key") ?: return
                val item = (snapshot.rhythm?.days.orEmpty().flatMap { it.items } + snapshot.rhythmReminders).firstOrNull { it.key == key } ?: return
                if (item.done) return
                val id = idOf(key)
                val title = snapshot.label(item.moment ?: "none")
                val done = PendingIntent.getBroadcast(
                    context, id, Intent(context, NotifyReceiver::class.java).setAction(ACTION_DONE).putExtra("key", key)
                        .setData(Uri.parse("eutimea-notify://done/$id")),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                val public = base(context, CH_RHYTHM, "rhythm", id).setContentTitle(snapshot.label("notifyRhythmPublic")).build()
                manager.notify(id, base(context, CH_RHYTHM, "rhythm", id)
                    .setContentTitle(title).setContentText(item.title).setPublicVersion(public)
                    .addAction(0, snapshot.label("doneButton"), done).build())
            }
            "task" -> {
                if (!snapshot.notify.tasks) return
                val key = intent.getStringExtra("key") ?: return
                val item = (snapshot.tasks + snapshot.upcomingTasks).firstOrNull { it.key == key } ?: return
                if (item.done) return
                val id = idOf(key)
                val done = PendingIntent.getBroadcast(
                    context, id, Intent(context, NotifyReceiver::class.java).setAction(ACTION_DONE).putExtra("key", key)
                        .setData(Uri.parse("eutimea-notify://done/$id")),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                val public = base(context, CH_TASKS, "tasks", id).setContentTitle(snapshot.label("notifyTaskPublic")).build()
                manager.notify(id, base(context, CH_TASKS, "tasks", id)
                    .setContentTitle(item.title).setContentText(snapshot.fill("notifyTaskBody", "time" to (item.remind ?: "")))
                    .setPublicVersion(public).addAction(0, snapshot.label("doneButton"), done).build())
            }
            "notice" -> {
                val key = intent.getStringExtra("key") ?: return
                val notice = snapshot.notices.firstOrNull { it.key == key } ?: return
                val id = idOf("notice:$key")
                val public = base(context, CH_NOTICES, notice.path, id).setContentTitle(snapshot.label("noticePublic")).build()
                manager.notify(id, base(context, CH_NOTICES, notice.path, id)
                    .setContentTitle(notice.title).setContentText(notice.body).setPublicVersion(public).build())
            }
            "summary" -> {
                reschedule(context) // the next one, tomorrow
                if (snapshot.notify.summary == null) return
                val today = LocalDate.now()
                val practices = snapshot.rhythmOn(today)?.count { !it.done } ?: 0
                val tasks = snapshot.tasksOn(today)?.count { !it.done } ?: 0
                val events = snapshot.events.count { it.date == today && !it.done }
                fun count(n: Int, one: String, many: String) = when (n) { 0 -> null; 1 -> snapshot.label(one); else -> snapshot.fill(many, "n" to n) }
                val parts = listOfNotNull(
                    count(practices, "practicesOne", "practicesMany"), count(tasks, "tasksOne", "tasksMany"),
                    count(events, "eventsOne", "eventsMany"),
                    count(if (snapshot.day == today) snapshot.behind else 0, "behindOne", "behindMany"),
                )
                val text = if (parts.isEmpty()) snapshot.label("nothingToday") else parts.joinToString(" · ")
                manager.notify(1, base(context, CH_SUMMARY, "today", 1).setContentTitle(snapshot.label("notifySummaryTitle")).setContentText(text).build())
            }
            "away" -> {
                if (!snapshot.notify.away) return
                // Opened since it was planned: nothing to say.
                if (intent.getStringExtra("since") != lastSeen(context, snapshot).toString()) return
                val step = intent.getStringExtra("step")?.toIntOrNull() ?: 1
                val next = snapshot.rhythmOn(LocalDate.now())?.firstOrNull { !it.done }
                val (title, text) = when (step) {
                    1 -> snapshot.label("notifyAwayTitle") to (next?.let { snapshot.fill("away1Body", "practice" to it.title) } ?: snapshot.label("notifyAwayBody"))
                    2 -> snapshot.label("away2Title") to snapshot.label("notifyAwayBody")
                    3 -> snapshot.label("away3Title") to snapshot.label("away3Body")
                    else -> snapshot.label("away4Title") to snapshot.label("away4Body")
                }
                // One notification slot: each step replaces the one before.
                manager.notify(2, base(context, CH_AWAY, "rhythm", 2).setContentTitle(title).setContentText(text).build())
            }
            "checkin" -> checkin(context, snapshot, intent.getStringExtra("period") ?: return, intent.getStringExtra("date") ?: return)
        }
    }
}

/** Fires the alarms above, marks a practice from its notification, and replans after a reboot or a clock change. */
class NotifyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                when (intent.action) {
                    Notifier.ACTION_FIRE -> Notifier.fire(context, intent.getStringExtra("type") ?: "", intent)
                    Notifier.ACTION_DONE -> intent.getStringExtra("key")?.let { key ->
                        if (WidgetStore.setDone(context, key, true)) {
                            NotificationManagerCompat.from(context).cancel(Notifier.idOf(key))
                            intent.getIntExtra("notification", 0).takeIf { it != 0 }?.let { NotificationManagerCompat.from(context).cancel(it) }
                            EutimeaWidgets.enqueueCompletions(context)
                            EutimeaWidgets.refresh(context)
                            WidgetStore.snapshot(context)?.let { Notifier.celebrateIfComplete(context, it) }
                        }
                    }
                    else -> Notifier.reschedule(context) // BOOT_COMPLETED, TIME_SET, TIMEZONE_CHANGED
                }
            } finally { pending.finish() }
        }
    }
}
