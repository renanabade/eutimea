package com.eutimea.app.widgets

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
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.glance.ColorFilter
import androidx.glance.Image
import androidx.glance.ImageProvider
import com.eutimea.app.R
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.currentState
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition

// Agora: the draw lives on the widget, as on the Now screen it is never saved ("estado efêmero").
private val Drawn = stringPreferencesKey("drawn")   // "day|itemId|phase"
private val StepParam = ActionParameters.Key<String>("step")

class NowAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val step = parameters[StepParam] ?: return
        val pool = WidgetStore.snapshot(context)?.picker?.items.orEmpty()
        updateAppWidgetState(context, glanceId) { prefs ->
            val current = prefs[Drawn]?.split("|")?.takeIf { it.size == 3 && it[0] == LocalDate.now().toString() }
            prefs[Drawn] = when (step) {
                "accept" -> "${LocalDate.now()}|${current?.get(1)}|accepted"
                "done" -> "${LocalDate.now()}|${current?.get(1)}|done"
                else -> {
                    // "Outra": draw again, never the one on screen when there is a choice.
                    val choices = pool.filter { it.first != current?.get(1) }.ifEmpty { pool }
                    "${LocalDate.now()}|${choices.randomOrNull()?.first}|drawn"
                }
            }
        }
        EutimeaWidgets.redraw(context, glanceId)
    }
}
private fun nowStep(step: String) = actionRunCallback<NowAction>(actionParametersOf(StepParam to step))

/** Agora (2026-10-07 design): one good thing drawn from the pool. "Outra" draws again; "Vou fazer" keeps it. */
class NowWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            NowContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun NowContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp
    Shell(colors, small) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val open = openApp(context, "now")
        val pool = snapshot.picker?.items.orEmpty()
        val state = currentState<Preferences>()[Drawn]?.split("|")?.takeIf { it.size == 3 && it[0] == LocalDate.now().toString() }
        val item = pool.firstOrNull { it.first == state?.get(1) } ?: pool.getOrNull((LocalDate.now().dayOfYear) % maxOf(1, pool.size))
        val phase = if (item?.first == state?.get(1)) state?.get(2) ?: "drawn" else "drawn"
        Column(GlanceModifier.fillMaxSize()) {
            Row(GlanceModifier.fillMaxWidth().height(22.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
                Text(snapshot.label("nowTitle"), maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp, fontWeight = FontWeight.Medium))
                Spacer(GlanceModifier.defaultWeight())
                if (!small && snapshot.picker != null) Text(snapshot.picker.title, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
            }
            if (item == null) { Message(snapshot.label("emptyPool"), colors, open); return@Column }
            Spacer(GlanceModifier.defaultWeight())
            Text(if (discreet) "•••" else item.second, maxLines = 3, modifier = GlanceModifier.clickable(open),
                style = TextStyle(color = colors.bright, fontSize = if (small) 17.sp else 20.sp, fontWeight = FontWeight.Bold))
            Spacer(GlanceModifier.defaultWeight())
            when (phase) {
                "accepted" -> Pill(snapshot.label("doneButton"), colors, nowStep("done"), GlanceModifier.fillMaxWidth(), filled = true)
                "done" -> Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Check(true, { it.accent }, colors, 20.dp)
                    Spacer(GlanceModifier.width(8.dp))
                    Text(snapshot.label("doneButton"), maxLines = 1, modifier = GlanceModifier.defaultWeight(), style = TextStyle(color = colors.text, fontSize = 14.sp))
                    Pill(snapshot.label("another"), colors, nowStep("another"), GlanceModifier.width(if (small) 72.dp else 96.dp), filled = false)
                }
                else -> Row(GlanceModifier.fillMaxWidth()) {
                    Pill(snapshot.label("willDo"), colors, nowStep("accept"), GlanceModifier.defaultWeight(), filled = true)
                    Spacer(GlanceModifier.width(6.dp))
                    Pill(snapshot.label("another"), colors, nowStep("another"), GlanceModifier.defaultWeight(), filled = false)
                }
            }
        }
    }
}
