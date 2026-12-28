package com.eutimea.app.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.size
import androidx.glance.layout.width
import com.eutimea.app.R

// The rhythm card of the Today screen (TodayRhythmV2 + today.module.css), at widget scale.
// Every piece of text is drawn in the app's own faces so the widget reads like the card.

/** `.eut-rhythm-v2-label`: Literata 520 in Tinta, Instrument Sans 560 caps spaced .1em elsewhere,
 *  `color-mix(tone 76%, --text)`; past periods at 72%. */
@Composable
fun RhythmPeriodLabel(snapshot: WidgetSnapshot, moment: String?, colors: WidgetColors, settled: Boolean, now: Boolean, past: Boolean, sizeSp: Float = 12.5f) {
    val name = toneOf(moment)
    val fade: (Int, WidgetSnapshot.Palette) -> Int = { c, p -> if (past) mix(c, p.surface, 0.72f) else c }
    val serif = snapshot.rhythmLabel == "serif"
    Row(GlanceModifier.height(22.dp), verticalAlignment = Alignment.CenterVertically) {
        PeriodIcon(moment, colors.dn { p -> fade(mix(p.tone(name), p.surface, 0.88f), p) }, 15.dp)
        Spacer(GlanceModifier.width(6.dp))
        BrandText(
            snapshot.label(moment ?: "none").uppercase(localeOf(snapshot)), sizeSp,
            colors.dn { p -> fade(mix(p.tone(name), p.text, 0.76f), p) }, 200,
            face = Face.INSTRUMENT, weight = if (serif) 520 else 560,
            letterSpacingEm = if (serif) -0.012f else 0.1f,
        )
        if (settled) {
            Spacer(GlanceModifier.width(5.dp))
            Image(ImageProvider(R.drawable.widget_check_thin), null, GlanceModifier.size(14.dp), colorFilter = ColorFilter.tint(colors.dn { p -> fade(p.tone(name), p) }))
        }
        if (now) {
            BrandText(
                " · " + snapshot.label("now"), sizeSp, colors.dn { p -> mix(p.tone(name), p.muted, 0.62f) }, 120,
                face = Face.INSTRUMENT, weight = if (serif) 520 else 560,
            )
        }
    }
}

/** `.eut-rhythm-v2-check`: 18.5 dp ring, `color-mix(tone 58%, --border)`, a thin ✓ in the tone. */
@Composable
fun RhythmCheck(done: Boolean, moment: String?, colors: WidgetColors, past: Boolean, size: Dp = 19.dp) {
    val name = toneOf(moment)
    Box(GlanceModifier.size(size), contentAlignment = Alignment.Center) {
        Image(ImageProvider(R.drawable.widget_check_ring), null, GlanceModifier.size(size), colorFilter = ColorFilter.tint(colors.dn { p ->
            val c = mix(p.tone(name), flatten(p.border, p.surface), 0.58f); if (past) mix(c, p.surface, 0.72f) else c
        }))
        if (done) Image(ImageProvider(R.drawable.widget_check_thin), null, GlanceModifier.size(size), colorFilter = ColorFilter.tint(colors.dn { p ->
            val c = mix(p.tone(name), p.surface, 0.88f); if (past) mix(c, p.surface, 0.72f) else c
        }))
    }
}

/** A practice: Instrument Sans 430 in --text-bright, check on the right; done = muted, struck. */
@Composable
fun RhythmLine(item: WidgetSnapshot.Item, colors: WidgetColors, past: Boolean, height: Dp = 40.dp, sizeSp: Float = 16f, maxWidthDp: Int = 280) {
    Row(GlanceModifier.fillMaxWidth().height(height).clickable(toggle(item.key, !item.done)), verticalAlignment = Alignment.CenterVertically) {
        BrandText(
            item.title, sizeSp,
            when {
                item.done -> colors.muted
                past -> colors.dn { p -> mix(p.textBright, p.surface, 0.72f) }
                else -> colors.bright
            },
            maxWidthDp, face = Face.INSTRUMENT, weight = 430, strike = item.done,
        )
        Spacer(GlanceModifier.defaultWeight())
        Spacer(GlanceModifier.width(10.dp))
        RhythmCheck(item.done, item.moment, colors, past)
    }
}

/** "Ritmo semanal" with the source icon in the source color, as the Tasks header carries its box. */
@Composable
fun RhythmHeading(snapshot: WidgetSnapshot, colors: WidgetColors, maxWidthDp: Int) {
    val rhythm = snapshot.rhythm
    val title = rhythm?.title?.ifBlank { null } ?: snapshot.label("rhythm")
    Row(verticalAlignment = Alignment.CenterVertically) {
        // The wave is low and wide in its 24-unit box; at 22 dp it weighs what the Tasks box does at 18.
        Image(ImageProvider(R.drawable.widget_source_rhythm), null, GlanceModifier.size(22.dp),
            colorFilter = ColorFilter.tint(colors.dn { p -> rhythm?.color?.of(p) ?: p.accent }))
        Spacer(GlanceModifier.width(6.dp))
        BrandText(title, 17f, colors.text, maxWidthDp)
    }
}

/** "10 dias seguidos", or null when there is no streak to show. */
fun streakText(snapshot: WidgetSnapshot): String? {
    val n = snapshot.rhythm?.streak?.current ?: return null
    return when {
        n <= 0 -> null
        n == 1 -> snapshot.label("streakOne")
        else -> snapshot.fill("streakMany", "n" to n)
    }
}

/** "✓ 2 de 3 práticas registradas hoje" (CompleteDays), body face at .85rem, muted. */
@Composable
fun RhythmSummary(snapshot: WidgetSnapshot, items: List<WidgetSnapshot.Item>, colors: WidgetColors, open: Action, maxWidthDp: Int, short: Boolean = false) {
    Row(GlanceModifier.height(22.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(R.drawable.widget_summary_mark), null, GlanceModifier.size(14.dp), colorFilter = ColorFilter.tint(colors.muted))
        Spacer(GlanceModifier.width(7.dp))
        BrandText(
            snapshot.fill(if (short) "todayCount" else "registeredToday", "done" to items.count { it.done }, "total" to items.size), 13.5f, colors.muted,
            maxWidthDp, face = Face.INSTRUMENT, weight = 430,
        )
    }
}
