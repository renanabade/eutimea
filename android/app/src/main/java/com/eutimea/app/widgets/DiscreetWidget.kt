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
import androidx.glance.ColorFilter
import androidx.glance.Image
import androidx.glance.ImageProvider
import com.eutimea.app.R
import java.time.LocalTime
import java.time.format.DateTimeFormatter

/**
 * Discreto (1t): four blocks for the lock screen. Never a personal title, only counts, times
 * and the period name, always on the theme's dark palette. Tapping opens the app (unlock first).
 */
class DiscreetWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            DiscreetContent(snapshot)
        }
    }
}

@Composable
private fun DiscreetContent(snapshot: WidgetSnapshot?) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet = true)
    Box(GlanceModifier.fillMaxSize().systemCorners().background(colors.bg).padding(4.dp)) {
        if (snapshot == null) { Shell(colors, true) { SignedOut(context, colors) }; return@Box }
        val today = LocalDate.now()
        val items = snapshot.rhythmOn(today)
        val now = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))
        val next = snapshot.upcoming(today, now).firstOrNull { !it.done && !it.allDay }
        val period = items?.let { periodOfNow(it) }
        val tasks = snapshot.tasksOn(today)?.count { !it.done }
        Column(GlanceModifier.fillMaxSize()) {
            Row(GlanceModifier.fillMaxWidth().defaultWeight()) {
                Block(colors, openApp(context, "rhythm")) {
                    BrandText(snapshot.label("rhythm"), 13f, colors.text, 140)
                    Spacer(GlanceModifier.defaultWeight())
                    BrandText(items?.let { "${it.count { i -> i.done }}/${it.size}" } ?: "–", 26f, colors.bright, 140, weight = 500)
                    Text(snapshot.label("practicesToday"), style = TextStyle(color = colors.muted, fontSize = 12.sp))
                }
                Spacer(GlanceModifier.width(8.dp))
                Block(colors, openApp(context, "calendar")) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Image(ImageProvider(R.drawable.widget_source_calendar), null, GlanceModifier.size(13.dp), colorFilter = ColorFilter.tint(colors.muted))
                        Spacer(GlanceModifier.width(5.dp))
                        Text(snapshot.label("nextLower"), style = TextStyle(color = colors.muted, fontSize = 12.sp))
                    }
                    Spacer(GlanceModifier.defaultWeight())
                    BrandText(next?.start ?: "–", 26f, colors.bright, 140, weight = 500)
                    Text(next?.let { relativeDay(snapshot, it.date, today).lowercase(localeOf(snapshot)) } ?: snapshot.label("dayFree"),
                        style = TextStyle(color = colors.muted, fontSize = 12.sp))
                }
            }
            Spacer(GlanceModifier.height(8.dp))
            Row(GlanceModifier.fillMaxWidth().defaultWeight()) {
                Block(colors, openApp(context, "rhythm")) {
                    PeriodLabel(snapshot, period?.first ?: currentMoment(), colors, sizeSp = 12f)
                    Spacer(GlanceModifier.defaultWeight())
                    BrandText((period?.second?.count { !it.done } ?: 0).toString(), 26f, colors.bright, 140, weight = 500)
                    Text(snapshot.label("practiceNext"), style = TextStyle(color = colors.muted, fontSize = 12.sp))
                }
                Spacer(GlanceModifier.width(8.dp))
                Block(colors, openApp(context, "tasks")) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Image(ImageProvider(R.drawable.widget_source_tasks), null, GlanceModifier.size(13.dp), colorFilter = ColorFilter.tint(colors.muted))
                        Spacer(GlanceModifier.width(5.dp))
                        Text(snapshot.label("tasks").lowercase(localeOf(snapshot)), style = TextStyle(color = colors.muted, fontSize = 12.sp))
                    }
                    Spacer(GlanceModifier.defaultWeight())
                    BrandText(tasks?.toString() ?: "–", 26f, colors.bright, 140, weight = 500)
                    Text(snapshot.label("tasksOpen"), style = TextStyle(color = colors.muted, fontSize = 12.sp))
                }
            }
        }
    }
}

@Composable
private fun androidx.glance.layout.RowScope.Block(colors: WidgetColors, open: Action, content: @Composable () -> Unit) {
    val edge = colors.dn { flatten(withAlpha(it.materialBorder, 0.72f), it.surface) }
    Box(GlanceModifier.defaultWeight().fillMaxHeight().background(edge).cornerRadius(16.dp).padding(1.dp).clickable(open)) {
        Column(GlanceModifier.fillMaxSize().background(colors.surface).cornerRadius(15.dp).padding(12.dp)) { content() }
    }
}
