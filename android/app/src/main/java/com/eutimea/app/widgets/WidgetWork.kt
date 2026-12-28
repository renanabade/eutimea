package com.eutimea.app.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.webkit.CookieManager
import androidx.glance.appwidget.updateAll
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.util.concurrent.TimeUnit

private val API_ORIGIN = com.eutimea.app.BuildConfig.API_ORIGIN
private val accountProgressSync = Mutex()

object EutimeaWidgets {
    private fun all(): List<androidx.glance.appwidget.GlanceAppWidget> = listOf(
        RhythmWidget(), TodayWidget(), WeekWidget(), TasksWidget(), CalendarWidget(), AgendaWeekWidget(),
        DiscreetWidget(), ShoppingWidget(), NowWidget(), StreakWidget(),
    )

    suspend fun refresh(context: Context) {
        all().forEach { it.updateAll(context) }
    }

    /**
     * Redraws one widget with the provider that owns its id. A tap names the widget only by id;
     * drawing another provider into it replaces that widget for good (on One UI every widget once
     * turned into Ritmo semanal), so an id no provider owns is left alone.
     */
    suspend fun redraw(context: Context, id: androidx.glance.GlanceId) {
        val manager = androidx.glance.appwidget.GlanceAppWidgetManager(context)
        all().firstOrNull { id in manager.getGlanceIds(it.javaClass) }?.update(context, id)
    }

    fun enqueueCompletions(context: Context) {
        val request = OneTimeWorkRequestBuilder<CompletionWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork("eutimea-widget-completions", ExistingWorkPolicy.REPLACE, request)
    }

    /**
     * Redraws at the next turn of the day (6h, 12h, 18h, midnight), the same hours the Today
     * screen uses for its periods, so "agora" and the day shown always follow the clock; and at 21h,
     * when the streak widget turns to its last-hours mood.
     * Also keeps the background sync of what was marked elsewhere running.
     */
    fun scheduleTicks(context: Context) {
        val now = LocalDateTime.now()
        val next = listOf(6, 12, 18, 21, 24).map { h -> LocalDate.now().atStartOfDay().plusHours(h.toLong()).plusSeconds(20) }
            .first { it.isAfter(now) }
        val request = OneTimeWorkRequestBuilder<TickWorker>()
            .setInitialDelay(Duration.between(now, next).toMillis(), TimeUnit.MILLISECONDS)
            .build()
        val work = WorkManager.getInstance(context)
        work.enqueueUniqueWork("eutimea-widget-tick", ExistingWorkPolicy.REPLACE, request)
        work.enqueueUniquePeriodicWork(
            "eutimea-widget-sync", androidx.work.ExistingPeriodicWorkPolicy.KEEP,
            androidx.work.PeriodicWorkRequestBuilder<SyncWorker>(30, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build(),
        )
    }

    /** One sync right away (after widget checks reach the server: the streak may have moved). */
    fun syncNow(context: Context) {
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork("eutimea-widget-sync-now", ExistingWorkPolicy.REPLACE, request)
    }

    fun cancelAll(context: Context) {
        val work = WorkManager.getInstance(context)
        listOf("eutimea-widget-completions", "eutimea-widget-tick", "eutimea-widget-sync", "eutimea-widget-sync-now", "eutimea-widget-midnight").forEach { work.cancelUniqueWork(it) }
    }
}

class TickWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        EutimeaWidgets.refresh(applicationContext)
        Notifier.reschedule(applicationContext)
        if (WidgetStore.account(applicationContext) != null) EutimeaWidgets.scheduleTicks(applicationContext)
        return Result.success()
    }
}

/**
 * Brings in rhythm marks made on another device or on the web, so the widget follows the app
 * without being opened. Reads the week through the same endpoint the app reads it from
 * (`GET /api/completion?scope_prefix=week-…`); checks still waiting in the widget queue win.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val context = applicationContext
        val account = WidgetStore.account(context) ?: return@withContext Result.success()
        val cookie = CookieManager.getInstance().getCookie(API_ORIGIN) ?: return@withContext Result.success()
        val snapshot = WidgetStore.snapshot(context) ?: return@withContext Result.success()
        val week = snapshot.weekOf(LocalDate.now()).orEmpty()
        val prefixes = week.flatMap { it.items }.mapNotNull { item ->
            item.key.split("|").getOrNull(1)?.substringBefore("-dow-")?.takeIf { it.startsWith("week-") }
        }.toSet()
        var changed = false
        for (prefix in prefixes) {
            val done = fetchDone(cookie, prefix) ?: return@withContext Result.retry()
            changed = WidgetStore.mergeServerDone(context, account, prefix, done) || changed
        }
        snapshot.rhythm?.let { rhythm ->
            if (!rhythm.hideProgress) fetchStreak(cookie, rhythm.sourceId)?.let { streak ->
                changed = WidgetStore.setStreak(context, account, rhythm.sourceId, streak) || changed
            }
        }
        // Appointments: the Calendar widget keeps up with the agenda without the app open (only the calendars
        // the app has already set to show; the text arrives decrypted by the server, as in the app).
        WidgetStore.eventQuery(context)?.let { (from, to, _) ->
            fetchAgenda(cookie, from, to)?.let { occurrences ->
                changed = WidgetStore.setEvents(context, account, occurrences) || changed
            }
        }
        val streakWidget = ComponentName(context, StreakWidgetReceiver::class.java)
        if ("noite" in snapshot.notify.checkins || AppWidgetManager.getInstance(context).getAppWidgetIds(streakWidget).isNotEmpty()) {
            val updated = accountProgressSync.withLock {
                val latest = WidgetStore.snapshot(context) ?: return@withLock false
                if (latest.account != account) return@withLock false
                val progress = fetchAccountProgress(cookie, account) ?: return@withLock false
                WidgetStore.setAccountProgress(context, latest, progress)
            }
            changed = updated || changed
        }
        if (changed) EutimeaWidgets.refresh(context)
        Result.success()
    }

    private fun fetchAccountProgress(cookie: String, account: String): JSONObject? = try {
        val connection = URL("$API_ORIGIN/api/completion/account-streak").openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 15_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Origin", API_ORIGIN)
            connection.setRequestProperty("Cookie", cookie)
            connection.setRequestProperty("X-Eutimea-Account", account)
            if (connection.responseCode != 200) null else JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        } finally {
            connection.disconnect()
        }
    } catch (_: Exception) { null }

    /** GET /api/agenda?scope=calendars — the same read the app makes, in the device's time zone. */
    private fun fetchAgenda(cookie: String, from: String, to: String): org.json.JSONArray? = try {
        val zone = java.net.URLEncoder.encode(java.util.TimeZone.getDefault().id, "UTF-8")
        val connection = URL("$API_ORIGIN/api/agenda?scope=calendars&from=$from&to=$to&viewer_tz=$zone").openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        connection.setRequestProperty("Origin", API_ORIGIN)
        connection.setRequestProperty("Cookie", cookie)
        val result = if (connection.responseCode == 200) {
            JSONObject(connection.inputStream.bufferedReader().use { it.readText() }).optJSONArray("occurrences")
        } else null
        connection.disconnect()
        result
    } catch (_: Exception) { null }

    /** GET /api/completion/rhythm-streak, reduced to what the widget shows. Hidden progress → no streak. */
    private fun fetchStreak(cookie: String, sourceId: String): JSONObject? = try {
        val connection = URL("$API_ORIGIN/api/completion/rhythm-streak?source_id=" + java.net.URLEncoder.encode(sourceId, "UTF-8")).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        connection.setRequestProperty("Origin", API_ORIGIN)
        connection.setRequestProperty("Cookie", cookie)
        val result = if (connection.responseCode == 200) {
            val body = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
            if (body.optBoolean("progress_hidden")) null
            else JSONObject().put("current", body.optInt("current")).put("best", body.optInt("best"))
        } else null
        connection.disconnect()
        result
    } catch (_: Exception) { null }

    private fun fetchDone(cookie: String, prefix: String): Set<String>? = try {
        val connection = URL("$API_ORIGIN/api/completion?scope_prefix=" + java.net.URLEncoder.encode(prefix, "UTF-8")).openConnection() as HttpURLConnection
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        connection.setRequestProperty("Origin", API_ORIGIN)
        connection.setRequestProperty("Cookie", cookie)
        val result = if (connection.responseCode == 200) {
            val keys = JSONObject(connection.inputStream.bufferedReader().use { it.readText() }).optJSONArray("done_keys")
            (0 until (keys?.length() ?: 0)).map { keys!!.getString(it) }.toSet()
        } else null
        connection.disconnect()
        result
    } catch (_: Exception) { null }
}

/**
 * Sends widget checks through the same endpoint a tap in the app uses (`/api/completion/toggle`,
 * the shared domain operation). The body sets an explicit state, so a retry is idempotent. The
 * session is the app's own HttpOnly cookie, read from the WebView jar and never stored elsewhere.
 */
class CompletionWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val context = applicationContext
        val account = WidgetStore.account(context) ?: return@withContext Result.success()
        val cookie = CookieManager.getInstance().getCookie(API_ORIGIN) ?: return@withContext Result.success()
        val confirmed = mutableListOf<WidgetStore.Pending>()
        var retry = false
        for (item in WidgetStore.pending(context)) {
            when (send(cookie, item)) {
                // 404/422: the item no longer exists or is no longer shared. Nothing left to write.
                200, 404, 422 -> confirmed += item
                // Signed out on this device: keep it; the app applies it after the next sign-in
                // only if it is the same account (the queue is wiped on an account change).
                401, 403 -> break
                else -> retry = true
            }
        }
        WidgetStore.acknowledge(context, account, confirmed)
        if (confirmed.isNotEmpty()) EutimeaWidgets.syncNow(context)
        if (retry) Result.retry() else Result.success()
    }

    private fun send(cookie: String, item: WidgetStore.Pending): Int = try {
        val connection = URL("$API_ORIGIN/api/completion/toggle").openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.connectTimeout = 15_000
        connection.readTimeout = 15_000
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Origin", API_ORIGIN)
        connection.setRequestProperty("Cookie", cookie)
        connection.outputStream.use { it.write(JSONObject().put("source_key", item.key).put("done", item.done).toString().toByteArray()) }
        val code = connection.responseCode
        connection.disconnect()
        code
    } catch (_: Exception) { -1 }
}
