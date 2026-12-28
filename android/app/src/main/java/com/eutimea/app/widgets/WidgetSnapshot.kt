package com.eutimea.app.widgets

import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

/** Mirror of `WidgetSnapshot` in src/lib/nativeWidgets.ts (version 2). */
val DEFAULT_CHECKINS = mapOf("manha" to "09:00", "tarde" to "14:00", "noite" to "19:00")

data class WidgetSnapshot(
    val account: String,
    val updatedAt: Long,
    val day: LocalDate,
    val weekStart: Int,
    val locale: String,
    val weekdays: List<String>,
    val light: Palette,
    val dark: Palette,
    val mode: String,
    /** Face of the rhythm period labels in this theme: "serif" (Literata, Tinta) or "sans". */
    val rhythmLabel: String,
    val labels: Map<String, String>,
    val rhythm: Rhythm?,
    val tasksDate: LocalDate,
    val tasks: List<Item>,
    val tasksColor: SourceColor,
    val upcomingTasks: List<Item>,
    /** Practices with a reminder from the other visible rhythms, each with its [Item.date]. */
    val rhythmReminders: List<Item> = emptyList(),
    /** Dated notices with their text ready (bills, exams), from nativeNotices.ts. */
    val notices: List<Notice> = emptyList(),
    val events: List<Event>,
    /** Open items from past days not already in [tasks]; meaningful only while [day] is today. */
    val behind: Int = 0,
    val workout: Workout?,
    val shopping: Shopping?,
    val picker: Picker?,
    val notify: Notify,
    /** Account streak for the evening risk notice (0 = hidden or unknown), and whether the
     *  snapshot's day had already counted when it was built (nativeWidgets.ts). */
    val accountStreak: Int = 0,
    val accountCredited: Boolean = false,
    val accountStreakDay: LocalDate = day,
) {
    /** What this device may announce (nativeNotifyPrefs.ts). */
    /** [checkins]: "HH:MM" per period (manha, tarde, noite), absent when that check-in is off. */
    data class Notify(
        val rhythm: Boolean, val tasks: Boolean, val summary: String?, val away: Boolean,
        val checkins: Map<String, String> = emptyMap(), val complete: Boolean = false,
    )
    data class WorkoutEntry(
        val id: String, val name: String, val sets: Int, val load: Double?, val unit: String?, val reps: String?,
        val restSec: Int?, val setKeys: List<String>, val setsDone: List<Boolean>,
    )
    data class Session(val key: String, val title: String, val letter: String, val done: Boolean, val focus: String?, val exercises: List<String>, val entries: List<WorkoutEntry>)
    data class Workout(val sourceId: String, val title: String, val color: SourceColor, val sequence: Boolean, val date: LocalDate, val lastDate: LocalDate?, val sessions: List<Session>)
    data class ShopItem(val key: String, val title: String, val qty: Int, val price: Double, val done: Boolean)
    data class Shopping(val sourceId: String, val title: String, val color: SourceColor, val currency: String, val items: List<ShopItem>)
    data class Picker(val title: String, val items: List<Pair<String, String>>)

    data class Palette(
        val bg: Int, val surface: Int, val text: Int, val muted: Int, val accent: Int, val onAccent: Int,
        val border: Int, val divider: Int, val tones: Map<String, Int>,
        val textBright: Int = text, val bg2: Int = bg, val materialBorder: Int = border, val controlBorder: Int = border,
        val cats: List<Int> = emptyList(),
    ) {
        /** --cat-n (1-based), falling back to the accent. */
        fun cat(n: Int): Int = cats.getOrNull(n - 1) ?: accent
        fun tone(name: String?): Int = tones[name] ?: tones["livre"] ?: muted
    }
    data class Item(val key: String, val title: String, val done: Boolean, val time: String?, val moment: String?, val date: LocalDate? = null, val itemId: String = key, val remind: String? = null)
    data class Day(val date: LocalDate, val items: List<Item>)
    data class Notice(val key: String, val date: LocalDate, val at: String, val title: String, val body: String, val path: String)
    /** A source's color: the chosen hex, else --cat-n of the theme (sourceColor in sources.ts). */
    data class SourceColor(val hex: Int?, val cat: Int) {
        fun of(p: Palette): Int = hex ?: p.cat(cat)
    }
    data class Streak(val current: Int, val best: Int)
    data class Rhythm(
        val sourceId: String, val title: String, val color: SourceColor, val hideProgress: Boolean, val inToday: Boolean,
        val streak: Streak?, val days: List<Day>,
    )
    data class Event(
        val key: String, val title: String, val date: LocalDate, val start: String?, val end: String?,
        val allDay: Boolean, val done: Boolean, val tone: String?, val birthday: Boolean,
    )

    fun label(key: String): String = labels[key] ?: key

    fun accountCreditedOn(date: LocalDate): Boolean = date == accountStreakDay && accountCredited

    /** Rhythm lines for [date], if the snapshot covers it (two weeks from the week start). */
    fun rhythmOn(date: LocalDate): List<Item>? = rhythm?.days?.firstOrNull { it.date == date }?.items

    /** Days of the week that contains [date], starting at the account's first weekday. */
    fun weekOf(date: LocalDate): List<Day>? {
        val days = rhythm?.days ?: return null
        val offset = ((date.dayOfWeek.value % 7) - weekStart + 7) % 7
        val start = date.minusDays(offset.toLong())
        val week = (0L until 7L).map { start.plusDays(it) }
        return week.map { d -> days.firstOrNull { it.date == d } ?: return null }
    }

    fun tasksOn(date: LocalDate): List<Item>? = if (date == tasksDate) tasks else null

    fun upcoming(today: LocalDate, nowHhmm: String): List<Event> = events.filter {
        it.date > today || (it.date == today && (it.allDay || (it.end ?: it.start ?: "99:99") >= nowHhmm))
    }

    companion object {
        private fun color(value: String?, fallback: Int): Int = try {
            if (value.isNullOrEmpty()) fallback else android.graphics.Color.parseColor(value)
        } catch (_: IllegalArgumentException) { fallback }

        private fun palette(json: JSONObject, dark: Boolean): Palette {
            val text = color(json.optString("text"), if (dark) 0xFFECE8DE.toInt() else 0xFF161514.toInt())
            val tones = json.optJSONObject("tones") ?: JSONObject()
            return Palette(
                bg = color(json.optString("bg"), if (dark) 0xFF131518.toInt() else 0xFFF4F5F6.toInt()),
                surface = color(json.optString("surface"), if (dark) 0xFF20201E.toInt() else 0xFFFFFFFF.toInt()),
                text = text,
                muted = color(json.optString("muted"), text),
                accent = color(json.optString("accent"), text),
                onAccent = color(json.optString("onAccent"), if (dark) 0xFF171716.toInt() else 0xFFFFFFFF.toInt()),
                border = color(json.optString("border"), 0x2B161514),
                divider = color(json.optString("divider"), 0x16161514),
                tones = tones.keys().asSequence().associateWith { color(tones.optString(it), text) },
                textBright = color(json.optString("textBright"), text),
                bg2 = color(json.optString("bg2"), color(json.optString("bg"), text)),
                materialBorder = color(json.optString("materialBorder"), color(json.optString("border"), text)),
                controlBorder = color(json.optString("controlBorder"), color(json.optString("border"), text)),
                cats = json.optJSONArray("cats")?.let { a -> (0 until a.length()).map { color(a.optString(it), text) } } ?: emptyList(),
            )
        }

        private fun items(array: JSONArray?): List<Item> = (0 until (array?.length() ?: 0)).mapNotNull { i ->
            array!!.optJSONObject(i)?.let {
                Item(it.getString("key"), it.optString("title"), it.optBoolean("done"),
                    it.optString("time").ifEmpty { null }.takeUnless { _ -> it.isNull("time") },
                    it.optString("moment").ifEmpty { null }.takeUnless { _ -> it.isNull("moment") },
                    it.optString("date").ifEmpty { null }.takeUnless { _ -> it.isNull("date") }?.let { d -> runCatching { LocalDate.parse(d) }.getOrNull() },
                    it.optString("itemId").ifEmpty { it.getString("key") },
                    it.optString("remind").takeIf { r -> r.matches(Regex("\\d{2}:\\d{2}")) && !it.isNull("remind") })
            }
        }

        private fun sourceColor(json: JSONObject, fallbackCat: Int) = SourceColor(
            json.optString("color").takeIf { it.isNotEmpty() && !json.isNull("color") }?.let { runCatching { android.graphics.Color.parseColor(it) }.getOrNull() },
            json.optInt("cat", fallbackCat).coerceIn(1, 7),
        )

        fun parse(json: JSONObject): WidgetSnapshot {
            require(json.optInt("version") == 2) { "invalid_widget_snapshot" }
            val account = json.getString("account")
            require(account.isNotEmpty()) { "invalid_widget_snapshot" }
            val theme = json.getJSONObject("theme")
            val labels = json.optJSONObject("labels") ?: JSONObject()
            val rhythm = json.optJSONObject("rhythm")?.let { r ->
                val days = r.optJSONArray("days") ?: JSONArray()
                Rhythm(
                    r.getString("sourceId"), r.optString("title"), sourceColor(r, 1), r.optBoolean("hideProgress"), r.optBoolean("inToday", true),
                    r.optJSONObject("streak")?.let { Streak(it.optInt("current"), it.optInt("best")) },
                    (0 until days.length()).map { i ->
                        val d = days.getJSONObject(i)
                        Day(LocalDate.parse(d.getString("date")), items(d.optJSONArray("items")))
                    },
                )
            }
            val day = LocalDate.parse(json.getString("day"))
            val tasks = json.getJSONObject("tasks")
            val events = json.optJSONArray("events") ?: JSONArray()
            val weekdays = json.optJSONArray("weekdays")
            return WidgetSnapshot(
                account = account,
                updatedAt = json.optLong("updatedAt"),
                day = day,
                weekStart = json.optInt("weekStart", 1).coerceIn(0, 6),
                locale = json.optString("locale", "pt"),
                weekdays = (0 until 7).map { weekdays?.optString(it).orEmpty().ifEmpty { "·" } },
                light = palette(theme.getJSONObject("light"), false),
                dark = palette(theme.getJSONObject("dark"), true),
                mode = theme.optString("mode", "system"),
                rhythmLabel = theme.optString("rhythmLabel", "serif"),
                labels = labels.keys().asSequence().associateWith { labels.optString(it) },
                rhythm = rhythm,
                tasksDate = LocalDate.parse(tasks.getString("date")),
                tasks = items(tasks.optJSONArray("items")),
                tasksColor = sourceColor(tasks, 3),
                upcomingTasks = items(tasks.optJSONArray("upcoming")),
                rhythmReminders = items(json.optJSONArray("rhythmReminders")).filter { it.date != null && it.remind != null },
                notices = json.optJSONArray("notices").let { a ->
                    (0 until (a?.length() ?: 0)).mapNotNull { i ->
                        val n = a!!.optJSONObject(i) ?: return@mapNotNull null
                        val date = runCatching { LocalDate.parse(n.optString("date")) }.getOrNull() ?: return@mapNotNull null
                        val at = n.optString("at").takeIf { it.matches(Regex("\\d{2}:\\d{2}")) } ?: return@mapNotNull null
                        val path = n.optString("path").takeIf { it.matches(Regex("finance|source/[A-Za-z0-9_-]{1,64}")) } ?: "today"
                        Notice(n.optString("key").ifEmpty { return@mapNotNull null }, date, at, n.optString("title"), n.optString("body"), path)
                    }
                },
                behind = json.optInt("behind", 0).coerceAtLeast(0),
                accountStreak = json.optInt("accountStreak", 0).coerceAtLeast(0),
                accountCredited = json.optBoolean("accountCredited", false),
                accountStreakDay = runCatching { LocalDate.parse(json.optString("accountStreakDay")) }.getOrNull()
                    ?: day,
                workout = json.optJSONObject("workout")?.let { w ->
                    val sessions = w.optJSONArray("sessions") ?: JSONArray()
                    Workout(
                        w.getString("sourceId"), w.optString("title"), sourceColor(w, 2), w.optString("mode") == "sequence",
                        LocalDate.parse(w.getString("date")),
                        w.optString("lastDate").takeIf { it.isNotEmpty() && !w.isNull("lastDate") }?.let { runCatching { LocalDate.parse(it) }.getOrNull() },
                        (0 until sessions.length()).map { i ->
                            val s = sessions.getJSONObject(i)
                            val entries = s.optJSONArray("entries") ?: JSONArray()
                            val exercises = s.optJSONArray("exercises") ?: JSONArray()
                            Session(
                                s.getString("key"), s.optString("title"), s.optString("letter"), s.optBoolean("done"),
                                s.optString("focus").takeIf { it.isNotEmpty() && !s.isNull("focus") },
                                (0 until exercises.length()).map { exercises.optString(it) },
                                (0 until entries.length()).map { j ->
                                    val e = entries.getJSONObject(j)
                                    val keys = e.optJSONArray("setKeys") ?: JSONArray()
                                    val done = e.optJSONArray("setsDone") ?: JSONArray()
                                    WorkoutEntry(
                                        e.optString("id"), e.optString("name"), e.optInt("sets", 1),
                                        if (e.isNull("load") || !e.has("load")) null else e.optDouble("load"),
                                        e.optString("unit").takeIf { it.isNotEmpty() && !e.isNull("unit") },
                                        e.optString("reps").takeIf { it.isNotEmpty() && !e.isNull("reps") },
                                        if (e.isNull("restSec") || !e.has("restSec")) null else e.optInt("restSec"),
                                        (0 until keys.length()).map { keys.optString(it) },
                                        (0 until done.length()).map { done.optBoolean(it) },
                                    )
                                },
                            )
                        },
                    )
                },
                shopping = json.optJSONObject("shopping")?.let { sh ->
                    val items = sh.optJSONArray("items") ?: JSONArray()
                    Shopping(sh.getString("sourceId"), sh.optString("title"), sourceColor(sh, 2), sh.optString("currency", "BRL"),
                        (0 until items.length()).map { i ->
                            val it = items.getJSONObject(i)
                            ShopItem(it.getString("key"), it.optString("title"), it.optInt("qty", 1), it.optDouble("price", 0.0), it.optBoolean("done"))
                        })
                },
                notify = json.optJSONObject("notify").let { n ->
                    Notify(
                        n?.optBoolean("rhythm", true) ?: true,
                        n?.optBoolean("tasks", true) ?: true,
                        // Notifications only on request (#73): missing preferences never turn on the
                        // summary, the check-ins or the away notices.
                        n?.let { o -> o.optString("summary").takeIf { it.matches(Regex("\\d{2}:\\d{2}")) && !o.isNull("summary") } },
                        n?.optBoolean("away", false) ?: false,
                        n?.optJSONObject("checkins")?.let { c ->
                            DEFAULT_CHECKINS.keys.mapNotNull { period ->
                                c.optString(period).takeIf { !c.isNull(period) && it.matches(Regex("\\d{2}:\\d{2}")) }?.let { period to it }
                            }.toMap()
                        } ?: emptyMap(),
                        n?.optBoolean("complete", false) ?: false,
                    )
                },
                picker = json.optJSONObject("picker")?.let { p ->
                    val items = p.optJSONArray("items") ?: JSONArray()
                    Picker(p.optString("title"), (0 until items.length()).map { i -> items.getJSONObject(i).let { it.optString("id") to it.optString("title") } })
                },
                events = (0 until events.length()).map { i ->
                    val e = events.getJSONObject(i)
                    Event(
                        e.getString("key"), e.optString("title"), LocalDate.parse(e.getString("date")),
                        e.optString("start").ifEmpty { null }.takeUnless { _ -> e.isNull("start") },
                        e.optString("end").ifEmpty { null }.takeUnless { _ -> e.isNull("end") },
                        e.optBoolean("allDay"), e.optBoolean("done"),
                        e.optString("tone").ifEmpty { null }.takeUnless { _ -> e.isNull("tone") },
                        e.optBoolean("birthday"),
                    )
                },
            )
        }

        /** Sets the done flag of every line carrying [key] (a source_key is unique per occurrence). */
        fun applyDone(json: JSONObject, key: String, done: Boolean) {
            fun mark(array: JSONArray?) {
                for (i in 0 until (array?.length() ?: 0)) {
                    val item = array!!.optJSONObject(i) ?: continue
                    if (item.optString("key") == key) item.put("done", done)
                }
            }
            json.optJSONObject("rhythm")?.optJSONArray("days")?.let { days ->
                for (i in 0 until days.length()) mark(days.optJSONObject(i)?.optJSONArray("items"))
            }
            mark(json.optJSONObject("tasks")?.optJSONArray("items"))
            mark(json.optJSONObject("tasks")?.optJSONArray("upcoming"))
            mark(json.optJSONArray("events"))
            mark(json.optJSONArray("rhythmReminders"))
            mark(json.optJSONObject("shopping")?.optJSONArray("items"))
            json.optJSONObject("workout")?.optJSONArray("sessions")?.let { sessions ->
                for (i in 0 until sessions.length()) {
                    val session = sessions.optJSONObject(i) ?: continue
                    if (session.optString("key") == key) session.put("done", done)
                    val entries = session.optJSONArray("entries") ?: continue
                    for (j in 0 until entries.length()) {
                        val entry = entries.optJSONObject(j) ?: continue
                        val keys = entry.optJSONArray("setKeys") ?: continue
                        val flags = entry.optJSONArray("setsDone") ?: continue
                        for (k in 0 until keys.length()) if (keys.optString(k) == key) flags.put(k, done)
                    }
                }
            }
        }
    }
}
