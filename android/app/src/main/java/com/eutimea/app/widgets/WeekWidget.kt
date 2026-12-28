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

/**
 * Esta semana. 2x2: complete days, today's number large and the week (1d). Taller: the
 * rhythm grid, each practice across the seven days; only today's column can be marked (1e).
 */
class WeekWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            WeekContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun WeekContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp || size.height < 230.dp
    Shell(colors, size.width < 220.dp) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "rhythm")
        val rhythm = snapshot.rhythm
        val week = snapshot.weekOf(today)
        val items = snapshot.rhythmOn(today)
        val title = rhythm?.title?.ifBlank { null } ?: snapshot.label("rhythm")
        when {
            rhythm == null -> Column { BrandText(title, 15f, colors.text, 150); Message(snapshot.label("emptyRhythm"), colors, open) }
            week == null || items == null -> Column { BrandText(title, 15f, colors.text, 150); Message(snapshot.label("stale"), colors, open) }
            small || discreet -> CompleteDays(snapshot, title, rhythm, week, items, today, colors, open)
            else -> WeekGrid(snapshot, week, today, colors, open, size.height.value)
        }
    }
}

/** 1d: "Ritmo semanal", the number done today in Literata 38, "de 3 hoje", then the week at 14 dp. */
@Composable
private fun CompleteDays(snapshot: WidgetSnapshot, title: String, rhythm: WidgetSnapshot.Rhythm, week: List<WidgetSnapshot.Day>, items: List<WidgetSnapshot.Item>, today: LocalDate, colors: WidgetColors, open: Action) {
    Column(GlanceModifier.fillMaxSize().clickable(open)) {
        BrandText(title, 15f, colors.text, 150)
        Spacer(GlanceModifier.defaultWeight())
        if (!rhythm.hideProgress) {
            Row(verticalAlignment = Alignment.Bottom) {
                BrandText(items.count { it.done }.toString(), 38f, colors.bright, 80, weight = 400)
                Spacer(GlanceModifier.width(6.dp))
                Text(snapshot.fill("ofToday", "total" to items.size), style = TextStyle(color = colors.muted, fontSize = 13.sp),
                    modifier = GlanceModifier.padding(bottom = 8.dp))
            }
        }
        Spacer(GlanceModifier.defaultWeight())
        WeekMarks(snapshot, week, today, colors, dotDp = 12f, gapDp = 5f)
    }
}

/** 1e: practices × days. Marked = filled with ✓; today's column on --bg-2 and the only tappable one. */
@Composable
private fun WeekGrid(snapshot: WidgetSnapshot, week: List<WidgetSnapshot.Day>, today: LocalDate, colors: WidgetColors, open: Action, heightDp: Float) {
    val practices = week.flatMap { it.items }.distinctBy { it.itemId }
    val total = week.sumOf { it.items.size }
    val done = week.sumOf { d -> d.items.count { it.done } }
    Column(GlanceModifier.fillMaxSize()) {
        Column(GlanceModifier.fillMaxWidth().clickable(open)) {
            BrandText(snapshot.label("thisWeek"), 20f, colors.bright, 260, weight = 500)
            val range = "${shortDay(snapshot, week.first().date)} – ${shortDay(snapshot, week.last().date)}"
            val summary = if (snapshot.rhythm?.hideProgress == true) range else range + " · " + snapshot.fill("weekSummary", "done" to done, "total" to total)
            Text(summary, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
        }
        Spacer(GlanceModifier.height(8.dp))
        Row(GlanceModifier.fillMaxWidth().height(30.dp)) {
            week.forEach { day ->
                val isToday = day.date == today
                Column(GlanceModifier.defaultWeight(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(weekdayShort(snapshot, day.date), style = TextStyle(color = if (isToday) colors.text else colors.muted, fontSize = 12.sp,
                        fontWeight = if (isToday) FontWeight.Bold else FontWeight.Normal, textAlign = TextAlign.Center))
                    Text(day.date.dayOfMonth.toString(), style = TextStyle(color = colors.muted, fontSize = 10.sp, textAlign = TextAlign.Center))
                }
            }
        }
        Divider(colors)
        val entries = practices.map { practice ->
            Entry(62, true) {
                Column(GlanceModifier.fillMaxWidth().height(62.dp)) {
                    Spacer(GlanceModifier.height(6.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(practice.title, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 15.sp))
                        Spacer(GlanceModifier.width(6.dp))
                        Text(cadence(snapshot, week, practice), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
                    }
                    Row(GlanceModifier.fillMaxWidth().height(34.dp), verticalAlignment = Alignment.CenterVertically) {
                        week.forEach { day ->
                            val line = day.items.firstOrNull { it.itemId == practice.itemId }
                            val isToday = day.date == today
                            Box(
                                GlanceModifier.defaultWeight().height(34.dp)
                                    .background(if (isToday) colors.bg2 else Clear).cornerRadius(10.dp)
                                    .let { if (isToday && line != null) it.clickable(toggle(line.key, !line.done)) else it },
                                contentAlignment = Alignment.Center,
                            ) {
                                if (line != null) GridMark(line.done, colors)
                            }
                        }
                    }
                }
            }
        }
        val (shown, hidden) = fit(entries, inner(heightDp) - 92)
        Entries(shown)
        if (hidden > 0) More(hidden, colors, open)
    }
}

@Composable
private fun GridMark(done: Boolean, colors: WidgetColors) {
    Box(GlanceModifier.size(22.dp), contentAlignment = Alignment.Center) {
        if (done) {
            androidx.glance.Image(androidx.glance.ImageProvider(com.eutimea.app.R.drawable.widget_check_fill), null, GlanceModifier.size(22.dp),
                colorFilter = androidx.glance.ColorFilter.tint(colors.bright))
            androidx.glance.Image(androidx.glance.ImageProvider(com.eutimea.app.R.drawable.widget_check_mark), null, GlanceModifier.size(14.dp),
                colorFilter = androidx.glance.ColorFilter.tint(colors.bg))
        } else {
            androidx.glance.Image(androidx.glance.ImageProvider(com.eutimea.app.R.drawable.widget_check_ring), null, GlanceModifier.size(22.dp),
                colorFilter = androidx.glance.ColorFilter.tint(colors.border))
        }
    }
}

/** "todo dia · Manhã", or the weekdays it falls on. */
private fun cadence(snapshot: WidgetSnapshot, week: List<WidgetSnapshot.Day>, practice: WidgetSnapshot.Item): String {
    val days = week.filter { d -> d.items.any { it.itemId == practice.itemId } }
    val when_ = if (days.size == 7) snapshot.label("everyDay") else days.joinToString(", ") { weekdayShort(snapshot, it.date).lowercase(localeOf(snapshot)) }
    return if (practice.moment != null) "$when_ · ${snapshot.label(practice.moment)}" else when_
}
