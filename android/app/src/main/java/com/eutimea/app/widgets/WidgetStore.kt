package com.eutimea.app.widgets

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.time.LocalDate
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The widget's private copy of what the app last showed. Names of practices and tasks are
 * personal data, so the file is sealed with a non-exportable Android Keystore key. Losing the
 * key (new device, cleared data) only means the widget asks to open the app again.
 */
object WidgetStore {
    private const val KEY_ALIAS = "eutimea_widgets_v1"
    private const val MAX_SNAPSHOT_CHARS = 512 * 1024
    private val lock = Any()

    // The sealed file is read once; afterwards every change goes through this copy first, so a
    // tap redraws open widgets at once and disk and network follow in the background.
    @Volatile private var raw: String? = null
    @Volatile private var loaded = false
    private val state = kotlinx.coroutines.flow.MutableStateFlow<WidgetSnapshot?>(null)
    val live: kotlinx.coroutines.flow.StateFlow<WidgetSnapshot?> get() = state

    /** Loads the sealed snapshot once per process (off the main thread). */
    fun ensureLoaded(context: Context) = synchronized(lock) { current(context); Unit }

    private fun current(context: Context): String? {
        if (!loaded) {
            raw = read(snapshotFile(context))
            state.value = raw?.let { runCatching { WidgetSnapshot.parse(JSONObject(it)) }.getOrNull() }
            loaded = true
        }
        return raw
    }

    /** Publishes first (what the person sees), then seals to disk. */
    private fun commit(context: Context, json: String) {
        raw = json
        state.value = runCatching { WidgetSnapshot.parse(JSONObject(json)) }.getOrNull()
        write(snapshotFile(context), json)
    }

    data class Pending(val key: String, val done: Boolean, val at: Long)

    private fun dir(context: Context) = File(context.noBackupFilesDir, "widgets").apply { mkdirs() }
    private fun snapshotFile(context: Context) = AtomicFile(File(dir(context), "snapshot.bin"))
    private fun pendingFile(context: Context) = AtomicFile(File(dir(context), "pending.bin"))

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    private fun seal(plain: String): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val body = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return byteArrayOf(cipher.iv.size.toByte()) + cipher.iv + body
    }

    private fun open(sealed: ByteArray): String {
        val ivSize = sealed[0].toInt()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 1, ivSize))
        return String(cipher.doFinal(sealed, 1 + ivSize, sealed.size - 1 - ivSize), Charsets.UTF_8)
    }

    private fun read(file: AtomicFile): String? = try {
        if (!file.baseFile.exists()) null else open(file.readFully())
    } catch (_: Exception) { null }

    private fun write(file: AtomicFile, plain: String) {
        val out = file.startWrite()
        try { out.write(seal(plain)); file.finishWrite(out) } catch (e: Exception) { file.failWrite(out); throw e }
    }

    fun snapshot(context: Context): WidgetSnapshot? = synchronized(lock) { current(context); state.value }

    fun pending(context: Context): List<Pending> = synchronized(lock) { readPending(context) }

    private fun readPending(context: Context): List<Pending> {
        val raw = read(pendingFile(context)) ?: return emptyList()
        val array = runCatching { JSONArray(raw) }.getOrNull() ?: return emptyList()
        return (0 until array.length()).mapNotNull { i ->
            array.optJSONObject(i)?.let { Pending(it.getString("key"), it.getBoolean("done"), it.getLong("at")) }
        }
    }

    private fun writePending(context: Context, items: List<Pending>) {
        if (items.isEmpty()) { pendingFile(context).delete(); return }
        val array = JSONArray()
        items.forEach { array.put(JSONObject().put("key", it.key).put("done", it.done).put("at", it.at)) }
        write(pendingFile(context), array.toString())
    }

    /** The app publishes what it shows. Checks still waiting for the server win over it. */
    fun save(context: Context, json: JSONObject) = synchronized(lock) {
        val raw = json.toString()
        require(raw.length <= MAX_SNAPSHOT_CHARS) { "snapshot_too_large" }
        val next = WidgetSnapshot.parse(json)
        val previous = current(context)?.let { runCatching { JSONObject(it).optString("account") }.getOrNull() }
        if (previous != null && previous != next.account) pendingFile(context).delete()
        val merged = JSONObject(raw)
        readPending(context).forEach { WidgetSnapshot.applyDone(merged, it.key, it.done) }
        commit(context, merged.toString())
    }

    /** A tap on the widget: draw it at once, remember it until the server or the app confirms. */
    fun setDone(context: Context, key: String, done: Boolean): Boolean = synchronized(lock) {
        val raw = current(context) ?: return false
        val json = JSONObject(raw)
        WidgetSnapshot.applyDone(json, key, done)
        commit(context, json.toString())
        val queue = readPending(context).filter { it.key != key } + Pending(key, done, System.currentTimeMillis())
        writePending(context, queue)
        true
    }

    /** Server state for one rhythm week ([prefix] = "week-YYYY-MM-DD"). Keys still queued keep the widget's value. */
    fun mergeServerDone(context: Context, account: String, prefix: String, done: Set<String>): Boolean = synchronized(lock) {
        val raw = current(context) ?: return@synchronized false
        val json = JSONObject(raw)
        if (json.optString("account") != account) return@synchronized false
        val queued = readPending(context).map { it.key }.toSet()
        var changed = false
        val days = json.optJSONObject("rhythm")?.optJSONArray("days") ?: return@synchronized false
        for (i in 0 until days.length()) {
            val items = days.optJSONObject(i)?.optJSONArray("items") ?: continue
            for (j in 0 until items.length()) {
                val item = items.optJSONObject(j) ?: continue
                val key = item.optString("key")
                if (key in queued || key.split("|").getOrNull(1)?.startsWith("$prefix-") != true) continue
                val value = key in done
                if (item.optBoolean("done") != value) { item.put("done", value); changed = true }
            }
        }
        if (changed) commit(context, json.toString())
        changed
    }

    /** The streak as the server counts it now; null when the person hides progress. */
    fun setStreak(context: Context, account: String, sourceId: String, streak: JSONObject?) = synchronized(lock) {
        val raw = current(context) ?: return@synchronized false
        val json = JSONObject(raw)
        val rhythm = json.optJSONObject("rhythm")
        if (json.optString("account") != account || rhythm?.optString("sourceId") != sourceId) return@synchronized false
        val before = rhythm.optJSONObject("streak")?.toString()
        if (streak == null) rhythm.put("streak", JSONObject.NULL) else rhythm.put("streak", streak)
        val changed = before != rhythm.optJSONObject("streak")?.toString()
        if (changed) commit(context, json.toString())
        changed
    }

    /** Keep the day of the server credit separate from the day of the other cards. */
    fun setAccountProgress(context: Context, expected: WidgetSnapshot, progress: JSONObject): Boolean = synchronized(lock) {
        val raw = current(context) ?: return@synchronized false
        val json = JSONObject(raw)
        if (json.optString("account") != expected.account || json.optLong("updatedAt") != expected.updatedAt) return@synchronized false
        val day = runCatching { LocalDate.parse(progress.getString("today")) }.getOrNull() ?: return@synchronized false
        val masked = progress.optBoolean("progress_hidden")
        val count = if (masked) 0 else progress.optInt("current").coerceAtLeast(0)
        val credited = !masked && progress.optBoolean("today_credited")
        val previous = state.value
        if (previous != null && previous.accountStreakDay == day && previous.accountStreak == count && previous.accountCredited == credited) return@synchronized false
        json.put("accountStreakDay", day.toString()).put("accountStreak", count).put("accountCredited", credited)
        commit(context, json.toString())
        true
    }

    /** The range the snapshot's events cover and the calendars it may show (nativeWidgets.ts). */
    fun eventQuery(context: Context): Triple<String, String, Set<String>>? = synchronized(lock) {
        val json = current(context)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return@synchronized null
        val range = json.optJSONObject("eventRange") ?: return@synchronized null
        val ids = json.optJSONArray("eventSources") ?: return@synchronized null
        val sources = (0 until ids.length()).map { ids.optString(it) }.filter { it.isNotEmpty() }.toSet()
        if (sources.isEmpty()) null else Triple(range.optString("from"), range.optString("to"), sources)
    }

    /**
     * Replaces the snapshot's events with occurrences from GET /api/agenda, filtered to the widget's
     * calendars and range, in the same order and shape nativeWidgets.ts builds. A done mark the
     * device already had for the same key stays.
     */
    fun setEvents(context: Context, account: String, occurrences: org.json.JSONArray) = synchronized(lock) {
        val raw = current(context) ?: return@synchronized false
        val json = JSONObject(raw)
        if (json.optString("account") != account) return@synchronized false
        val range = json.optJSONObject("eventRange") ?: return@synchronized false
        val from = range.optString("from"); val to = range.optString("to")
        val ids = json.optJSONArray("eventSources") ?: return@synchronized false
        val sources = (0 until ids.length()).map { ids.optString(it) }.toSet()
        val previous = json.optJSONArray("events")
        val doneBefore = (0 until (previous?.length() ?: 0)).mapNotNull { previous!!.optJSONObject(it) }
            .filter { it.optBoolean("done") }.map { it.optString("key") }.toSet()
        fun str(o: JSONObject, key: String): String? = if (o.isNull(key)) null else o.optString(key).ifEmpty { null }
        val events = (0 until occurrences.length()).mapNotNull { occurrences.optJSONObject(it) }
            .filter { it.optString("source_id") in sources }
            .mapNotNull { o ->
                val key = str(o, "source_key") ?: return@mapNotNull null
                val date = str(o, "viewer_date") ?: str(o, "date") ?: return@mapNotNull null
                if (date < from || date > to) return@mapNotNull null
                val allDay = o.optBoolean("all_day")
                JSONObject()
                    .put("key", key).put("title", o.optString("title")).put("date", date)
                    .put("start", if (allDay) JSONObject.NULL else (str(o, "viewer_start_time") ?: str(o, "start_time") ?: JSONObject.NULL))
                    .put("end", if (allDay) JSONObject.NULL else (str(o, "viewer_end_time") ?: str(o, "end_time") ?: JSONObject.NULL))
                    .put("allDay", allDay).put("done", key in doneBefore)
                    .put("tone", str(o, "tone") ?: JSONObject.NULL).put("birthday", o.optString("event_kind") == "birthday")
            }
            .sortedWith(compareBy<JSONObject>({ it.optString("date") }, { if (it.optBoolean("allDay")) 0 else 1 }, { if (it.isNull("start")) "" else it.optString("start") }))
            .take(200)
        val next = org.json.JSONArray(events)
        if (next.toString() == previous?.toString()) return@synchronized false
        json.put("events", next)
        commit(context, json.toString())
        true
    }

    fun account(context: Context): String? = synchronized(lock) {
        current(context)?.let { runCatching { JSONObject(it).optString("account").ifEmpty { null } }.getOrNull() }
    }

    /** Removes only the entries that were confirmed; a newer tap on the same item stays queued. */
    fun acknowledge(context: Context, account: String, confirmed: List<Pending>) = synchronized(lock) {
        val current = current(context)?.let { runCatching { JSONObject(it).optString("account") }.getOrNull() }
        if (current != account) return@synchronized
        val done = confirmed.map { it.key to it.at }.toSet()
        writePending(context, readPending(context).filter { (it.key to it.at) !in done })
    }

    fun clear(context: Context) = synchronized(lock) {
        snapshotFile(context).delete()
        pendingFile(context).delete()
        raw = null
        loaded = true
        state.value = null
    }
}
