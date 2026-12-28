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
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.ColorFilter
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.currentState
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import com.eutimea.app.R
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

private fun nowHhmm() = LocalTime.now().format(DateTimeFormatter.ofPattern("HH:mm"))

/** Calendar color: the event's tone when it has one, else --cat-5 as on the Today card. */
private fun eventColor(colors: WidgetColors, event: WidgetSnapshot.Event): Ink =
    if (event.tone != null && colors.hasTone(event.tone)) { p -> p.tone(event.tone) } else { p -> p.cat(5) }

// Day picked inside a widget: widget state only, it never changes data (README, Interações).
val SelectedDay = stringPreferencesKey("selected_day")
private val DayParam = ActionParameters.Key<String>("day")

/** Redraws only the widget that was tapped (the id belongs to one provider). */
class SelectDayAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val day = parameters[DayParam] ?: return
        // Remember when it was picked: on another day the widget follows today again.
        updateAppWidgetState(context, glanceId) { it[SelectedDay] = "${LocalDate.now()}|$day" }
        EutimeaWidgets.redraw(context, glanceId)
    }
}
private fun selectDay(date: LocalDate) =
    actionRunCallback<SelectDayAction>(actionParametersOf(DayParam to date.toString()))

@Composable
private fun selectedDay(today: LocalDate, valid: (LocalDate) -> Boolean): LocalDate {
    val stored = currentState<Preferences>()[SelectedDay]?.split("|")?.takeIf { it.size == 2 && it[0] == today.toString() } ?: return today
    return runCatching { LocalDate.parse(stored[1]) }.getOrNull()?.takeIf(valid) ?: today
}

/** Calendário. 2x2: the next event, time large (1h). 4x2/4x3: the agenda by day. 4x4: the month (1j). */
class CalendarWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            CalendarContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun CalendarContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp
    Shell(colors, small) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "calendar")
        when {
            small || discreet -> NextEvent(snapshot, today, colors, open, discreet)
            size.height < 330.dp -> EventAgenda(snapshot, today, colors, open)
            else -> Month(snapshot, today, colors, open, size.height.value)
        }
    }
}

/** 1h: "próximo", the time in Literata 36, the name, "até 11:15". On the lock screen, no name. */
@Composable
private fun NextEvent(snapshot: WidgetSnapshot, today: LocalDate, colors: WidgetColors, open: Action, discreet: Boolean) {
    val next = snapshot.upcoming(today, nowHhmm()).firstOrNull { !it.done }
    Column(GlanceModifier.fillMaxSize().clickable(open)) {
        Row(GlanceModifier.height(20.dp), verticalAlignment = Alignment.CenterVertically) {
            Image(ImageProvider(R.drawable.widget_source_calendar), null, GlanceModifier.size(15.dp), colorFilter = ColorFilter.tint(colors.cat(5)))
            Spacer(GlanceModifier.width(6.dp))
            Text(if (next == null || next.date == today) snapshot.label("nextLower") else relativeDay(snapshot, next.date, today).lowercase(localeOf(snapshot)),
                maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 13.sp))
        }
        Spacer(GlanceModifier.defaultWeight())
        if (next == null) {
            BrandText(snapshot.label("dayFree"), 22f, colors.bright, 150, weight = 500)
            Text(snapshot.label("emptyEvents"), maxLines = 2, style = TextStyle(color = colors.muted, fontSize = 12.sp))
            Spacer(GlanceModifier.defaultWeight())
            return@Column
        }
        BrandText(if (next.allDay) snapshot.label("allDay") else next.start ?: "", if (next.allDay) 24f else 36f, colors.bright, 150, weight = 400)
        if (!discreet) Text(next.title, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 17.sp))
        Spacer(GlanceModifier.defaultWeight())
        if (next.end != null && !next.allDay) Text(snapshot.fill("until", "time" to next.end), style = TextStyle(color = colors.muted, fontSize = 13.sp))
    }
}

/** One line when space is short: the bar, the time, the title. */
@Composable
private fun EventLineCompact(snapshot: WidgetSnapshot, event: WidgetSnapshot.Event, colors: WidgetColors, open: Action) {
    Row(GlanceModifier.fillMaxWidth().height(30.dp).padding(vertical = 4.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.width(3.dp).fillMaxHeight().cornerRadius(2.dp).background(colors.dn(eventColor(colors, event)))) {}
        Spacer(GlanceModifier.width(10.dp))
        Text(eventTime(snapshot, event).substringBefore("–"), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 13.sp))
        Spacer(GlanceModifier.width(8.dp))
        Text(event.title, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 15.sp))
    }
}

/** An event as the calendar screen draws it: a bar in its color, the time above the title. */
@Composable
private fun EventBlock(snapshot: WidgetSnapshot, event: WidgetSnapshot.Event, colors: WidgetColors, open: Action) {
    val color = eventColor(colors, event)
    Row(GlanceModifier.fillMaxWidth().height(EVENT_DP.dp).padding(vertical = 3.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.width(3.dp).fillMaxHeight().cornerRadius(2.dp).background(colors.dn(color))) {}
        Spacer(GlanceModifier.width(10.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(eventTime(snapshot, event), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
            Text(event.title, maxLines = 1, style = TextStyle(
                color = if (event.done) colors.muted else colors.bright, fontSize = 16.sp,
                textDecoration = if (event.done) androidx.glance.text.TextDecoration.LineThrough else androidx.glance.text.TextDecoration.None))
        }
    }
}
private const val EVENT_DP = 44


/**
 * 4x2/4x3 (2026-10-07 design): an agenda like the system calendar's. Today's events, then each
 * coming day under its own heading, scrolling; "+" opens the calendar.
 */
@Composable
private fun EventAgenda(snapshot: WidgetSnapshot, today: LocalDate, colors: WidgetColors, open: Action) {
    val todays = snapshot.events.filter { it.date == today }
    val ahead = snapshot.events.filter { it.date > today }.groupBy { it.date }.toSortedMap()
    Column(GlanceModifier.fillMaxSize()) {
        WidgetHeader(snapshot.label("today") + ", " + dayCaption(snapshot, today), colors, open, plus = open, plusLabel = snapshot.label("newEvent"))
        if (todays.isEmpty() && ahead.isEmpty()) { Message(snapshot.label("emptyEvents"), colors, open); return@Column }
        androidx.glance.appwidget.lazy.LazyColumn(GlanceModifier.fillMaxWidth().defaultWeight()) {
            if (todays.isEmpty()) item { Message(snapshot.label("dayFree"), colors, open) }
            items(todays.size) { i -> ListRow { EventRow(snapshot, todays[i], colors, open) } }
            ahead.forEach { (date, events) ->
                item {
                    Column(GlanceModifier.fillMaxWidth()) {
                        Spacer(GlanceModifier.height(6.dp))
                        Divider(colors)
                        Row(GlanceModifier.fillMaxWidth().height(34.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                            Text(if (date == today.plusDays(1)) snapshot.label("tomorrow") + ", " + dayCaption(snapshot, date) else dayCaption(snapshot, date),
                                maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 14.sp, fontWeight = FontWeight.Bold))
                        }
                    }
                }
                items(events.size) { i -> ListRow { EventRow(snapshot, events[i], colors, open) } }
            }
        }
    }
}

/** An event in the agenda: the bar in its color, the title, and the time under it. */
@Composable
private fun EventRow(snapshot: WidgetSnapshot, event: WidgetSnapshot.Event, colors: WidgetColors, open: Action) {
    Row(GlanceModifier.fillMaxWidth().height(46.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.width(3.dp).height(30.dp).cornerRadius(2.dp).background(colors.dn(eventColor(colors, event)))) {}
        Spacer(GlanceModifier.width(10.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(event.title, maxLines = 1, style = TextStyle(
                color = if (event.done) colors.muted else colors.bright, fontSize = 15.sp,
                textDecoration = if (event.done) androidx.glance.text.TextDecoration.LineThrough else androidx.glance.text.TextDecoration.None))
            Text(eventTime(snapshot, event).replace("–", " – ").lowercase(localeOf(snapshot)), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
        }
    }
}

/** 1j: the month, a dot on days with events; tapping a day swaps the list below. */
@Composable
private fun Month(snapshot: WidgetSnapshot, today: LocalDate, colors: WidgetColors, open: Action, heightDp: Float) {
    val first = today.withDayOfMonth(1)
    val start = first.minusDays((((first.dayOfWeek.value % 7) - snapshot.weekStart + 7) % 7).toLong())
    val weeks = ((ChronoUnit.DAYS.between(start, first.plusMonths(1)) + 6) / 7).toInt()
    val dayRow = 30
    val selected = selectedDay(today) { it.month == today.month && it.year == today.year }
    val byDay = snapshot.events.groupBy { it.date }
    val locale = localeOf(snapshot)
    Column(GlanceModifier.fillMaxSize()) {
        Row(GlanceModifier.fillMaxWidth().height(28.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
            BrandText(DateTimeFormatter.ofPattern("LLLL", locale).format(today).replaceFirstChar { it.titlecase(locale) }, 18f, colors.bright, 200)
            Spacer(GlanceModifier.defaultWeight())
            Text(today.year.toString(), style = TextStyle(color = colors.muted, fontSize = 13.sp))
        }
        Column(GlanceModifier.fillMaxWidth()) {
        Row(GlanceModifier.fillMaxWidth().height(18.dp)) {
            (0 until 7).forEach { i ->
                Text(snapshot.weekdays[(snapshot.weekStart + i) % 7], modifier = GlanceModifier.defaultWeight(),
                    style = TextStyle(color = colors.muted, fontSize = 11.sp, textAlign = TextAlign.Center))
            }
        }
        (0 until weeks).forEach { w ->
            Row(GlanceModifier.fillMaxWidth().height(dayRow.dp), verticalAlignment = Alignment.CenterVertically) {
                (0 until 7).forEach { d ->
                    val day = start.plusDays((w * 7 + d).toLong())
                    val inMonth = day.month == today.month
                    Box(GlanceModifier.defaultWeight().height(dayRow.dp).let { if (inMonth) it.clickable(selectDay(day)) else it }, contentAlignment = Alignment.Center) {
                        if (inMonth) DayCell(day, day == selected, day == today, byDay[day].isNullOrEmpty().not(), colors)
                    }
                }
            }
        }
        }
        Spacer(GlanceModifier.height(4.dp))
        Divider(colors)
        Spacer(GlanceModifier.height(6.dp))
        val events = byDay[selected].orEmpty()
        val available = inner(heightDp) - 28 - 18 - weeks * dayRow - 11 - 22
        val (shown, hidden) = fit(events.map { e -> Entry(EVENT_DP, true) { EventBlock(snapshot, e, colors, open) } }, available, footerDp = 0)
        Row(GlanceModifier.fillMaxWidth().height(22.dp), verticalAlignment = Alignment.CenterVertically) {
            BrandText(relativeDay(snapshot, selected, today), 14f, colors.text, 240)
            Spacer(GlanceModifier.defaultWeight())
            if (hidden > 0) Text("+$hidden", modifier = GlanceModifier.clickable(open), style = TextStyle(color = colors.muted, fontSize = 13.sp, fontWeight = FontWeight.Medium))
        }
        if (events.isEmpty()) Text(snapshot.label("dayFree"), style = TextStyle(color = colors.muted, fontSize = 14.sp))
        Entries(shown)
    }
}

/** 30 dp circle: selected = --accent, today (not selected) = accent ring, dot under event days. */
@Composable
private fun DayCell(day: LocalDate, selected: Boolean, today: Boolean, event: Boolean, colors: WidgetColors) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            GlanceModifier.size(24.dp).cornerRadius(999.dp).let {
                when {
                    selected -> it.background(colors.accent)
                    today -> it.background(colors.accent).padding(1.5.dp)
                    else -> it.background(Clear)
                }
            },
            contentAlignment = Alignment.Center,
        ) {
            Box(GlanceModifier.fillMaxSize().cornerRadius(999.dp).background(if (today && !selected) colors.surface else Clear), contentAlignment = Alignment.Center) {
                Text(day.dayOfMonth.toString(), style = TextStyle(
                    color = if (selected) colors.onAccent else colors.text, fontSize = 13.sp,
                    fontWeight = if (selected || today) FontWeight.Bold else FontWeight.Normal, textAlign = TextAlign.Center))
            }
        }
        Box(GlanceModifier.size(4.dp).cornerRadius(999.dp).background(if (event) colors.cat(5) else Clear)) {}
    }
}

/** Semana da agenda (1k): seven day buttons; the chosen day's events below. */
class AgendaWeekWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            AgendaWeekContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun AgendaWeekContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    Shell(colors, size.width < 220.dp) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val today = LocalDate.now()
        val open = openApp(context, "calendar")
        val start = today.minusDays((((today.dayOfWeek.value % 7) - snapshot.weekStart + 7) % 7).toLong())
        val days = (0L until 7L).map { start.plusDays(it) }
        val selected = selectedDay(today) { it in days }
        val byDay = snapshot.events.groupBy { it.date }
        Column(GlanceModifier.fillMaxSize()) {
            Row(GlanceModifier.fillMaxWidth().height(54.dp)) {
                days.forEach { day ->
                    val isSelected = day == selected
                    Column(
                        GlanceModifier.defaultWeight().height(54.dp).cornerRadius(10.dp)
                            .background(if (isSelected) colors.bg2 else Clear).clickable(selectDay(day)),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(weekdayShort(snapshot, day), style = TextStyle(color = colors.muted, fontSize = 12.sp, textAlign = TextAlign.Center))
                        Text(day.dayOfMonth.toString(), style = TextStyle(color = if (isSelected) colors.text else colors.muted, fontSize = 15.sp,
                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal, textAlign = TextAlign.Center))
                        Box(GlanceModifier.size(4.dp).cornerRadius(999.dp).background(if (!byDay[day].isNullOrEmpty()) colors.cat(5) else Clear)) {}
                    }
                }
            }
            Spacer(GlanceModifier.height(4.dp))
            Divider(colors)
            Spacer(GlanceModifier.height(4.dp))
            val events = byDay[selected].orEmpty()
            if (events.isEmpty()) { Message(snapshot.label("dayFree"), colors, open); return@Column }
            val (shown, hidden) = fit(events.map { e ->
                Entry(30, true) {
                    if (discreet) Text(eventTime(snapshot, e), style = TextStyle(color = colors.bright, fontSize = 14.sp))
                    else EventLineCompact(snapshot, e, colors, open)
                }
            }, inner(size.height.value) - 54 - 9, footerDp = 20)
            Entries(shown)
            if (hidden > 0) More(hidden, colors, open)
        }
    }
}
