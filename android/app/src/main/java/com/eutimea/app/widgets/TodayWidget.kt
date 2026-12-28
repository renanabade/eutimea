package com.eutimea.app.widgets

import androidx.compose.runtime.getValue
import androidx.compose.runtime.collectAsState
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.time.LocalDate

/** Hoje: the day as one agenda list (2026-10-07 design). */
class TodayWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            TodayContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun TodayContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    Shell(colors, size.width < 220.dp) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "today")
        val items = snapshot.rhythmOn(today)
        if (discreet) {
            Column(GlanceModifier.fillMaxSize().clickable(open)) {
                BrandText(snapshot.label("today"), 15f, colors.text, 160, weight = 700)
                Spacer(GlanceModifier.defaultWeight())
                if (items != null) BrandText("${items.count { it.done }}/${items.size}", 26f, colors.bright, 160, weight = 500)
                Text(snapshot.label("practicesToday"), style = TextStyle(color = colors.muted, fontSize = 13.sp))
            }
            return@Shell
        }
        Agenda(snapshot, items.orEmpty(), today, colors, open, openApp(context, "tasks"))
    }
}

/** One line of the day: a practice or task to mark, or an event to read. */
private sealed class DayLine(val time: String?) {
    class Practice(val item: WidgetSnapshot.Item) : DayLine(null)
    class Task(val item: WidgetSnapshot.Item, time: String?) : DayLine(time)
    class Event(val event: WidgetSnapshot.Event) : DayLine(if (event.allDay) null else event.start)
}

/** Today, then tomorrow: practices of the period now and of any time, then events and timed tasks by the clock, then the rest. */
private fun dayLines(snapshot: WidgetSnapshot, practices: List<WidgetSnapshot.Item>, date: LocalDate, today: LocalDate): List<DayLine> {
    val events = snapshot.events.filter { it.date == date && !it.done }
    val tasks = (if (date == today) snapshot.tasks.filter { !it.done && (it.date == null || !it.date.isAfter(today)) } else snapshot.upcomingTasks.filter { it.date == date && !it.done })
    val timed = (events.filter { !it.allDay }.map { DayLine.Event(it) } + tasks.filter { it.remind != null }.map { DayLine.Task(it, it.remind) }).sortedBy { it.time }
    return practices.map { DayLine.Practice(it) } + events.filter { it.allDay }.map { DayLine.Event(it) } + timed + tasks.filter { it.remind == null }.map { DayLine.Task(it, null) }
}

/**
 * 4x2 and up (2026-10-07 design): "Hoje, qua 7 out" with the day's count and a + for a new task,
 * then one list that scrolls, like the system calendar's agenda: the practices of the period now,
 * events and timed tasks in clock order, then tomorrow under its own heading.
 */
@Composable
private fun Agenda(snapshot: WidgetSnapshot, rhythm: List<WidgetSnapshot.Item>, today: LocalDate, colors: WidgetColors, open: Action, newTask: Action) {
    // The period of now plus the practices for any time of the day, which belong to every period.
    val groups = groupByMoment(rhythm)
    val now = periodOfNow(rhythm) ?: groups.firstOrNull { it.first == currentMoment() }
    val period = listOfNotNull(now, groups.firstOrNull { it.first == null }.takeIf { it != now }).flatMap { it.second }
    val todayLines = dayLines(snapshot, period, today, today)
    val tomorrow = today.plusDays(1)
    val tomorrowLines = dayLines(snapshot, emptyList(), tomorrow, today)
    Column(GlanceModifier.fillMaxSize()) {
        WidgetHeader(snapshot.label("today") + ", " + dayCaption(snapshot, today), colors, open,
            note = if (rhythm.isNotEmpty()) "${rhythm.count { it.done }}/${rhythm.size}" else null, plus = newTask, plusLabel = snapshot.label("newTask"))
        if (todayLines.isEmpty() && tomorrowLines.isEmpty()) { Message(snapshot.label("freeToday"), colors, open); return@Column }
        androidx.glance.appwidget.lazy.LazyColumn(GlanceModifier.fillMaxWidth().defaultWeight()) {
            if (todayLines.isEmpty()) item { Message(snapshot.label("freeToday"), colors, open) }
            items(todayLines.size) { i -> ListRow { AgendaLine(snapshot, todayLines[i], colors) } }
            if (tomorrowLines.isNotEmpty()) {
                item {
                    Column(GlanceModifier.fillMaxWidth()) {
                        Spacer(GlanceModifier.height(6.dp))
                        Divider(colors)
                        Row(GlanceModifier.fillMaxWidth().height(34.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                            Text(snapshot.label("tomorrow") + ", " + dayCaption(snapshot, tomorrow), maxLines = 1,
                                style = TextStyle(color = colors.bright, fontSize = 15.sp, fontWeight = FontWeight.Bold))
                        }
                    }
                }
                items(tomorrowLines.size) { i -> ListRow { AgendaLine(snapshot, tomorrowLines[i], colors) } }
            }
        }
    }
}

@Composable
private fun AgendaLine(snapshot: WidgetSnapshot, line: DayLine, colors: WidgetColors) {
    when (line) {
        is DayLine.Practice -> CheckLine(line.item, colors, toneOf(line.item.moment), meta = line.item.time ?: snapshot.label(line.item.moment ?: "none").lowercase(localeOf(snapshot)))
        is DayLine.Task -> CheckLine(line.item, colors, "livre", meta = line.time)
        is DayLine.Event -> {
            val e = line.event
            val ink: Ink = if (e.tone != null && colors.hasTone(e.tone)) { p -> p.tone(e.tone) } else { p -> p.cat(5) }
            Row(GlanceModifier.fillMaxWidth().height(36.dp).clickable(openApp(LocalContext.current, "calendar")), verticalAlignment = Alignment.CenterVertically) {
                Spacer(GlanceModifier.width(8.dp))
                Box(GlanceModifier.width(3.dp).height(20.dp).cornerRadius(2.dp).background(colors.dn(ink))) {}
                Spacer(GlanceModifier.width(9.dp))
                if (!e.allDay && e.start != null) {
                    Text(e.start, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 14.sp, fontWeight = FontWeight.Bold))
                    Spacer(GlanceModifier.width(8.dp))
                }
                Text(e.title, maxLines = 1, modifier = GlanceModifier.defaultWeight(), style = TextStyle(color = colors.bright, fontSize = 15.sp))
                if (e.allDay) Text(snapshot.label("allDay"), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
            }
        }
    }
}
