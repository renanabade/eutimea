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

/** Inner height after the 1 dp edge and 13 dp padding. */
internal fun inner(px: Float) = px - 28f

/**
 * Ritmo semanal, the rhythm card of the Today screen on the home screen.
 * 2x2: the next practice and "Feito". 4x2: every period on a strip, the practices of one of
 * them below and the day summary. 4x3 and up: the card itself, summary and week on top, the
 * periods stacked. Anything picked on the widget follows the day again once the period changes.
 */
class RhythmWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: androidx.glance.state.GlanceStateDefinition<*> = androidx.glance.state.PreferencesGlanceStateDefinition
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            RhythmContent(snapshot, isKeyguard())
        }
    }
}

// The period picked on the strip lasts while the day and the period of now stay the same.
private val ChosenPeriod = androidx.datastore.preferences.core.stringPreferencesKey("period")
private val PeriodParam = androidx.glance.action.ActionParameters.Key<String>("period")

class ChoosePeriodAction : androidx.glance.appwidget.action.ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: androidx.glance.action.ActionParameters) {
        val period = parameters[PeriodParam] ?: return
        androidx.glance.appwidget.state.updateAppWidgetState(context, glanceId) { it[ChosenPeriod] = "${LocalDate.now()}|${currentMoment()}|$period" }
        EutimeaWidgets.redraw(context, glanceId)
    }
}
private fun choosePeriod(moment: String?) = androidx.glance.appwidget.action.actionRunCallback<ChoosePeriodAction>(
    androidx.glance.action.actionParametersOf(PeriodParam to (moment ?: "none")))

@Composable
private fun RhythmContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp
    Shell(colors, small) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "rhythm")
        val rhythm = snapshot.rhythm
        val items = snapshot.rhythmOn(today)
        val title = rhythm?.title?.ifBlank { null } ?: snapshot.label("rhythm")
        when {
            rhythm == null -> Column { RhythmTitle(title, colors, open); Message(snapshot.label("emptyRhythm"), colors, open) }
            items == null -> Column { RhythmTitle(title, colors, open); Message(snapshot.label("stale"), colors, open) }
            discreet -> DiscreetCount(snapshot, items, colors, open)
            small -> NextPractice(snapshot, items, colors, open, size.width.value)
            size.height < 230.dp -> PeriodStrip(snapshot, rhythm, items, today, colors, open, size.width.value, size.height.value)
            else -> Card(snapshot, rhythm, items, today, colors, open, size.width.value, size.height.value)
        }
    }
}

@Composable
private fun RhythmTitle(title: String, colors: WidgetColors, open: Action) {
    Row(GlanceModifier.height(26.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        BrandText(title, 17f, colors.text, 200)
    }
}

/**
 * 4x2 (2026-10-07 design, "Widgets do eutimea"): title with ‹ period › on the right, the
 * practices of that period with the check on the left, and the week as bars with today's count.
 */
@Composable
private fun PeriodStrip(snapshot: WidgetSnapshot, rhythm: WidgetSnapshot.Rhythm, items: List<WidgetSnapshot.Item>, today: LocalDate, colors: WidgetColors, open: Action, widthDp: Float, heightDp: Float) {
    val title = rhythm.title.ifBlank { snapshot.label("rhythm") }
    val groups = groupByMoment(items)
    val stored = androidx.glance.currentState<androidx.datastore.preferences.core.Preferences>()[ChosenPeriod]
        ?.split("|")?.takeIf { it.size == 3 && it[0] == today.toString() && it[1] == currentMoment() }?.get(2)
    val chosen = groups.firstOrNull { (m, _) -> (m ?: "none") == stored }
        ?: periodOfNow(items)?.let { now -> groups.first { it.first == now.first } }
        ?: groups.firstOrNull { it.first == currentMoment() }
        ?: groups.lastOrNull()
    Column(GlanceModifier.fillMaxSize()) {
        Row(GlanceModifier.fillMaxWidth().height(32.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, maxLines = 1, modifier = GlanceModifier.defaultWeight().clickable(open),
                style = TextStyle(color = colors.bright, fontSize = 15.sp, fontWeight = FontWeight.Bold))
            if (chosen != null && groups.size > 1) {
                val at = groups.indexOf(chosen)
                StepButton(com.eutimea.app.R.drawable.widget_chevron_left, snapshot.label("periodPrev"), colors, choosePeriod(groups[(at - 1 + groups.size) % groups.size].first))
                Text(snapshot.label(chosen.first ?: "none").lowercase(localeOf(snapshot)), maxLines = 1,
                    modifier = GlanceModifier.width(52.dp),
                    style = TextStyle(color = colors.dn { it.tone(toneOf(chosen.first)) }, fontSize = 13.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center))
                StepButton(com.eutimea.app.R.drawable.widget_chevron_right, snapshot.label("periodNext"), colors, choosePeriod(groups[(at + 1) % groups.size].first))
            } else if (chosen != null) {
                Text(snapshot.label(chosen.first ?: "none").lowercase(localeOf(snapshot)), maxLines = 1,
                    style = TextStyle(color = colors.dn { it.tone(toneOf(chosen.first)) }, fontSize = 13.sp, fontWeight = FontWeight.Medium))
            }
        }
        if (chosen == null) { Message(snapshot.label("emptyRhythm"), colors, open); return@Column }
        val (moment, lines) = chosen
        val past = isPast(moment)
        val footer = 26
        // The periods after the chosen one fill what room is left, each under its name.
        val later = groups.drop(groups.indexOf(chosen) + 1)
        val entries = lines.map { line ->
            Entry(36, true) { CheckLine(line, colors, toneOf(line.moment), past && !line.done, meta = line.time) }
        } + later.flatMap { (m, more) ->
            listOf(Entry(26, false) { PeriodLabel(snapshot, m, colors) }) +
                more.map { line -> Entry(36, true) { CheckLine(line, colors, toneOf(line.moment), meta = line.time) } }
        }
        val (shown, hidden) = fit(entries, inner(heightDp) - 32 - footer, footerDp = 0)
        Entries(shown)
        Spacer(GlanceModifier.defaultWeight())
        Row(GlanceModifier.fillMaxWidth().height(footer.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
            snapshot.weekOf(today)?.let { WeekBars(it, today, colors, (widthDp * 0.42f).coerceIn(96f, 170f)) }
            Spacer(GlanceModifier.width(10.dp))
            val count = if (rhythm.hideProgress) "" else snapshot.fill("todayCount", "done" to items.count { it.done }, "total" to items.size)
            val streak = if (rhythm.hideProgress) null else streakText(snapshot)
            Text(listOfNotNull(count.ifBlank { null }, streak, if (hidden > 0) "+$hidden" else null).joinToString(" · "), maxLines = 1,
                modifier = GlanceModifier.defaultWeight(),
                style = TextStyle(color = colors.muted, fontSize = 12.sp, textAlign = TextAlign.End))
        }
    }
}

@Composable
private fun PeriodLabel(snapshot: WidgetSnapshot, moment: String?, colors: WidgetColors) {
    Row(GlanceModifier.fillMaxWidth().height(26.dp), verticalAlignment = Alignment.Bottom) {
        Text(snapshot.label(moment ?: "none").lowercase(localeOf(snapshot)), maxLines = 1,
            style = TextStyle(color = colors.dn { it.tone(toneOf(moment)) }, fontSize = 12.sp, fontWeight = FontWeight.Medium))
    }
}

@Composable
private fun StepButton(icon: Int, label: String, colors: WidgetColors, action: Action) {
    Box(GlanceModifier.size(32.dp).cornerRadius(16.dp).clickable(action), contentAlignment = Alignment.Center) {
        androidx.glance.Image(androidx.glance.ImageProvider(icon), label, GlanceModifier.size(16.dp), colorFilter = androidx.glance.ColorFilter.tint(colors.muted))
    }
}

/** One period on the strip: its icon in its tone, and ✓ beside it once it is done. The chosen one is tinted. */
@Composable
private fun androidx.glance.layout.RowScope.PeriodTab(moment: String?, lines: List<WidgetSnapshot.Item>, chosen: Boolean, colors: WidgetColors) {
    val toneName = toneOf(moment)
    val settled = lines.all { it.done }
    Row(
        GlanceModifier.defaultWeight().height(30.dp).cornerRadius(8.dp)
            .background(if (chosen) colors.dn { mix(it.tone(toneName), it.surface, 0.1f) } else colors.surface)
            .clickable(choosePeriod(moment)),
        verticalAlignment = Alignment.CenterVertically, horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PeriodIcon(moment, colors.dn { mix(it.tone(toneName), it.surface, 0.88f) }, 18.dp)
        if (settled) {
            Spacer(GlanceModifier.width(4.dp))
            androidx.glance.Image(androidx.glance.ImageProvider(com.eutimea.app.R.drawable.widget_check_thin), null,
                GlanceModifier.size(15.dp), colorFilter = androidx.glance.ColorFilter.tint(colors.tone(toneName)))
        }
    }
}

/** 4x3 and up: the Today card. Title; summary and week; the periods stacked with dividers. */
@Composable
private fun Card(snapshot: WidgetSnapshot, rhythm: WidgetSnapshot.Rhythm, items: List<WidgetSnapshot.Item>, today: LocalDate, colors: WidgetColors, open: Action, widthDp: Float, heightDp: Float) {
    val title = rhythm.title.ifBlank { snapshot.label("rhythm") }
    Column(GlanceModifier.fillMaxSize()) {
        Row(GlanceModifier.fillMaxWidth().height(28.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
            RhythmHeading(snapshot, colors, (widthDp - 205).toInt().coerceAtLeast(80))
            Spacer(GlanceModifier.defaultWeight())
            snapshot.weekOf(today)?.let { WeekMarks(snapshot, it, today, colors) }
        }
        Row(GlanceModifier.fillMaxWidth().height(28.dp), verticalAlignment = Alignment.CenterVertically) {
            if (!rhythm.hideProgress && items.isNotEmpty()) RhythmSummary(snapshot, items, colors, open, (widthDp / 2).toInt(), short = true)
            Spacer(GlanceModifier.defaultWeight())
            streakText(snapshot)?.let { StreakLine(it, colors, open) }
        }
        Divider(colors)
        if (items.isEmpty()) { Message(snapshot.label("emptyRhythm"), colors, open); return@Column }
        val now = currentMoment()
        fun card(fold: Boolean) = groupByMoment(items).flatMapIndexed { index, (moment, lines) ->
            val past = isPast(moment)
            val settled = lines.all { it.done }
            val folded = fold && moment != now && settled
            listOfNotNull(
                if (index > 0) Entry(1, false) { Divider(colors) } else null,
                Entry(30, folded) {
                    Spacer(GlanceModifier.height(8.dp))
                    RhythmPeriodLabel(snapshot, moment, colors, settled = settled, now = moment == now, past = past)
                },
            ) + if (folded) emptyList() else lines.map { line ->
                Entry(40, true) { RhythmLine(line, colors, past && !line.done, maxWidthDp = (widthDp - 80).toInt()) }
            }
        }
        val available = inner(heightDp) - 28 - 28 - 1
        val full = card(fold = false)
        val entries = if (full.sumOf { it.height } <= available) full else card(fold = true)
        val (shown, hidden) = fit(entries, available)
        Entries(shown)
        if (hidden > 0) More(hidden, colors, open)
    }
}

/** 2x2: one practice and a button. Marking it brings the next one. */
@Composable
private fun NextPractice(snapshot: WidgetSnapshot, items: List<WidgetSnapshot.Item>, colors: WidgetColors, open: Action, widthDp: Float) {
    val period = periodOfNow(items)
    val next = period?.second?.firstOrNull { !it.done }
    Column(GlanceModifier.fillMaxSize()) {
        if (items.isEmpty()) { Message(snapshot.label("emptyRhythm"), colors, open); return@Column }
        if (period == null || next == null) {
            RhythmTitle(snapshot.rhythm?.title?.ifBlank { null } ?: snapshot.label("rhythm"), colors, open)
            Spacer(GlanceModifier.defaultWeight())
            BrandText(snapshot.label("allRhythmDone"), 16f, colors.bright, (widthDp - 30).toInt(), Face.INSTRUMENT, 430)
            Spacer(GlanceModifier.defaultWeight())
            return@Column
        }
        val (moment, _) = period
        Box(GlanceModifier.clickable(open)) {
            RhythmPeriodLabel(snapshot, moment, colors, settled = false, now = moment == currentMoment(), past = false, sizeSp = 12f)
        }
        Spacer(GlanceModifier.height(10.dp))
        Text(next.title, maxLines = 2, modifier = GlanceModifier.clickable(open), style = TextStyle(color = colors.bright, fontSize = 18.sp))
        Spacer(GlanceModifier.defaultWeight())
        ActionButton(snapshot.label("doneButton"), colors, toggle(next.key, true))
    }
}

/** Lock screen: counts only (1t). */
@Composable
private fun DiscreetCount(snapshot: WidgetSnapshot, items: List<WidgetSnapshot.Item>, colors: WidgetColors, open: Action) {
    Column(GlanceModifier.fillMaxSize().clickable(open)) {
        BrandText(snapshot.label("rhythm"), 14f, colors.text, 160)
        Spacer(GlanceModifier.defaultWeight())
        BrandText("${items.count { it.done }}/${items.size}", 30f, colors.bright, 160, weight = 500)
        Text(snapshot.label("practicesToday"), style = TextStyle(color = colors.muted, fontSize = 13.sp))
    }
}

/** "10 dias seguidos": a quiet line, the number in the body face like the rest. */
@Composable
private fun StreakLine(text: String, colors: WidgetColors, open: Action) {
    Row(GlanceModifier.height(22.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        BrandText(text, 13.5f, colors.muted, 200, Face.INSTRUMENT, 500)
    }
}
