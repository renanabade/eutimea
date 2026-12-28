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
import java.text.NumberFormat
import java.util.Currency

private fun money(snapshot: WidgetSnapshot, currency: String, value: Double): String = try {
    NumberFormat.getCurrencyInstance(localeOf(snapshot)).apply { this.currency = Currency.getInstance(currency) }.format(value)
} catch (_: Exception) { NumberFormat.getCurrencyInstance(localeOf(snapshot)).format(value) }

/** Mercado. 2x2: how many are left and their names (1q). Larger: the list to tick in the store (1p). */
class ShoppingWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override suspend fun provideGlance(context: Context, id: GlanceId) {
        withContext(Dispatchers.IO) { WidgetStore.ensureLoaded(context) }
        provideContent {
            val snapshot by WidgetStore.live.collectAsState()
            ShoppingContent(snapshot, isKeyguard())
        }
    }
}

@Composable
private fun ShoppingContent(snapshot: WidgetSnapshot?, discreet: Boolean) {
    val context = LocalContext.current
    val colors = colorsFor(context, snapshot, discreet)
    val size = LocalSize.current
    val small = size.width < 220.dp
    Shell(colors, small) {
        if (snapshot == null) { SignedOut(context, colors); return@Shell }
        val list = snapshot.shopping
        val open = openApp(context, list?.let { "source/${it.sourceId}" } ?: "today")
        if (list == null) { Message(snapshot.label("emptyList"), colors, open); return@Shell }
        val color: Ink = { list.color.of(it) }
        val left = list.items.filter { !it.done }
        if (small || discreet || size.height < 200.dp) {
            Column(GlanceModifier.fillMaxSize().clickable(open)) {
                CardHeader(R.drawable.widget_source_shopping, color, list.title.ifBlank { snapshot.label("shopping") }, null, colors, open)
                Spacer(GlanceModifier.height(6.dp))
                Row(verticalAlignment = Alignment.Bottom) {
                    BrandText(left.size.toString(), 34f, colors.bright, 80, weight = 400)
                    Spacer(GlanceModifier.width(6.dp))
                    BrandText(snapshot.label("items"), 13.5f, colors.muted, 100, Face.INSTRUMENT, 430, modifier = GlanceModifier.padding(bottom = 7.dp))
                }
                Spacer(GlanceModifier.defaultWeight())
                if (!discreet && left.isNotEmpty()) Text(left.joinToString(", ") { it.title }, maxLines = 2, style = TextStyle(color = colors.bright, fontSize = 14.sp))
            }
            return@Shell
        }
        Column(GlanceModifier.fillMaxSize()) {
            Column(GlanceModifier.fillMaxWidth().clickable(open)) {
                BrandText(snapshot.label("shopping").uppercase(localeOf(snapshot)), 11f, colors.dn(color), 200, Face.INSTRUMENT, 560, letterSpacingEm = 0.14f)
                BrandText(list.title.ifBlank { snapshot.label("shopping") }, 22f, colors.bright, (size.width.value - 40).toInt())
                Spacer(GlanceModifier.height(4.dp))
                Box(GlanceModifier.fillMaxWidth().height(1.5.dp).background(colors.dn(color))) {}
            }
            if (list.items.isEmpty()) { Message(snapshot.label("emptyList"), colors, open); return@Column }
            val (shown, hidden) = fit(list.items.map { item ->
                Entry(46, true) {
                    Row(GlanceModifier.fillMaxWidth().height(46.dp).clickable(toggle(item.key, !item.done)), verticalAlignment = Alignment.CenterVertically) {
                        Check(item.done, color, colors, 22.dp)
                        Spacer(GlanceModifier.width(12.dp))
                        Column(GlanceModifier.defaultWeight()) {
                            BrandText(item.title, 16f, if (item.done) colors.muted else colors.bright, (size.width.value - 160).toInt(), Face.INSTRUMENT, 430, strike = item.done)
                            BrandText("${item.qty} × ${money(snapshot, list.currency, item.price)}", 12f, colors.muted, 160, Face.INSTRUMENT, 430)
                        }
                        BrandText(money(snapshot, list.currency, item.price * item.qty), 14.5f, if (item.done) colors.muted else colors.text, 110, Face.INSTRUMENT, 430)
                    }
                }
            }, inner(size.height.value) - 58 - 56, footerDp = 0)
            Entries(shown)
            if (hidden > 0) More(hidden, colors, open)
            Spacer(GlanceModifier.defaultWeight())
            Box(GlanceModifier.fillMaxWidth().height(50.dp).background(colors.border).cornerRadius(10.dp).padding(1.dp)) {
                Row(GlanceModifier.fillMaxSize().background(colors.surface).cornerRadius(9.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    BrandText(snapshot.label("missing").uppercase(localeOf(snapshot)), 11f, colors.muted, 120, Face.INSTRUMENT, 560, letterSpacingEm = 0.14f)
                    Spacer(GlanceModifier.defaultWeight())
                    BrandText(money(snapshot, list.currency, left.sumOf { it.price * it.qty }), 21f, colors.dn(color), 180)
                }
            }
        }
    }
}

/** Header of a source card: its icon in the source color, the name in Literata, a quiet note on the right. */
@Composable
internal fun CardHeader(icon: Int, color: Ink, title: String, note: String?, colors: WidgetColors, open: Action, italicNote: Boolean = false) {
    Row(GlanceModifier.fillMaxWidth().height(26.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(icon), null, GlanceModifier.size(18.dp), colorFilter = ColorFilter.tint(colors.dn(color)))
        Spacer(GlanceModifier.width(8.dp))
        BrandText(title, 17f, colors.text, 190)
        Spacer(GlanceModifier.defaultWeight())
        if (note != null) BrandText(note, 13.5f, colors.muted, 150, Face.INSTRUMENT, 430, italic = italicNote)
    }
}

