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
import com.eutimea.app.R

/** Tarefas. 2x2: how many are left and the first one (1m). 4x2 and up (2026-10-07 design): the open list, then the coming days, scrolling. */
class TasksWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            TasksContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun TasksContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp
    Shell(colors, small) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "tasks")
        val color: Ink = { snapshot.tasksColor.of(it) }
        val tasks = snapshot.tasksOn(today)
        val open_ = tasks?.filter { !it.done } ?: emptyList()
        // Rolled to a new day without the app: yesterday's "upcoming" for today now counts as due.
        val upcoming = snapshot.upcomingTasks.filter { !it.done && it.date != null && it.date > today }
        Column(GlanceModifier.fillMaxSize()) {
            if (small || discreet) {
                Row(GlanceModifier.fillMaxWidth().height(22.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                    androidx.glance.Image(androidx.glance.ImageProvider(R.drawable.widget_source_tasks), null, GlanceModifier.size(16.dp),
                        colorFilter = androidx.glance.ColorFilter.tint(colors.dn(color)))
                    Spacer(GlanceModifier.width(6.dp))
                    BrandText(snapshot.label("tasks"), 15f, colors.text, 120)
                }
                if (tasks == null) { Message(snapshot.label("stale"), colors, open); return@Column }
                Spacer(GlanceModifier.height(6.dp))
                Row(GlanceModifier.clickable(open), verticalAlignment = Alignment.Bottom) {
                    BrandText(open_.size.toString(), 34f, colors.bright, 80, weight = 400)
                    Spacer(GlanceModifier.width(6.dp))
                    Text(snapshot.label(if (discreet) "tasksOpen" else "forToday"), style = TextStyle(color = colors.muted, fontSize = 13.sp),
                        modifier = GlanceModifier.padding(bottom = 7.dp))
                }
                Spacer(GlanceModifier.defaultWeight())
                val first = open_.firstOrNull()
                if (!discreet && first != null) {
                    Row(GlanceModifier.fillMaxWidth().clickable(toggle(first.key, true)), verticalAlignment = Alignment.CenterVertically) {
                        Check(false, { p -> mix(p.muted, p.surface, 0.55f) }, colors, 20.dp)
                        Spacer(GlanceModifier.width(8.dp))
                        Text(first.title, maxLines = 2, style = TextStyle(color = colors.bright, fontSize = 14.sp))
                    }
                }
                return@Column
            }
            WidgetHeader(snapshot.label("tasks"), colors, open, sub = when { tasks == null -> null; open_.size == 1 -> snapshot.label("openOne"); else -> snapshot.fill("openCount", "n" to open_.size) },
                plus = open, plusLabel = snapshot.label("newTask"))
            if (tasks == null) { Message(snapshot.label("stale"), colors, open); return@Column }
            val rows = open_ + upcoming
            if (rows.isEmpty()) { Message(snapshot.label("noTasks"), colors, open); return@Column }
            androidx.glance.appwidget.lazy.LazyColumn(GlanceModifier.fillMaxWidth().defaultWeight()) {
                items(rows.size) { i -> ListRow { TaskLine(snapshot, rows[i], today, color, colors, divider = i < rows.lastIndex) } }
            }
        }
    }
}

/** One task: the ring to mark it, the title and, under it, its day and time; due ones in the list color. */
@Composable
private fun TaskLine(snapshot: WidgetSnapshot, task: WidgetSnapshot.Item, today: LocalDate, color: Ink, colors: WidgetColors, divider: Boolean) {
    val locale = localeOf(snapshot)
    val day = when (task.date) {
        null -> null
        today -> snapshot.label("today").lowercase(locale)
        today.plusDays(1) -> snapshot.label("tomorrow").lowercase(locale)
        else -> dayCaption(snapshot, task.date)
    }
    val meta = listOfNotNull(day, task.remind).joinToString(" · ").ifBlank { null }
    val due = task.date != null && !task.date.isAfter(today)
    Column(GlanceModifier.fillMaxWidth()) {
        Row(GlanceModifier.fillMaxWidth().height(48.dp).clickable(toggle(task.key, !task.done)), verticalAlignment = Alignment.CenterVertically) {
            Check(task.done, color, colors, 20.dp)
            Spacer(GlanceModifier.width(12.dp))
            Column(GlanceModifier.defaultWeight()) {
                Text(task.title, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 15.sp))
                if (meta != null) Text(meta, maxLines = 1, style = TextStyle(color = if (due) colors.dn(color) else colors.muted, fontSize = 12.sp))
            }
        }
        if (divider) Divider(colors)
    }
}
