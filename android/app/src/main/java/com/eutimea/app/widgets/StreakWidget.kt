package com.eutimea.app.widgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Box
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.text.FontWeight
import androidx.glance.unit.ColorProvider
import com.eutimea.app.R
import java.time.LocalDate
import java.time.LocalTime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Sequência: the account streak in one glance, a flame and the day count. The whole widget changes
 * mood with the day (see [StreakMood]), so the home screen itself is the nudge.
 */
class StreakWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            StreakContent(snapshot)
        }
    }
}

private val FLAME_LIT = ColorProvider(Color(0xFFF28C52))
private val WHITE = ColorProvider(Color(0xFFFFFFFF))
private val WHITE_SOFT = ColorProvider(Color(0xE6FFFFFF))

/**
 * The widget's mood follows the day (Caminho 1):
 * DONE once today counted (deep ink charcoal + warm ember flame), CALM while there is time,
 * EVENING from 18h with a streak at stake (terracotta ember), LATE from 21h (deep crimson).
 * The 18h and 21h ticks in WidgetWork redraw it on time.
 */
internal enum class StreakMood { DONE, CALM, EVENING, LATE }

internal fun streakMood(counted: Boolean, streak: Int, hour: Int): StreakMood = when {
    counted -> StreakMood.DONE
    streak > 0 && hour >= 21 -> StreakMood.LATE
    streak > 0 && hour >= 18 -> StreakMood.EVENING
    else -> StreakMood.CALM
}

private fun moodBackground(mood: StreakMood): ColorProvider? = when (mood) {
    StreakMood.DONE -> ColorProvider(Color(0xFF181B1F))
    StreakMood.EVENING -> ColorProvider(Color(0xFFC84B1C))
    StreakMood.LATE -> ColorProvider(Color(0xFFA62B2B))
    StreakMood.CALM -> null
}

@Composable
private fun StreakContent(snapshot: WidgetSnapshot?) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot)
    Box(GlanceModifier.fillMaxSize().systemCorners().background(colors.bg).padding(4.dp)) {
        if (snapshot == null) { Shell(colors, true) { SignedOut(context, colors) }; return@Box }
        val n = snapshot.accountStreak
        val counted = snapshot.accountCreditedOn(LocalDate.now())
        val mood = streakMood(counted, n, LocalTime.now().hour)
        val compact = LocalSize.current.height < 150.dp
        val status = when (mood) {
            StreakMood.DONE -> snapshot.label("streakSafe")
            StreakMood.LATE -> snapshot.label("streakLate")
            StreakMood.EVENING -> snapshot.label("streakEvening")
            StreakMood.CALM -> snapshot.label(if (n > 0) "streakRisk" else "streakStart")
        }
        val tinted = moodBackground(mood)
        val body: @Composable () -> Unit = {
            Column(
                GlanceModifier.fillMaxSize().clickable(openApp(context, "today")),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    ImageProvider(R.drawable.widget_flame), null,
                    GlanceModifier.size(if (compact) 34.dp else 48.dp),
                    colorFilter = ColorFilter.tint(when (mood) {
                        StreakMood.DONE -> FLAME_LIT
                        StreakMood.CALM -> colors.muted
                        else -> WHITE
                    }),
                )
                Spacer(GlanceModifier.height(4.dp))
                BrandText(n.toString(), if (compact) 30f else 40f, if (tinted != null) WHITE else colors.bright, 160, weight = 700)
                Text(
                    snapshot.label(if (n == 1) "streakDay" else "streakDays"),
                    style = TextStyle(color = if (tinted != null) WHITE_SOFT else colors.muted, fontSize = 12.sp, textAlign = TextAlign.Center),
                )
                if (!compact) {
                    Spacer(GlanceModifier.height(6.dp))
                    Text(
                        status,
                        style = TextStyle(color = if (tinted != null) WHITE else colors.text, fontSize = 13.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center),
                        maxLines = 2,
                    )
                }
            }
        }
        if (tinted == null) Shell(colors, true, body)
        else Box(
            GlanceModifier.fillMaxSize().appWidgetBackground().systemCorners().background(tinted).padding(horizontal = 14.dp, vertical = 14.dp),
            contentAlignment = Alignment.Center,
        ) { body() }
    }
}
