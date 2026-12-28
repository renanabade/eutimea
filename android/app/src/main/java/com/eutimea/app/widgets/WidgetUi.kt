package com.eutimea.app.widgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.util.TypedValue
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.eutimea.app.MainActivity
import com.eutimea.app.R
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

// --- Color ------------------------------------------------------------------------------------

/** CSS `color-mix(in srgb, a t, b)`. */
fun mix(a: Int, b: Int, t: Float): Int {
    fun ch(shift: Int) = (((a ushr shift) and 0xFF) * t + ((b ushr shift) and 0xFF) * (1 - t)).roundToInt().coerceIn(0, 255)
    return (ch(24) shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
}

fun withAlpha(color: Int, alpha: Float): Int = (((color ushr 24) * alpha).roundToInt().coerceIn(0, 255) shl 24) or (color and 0xFFFFFF)

/** A translucent color as it looks over [under]. */
fun flatten(color: Int, under: Int): Int = mix(color or (0xFF shl 24), under or (0xFF shl 24), (color ushr 24) / 255f)

fun cp(color: Int) = ColorProvider(Color(color))

/**
 * The launcher redraws a widget over the views it already has, so a background left out stays
 * from the last drawing (two days looked selected at once). States without one set this instead.
 */
val Clear: ColorProvider = ColorProvider(Color.Transparent)

typealias Ink = (WidgetSnapshot.Palette) -> Int

enum class Mode { LIGHT, DARK, SYSTEM }

/**
 * Both palettes of the account theme. With the app on "automatic", every color is handed to the
 * launcher as a day/night pair, so the widget follows the phone the moment it switches, without
 * the app running. Forced light or dark (and the lock screen, always dark) use one palette.
 */
class WidgetColors(val light: WidgetSnapshot.Palette, val dark: WidgetSnapshot.Palette, val mode: Mode) {
    fun dn(ink: Ink): ColorProvider = when (mode) {
        Mode.LIGHT -> cp(ink(light))
        Mode.DARK -> cp(ink(dark))
        Mode.SYSTEM -> androidx.glance.color.ColorProvider(day = Color(ink(light)), night = Color(ink(dark)))
    }
    val surface = dn { it.surface }
    val bg = dn { it.bg }
    val bg2 = dn { it.bg2 }
    val text = dn { it.text }
    val bright = dn { it.textBright }
    val muted = dn { it.muted }
    val accent = dn { it.accent }
    val onAccent = dn { it.onAccent }
    val border = dn { flatten(it.border, it.surface) }
    val divider = dn { flatten(it.divider, it.surface) }
    fun tone(name: String?) = dn { it.tone(name) }
    fun cat(n: Int) = dn { it.cat(n) }
    /** Period label color: `color-mix(tone 76%, --text)`. */
    fun toneInk(name: String?) = dn { mix(it.tone(name), it.text, 0.76f) }
    /** Check ring: `color-mix(color 58%, --border)` over the surface. */
    fun ring(ink: Ink) = dn { mix(ink(it), flatten(it.border, it.surface), 0.58f) }
    /** Something already past reads at 72% (Glance has no opacity, so mix toward the surface). */
    fun faded(ink: Ink) = dn { mix(ink(it), it.surface, 0.72f) }
    /** True when the palette in use has these tones; with day/night both carry the same names. */
    fun hasTone(name: String) = light.tones.containsKey(name)
}

/**
 * Widgets follow the PHONE, not the app theme (2026-10-07): the surface, text and greys come from
 * the system palette (Material You on Android 12+, so a Pixel tints them from the wallpaper and a
 * Galaxy keeps its neutral), the surface is slightly see-through like the system's own widgets,
 * and light or dark follows the phone. Android 8–11 has no system palette: a neutral of our own.
 * eutimea's color stays in the details only: the accent and the period tones. The lock screen is
 * always dark.
 */
fun colorsFor(context: Context, snapshot: WidgetSnapshot?, discreet: Boolean = false): WidgetColors =
    WidgetColors(systemPalette(context, snapshot, false), systemPalette(context, snapshot, true), if (discreet) Mode.DARK else Mode.SYSTEM)

private const val SURFACE_ALPHA = 0.94f

private val TONES_DARK = mapOf(
    "tranquilo" to 0xFFA8D5A2.toInt(), "foco" to 0xFFE3B66C.toInt(), "leve" to 0xFF9DBFE8.toInt(),
    "livre" to 0xFFBDBDBD.toInt(), "urgente" to 0xFFF08C7E.toInt(),
)
private val TONES_LIGHT = mapOf(
    "tranquilo" to 0xFF3F7A47.toInt(), "foco" to 0xFF8A5A12.toInt(), "leve" to 0xFF2F6696.toInt(),
    "livre" to 0xFF6B6B6B.toInt(), "urgente" to 0xFFB3402F.toInt(),
)

private fun systemPalette(context: Context, snapshot: WidgetSnapshot?, night: Boolean): WidgetSnapshot.Palette {
    val system = android.os.Build.VERSION.SDK_INT >= 31
    fun sys(id: Int, fallback: Int) = if (system) context.getColor(id) else fallback
    val solid = if (night) sys(android.R.color.system_neutral1_900, 0xFF141414.toInt()) else sys(android.R.color.system_neutral1_50, 0xFFFAFAFA.toInt())
    val text = if (night) sys(android.R.color.system_neutral1_50, 0xFFF1F1F1.toInt()) else sys(android.R.color.system_neutral1_900, 0xFF1F1F1F.toInt())
    val muted = if (night) sys(android.R.color.system_neutral2_200, 0xFFABABAB.toInt()) else sys(android.R.color.system_neutral2_700, 0xFF5E5E5E.toInt())
    val accent = if (night) 0xFFECEFF3.toInt() else 0xFF181B1F.toInt()
    val onAccent = if (night) 0xFF131518.toInt() else 0xFFFFFFFF.toInt()
    val theme = if (night) snapshot?.dark else snapshot?.light
    return WidgetSnapshot.Palette(
        bg = mix(text, solid, 0.06f), surface = withAlpha(solid, SURFACE_ALPHA), text = text, muted = muted,
        accent = accent, onAccent = onAccent, border = withAlpha(text, 0.22f), divider = withAlpha(text, 0.10f),
        tones = (theme?.tones.orEmpty()) + (if (night) TONES_DARK else TONES_LIGHT),
        textBright = text, bg2 = mix(text, solid, 0.10f), materialBorder = withAlpha(text, 0.12f), controlBorder = withAlpha(text, 0.22f),
        cats = theme?.cats.orEmpty(),
    )
}

private fun defaultPalette(night: Boolean) = if (night) WidgetSnapshot.Palette(
    0xFF131518.toInt(), 0xFF1D2126.toInt(), 0xFFDFE3E8.toInt(), 0xFFB1B9C5.toInt(), 0xFFECEFF3.toInt(),
    0xFF131518.toInt(), 0x26ECEFF3, 0x16ECEFF3, emptyMap(),
) else WidgetSnapshot.Palette(
    0xFFF4F5F6.toInt(), 0xFFFFFFFF.toInt(), 0xFF1A1D21.toInt(), 0xFF575E68.toInt(), 0xFF181B1F.toInt(),
    0xFFFFFFFF.toInt(), 0x281A1D21, 0x161A1D21, emptyMap(),
)

// --- Host -------------------------------------------------------------------------------------

/** True when this widget instance lives on the lock screen (Android 16 QPR1+ and OEM keyguards).
 *  Read from the options the host gives this instance, so moving it recomposes it. */
@Composable
fun isKeyguard(): Boolean =
    androidx.glance.appwidget.LocalAppWidgetOptions.current
        .getInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY, -1) == AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD

/** Opens the app on one screen. Only the paths `widgetDestination` accepts are used. */
fun openApp(context: Context, path: String): Action = actionStartActivity(
    Intent(context, MainActivity::class.java)
        .setAction(Intent.ACTION_VIEW)
        .setData(Uri.parse("com.eutimea.app://widget/$path"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
)

val KeyParam = ActionParameters.Key<String>("source_key")
val DoneParam = ActionParameters.Key<Boolean>("done")
fun toggle(key: String, done: Boolean): Action = actionRunCallback<ToggleAction>(actionParametersOf(KeyParam to key, DoneParam to done))

// --- Dates ------------------------------------------------------------------------------------

fun localeOf(snapshot: WidgetSnapshot?): Locale = Locale.forLanguageTag(snapshot?.locale ?: Locale.getDefault().toLanguageTag())

private fun pattern(snapshot: WidgetSnapshot?, skeleton: String): DateTimeFormatter {
    val locale = localeOf(snapshot)
    return DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, skeleton), locale)
}

fun dayCaption(snapshot: WidgetSnapshot?, date: LocalDate): String = pattern(snapshot, "EEEdMMM").format(date)

/** "sábado · 3 de outubro" (1c). */
fun longDay(snapshot: WidgetSnapshot, date: LocalDate): String =
    DateTimeFormatter.ofPattern("EEEE", localeOf(snapshot)).format(date) + " · " + pattern(snapshot, "dMMMM").format(date)

fun shortDay(snapshot: WidgetSnapshot, date: LocalDate): String = pattern(snapshot, "dMMM").format(date)

fun weekdayShort(snapshot: WidgetSnapshot, date: LocalDate): String {
    val locale = localeOf(snapshot)
    return DateTimeFormatter.ofPattern("EEE", locale).format(date).trimEnd('.').replaceFirstChar { it.titlecase(locale) }
}

/** "Hoje", "Amanhã" or "Terça, 6". */
fun relativeDay(snapshot: WidgetSnapshot, date: LocalDate, today: LocalDate): String = when (date) {
    today -> snapshot.label("today")
    today.plusDays(1) -> snapshot.label("tomorrow")
    else -> {
        val locale = localeOf(snapshot)
        DateTimeFormatter.ofPattern("EEEE", locale).format(date).replaceFirstChar { it.titlecase(locale) } + ", " + date.dayOfMonth
    }
}

/** The period the person is in now; before 6h the morning is what comes next. */
fun currentMoment(hour: Int = java.time.LocalTime.now().hour): String = when {
    hour < 12 -> "manha"
    hour < 18 -> "tarde"
    else -> "noite"
}

fun eventTime(snapshot: WidgetSnapshot, event: WidgetSnapshot.Event): String = when {
    event.allDay -> snapshot.label("allDay")
    event.start != null && event.end != null -> "${event.start}–${event.end}"
    else -> event.start ?: ""
}

fun WidgetSnapshot.fill(key: String, vararg values: Pair<String, Any>): String =
    values.fold(label(key)) { text, (name, value) -> text.replace("{$name}", value.toString()) }

// --- Type -------------------------------------------------------------------------------------
// RemoteViews cannot load a font into a TextView, so brand text (titles, period labels, large
// numbers) is drawn into a bitmap with the app's own faces; it always carries a description.

/** Instrument Sans (Caminho 1): the app's clean sans face, variable weight (400–700), for titles, numbers and lines. */
enum class Face(val file: String) { INSTRUMENT("widget-fonts/InstrumentSans.ttf") }

private val faces = mutableMapOf<String, Typeface>()
private fun typeface(context: Context, face: Face, weight: Int, italic: Boolean): Typeface = synchronized(faces) {
    val clamped = weight.coerceIn(400, 700)
    faces.getOrPut("${face.name}-$clamped-$italic") {
        if (android.os.Build.VERSION.SDK_INT < 26) {
            Typeface.SANS_SERIF
        } else {
            Typeface.Builder(context.assets, face.file).setFontVariationSettings("'wght' $clamped").setItalic(italic).build()
                ?: Typeface.SANS_SERIF
        }
    }
}

// Redrawing a widget asks for the same words again and again; drawing them once is the difference
// between an instant tap and a visible pause. Bitmaps are immutable once made.
private val textCache = object : android.util.LruCache<String, Bitmap>(6 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap) = value.byteCount
}

/** White glyphs on transparent; the Image tint gives them their (day/night) color. */
fun textBitmap(
    context: Context, text: String, sizeSp: Float, maxWidthDp: Int,
    face: Face = Face.INSTRUMENT, weight: Int = 600, italic: Boolean = false, letterSpacingEm: Float = 0f,
    strike: Boolean = false,
): Bitmap {
    val metrics = context.resources.displayMetrics
    val key = "$text|$sizeSp|$maxWidthDp|$face|$weight|$italic|$letterSpacingEm|$strike|${metrics.density}|${metrics.scaledDensity}"
    textCache.get(key)?.let { return it }
    return drawText(context, text, sizeSp, maxWidthDp, face, weight, italic, letterSpacingEm, strike).also { textCache.put(key, it) }
}

private fun drawText(
    context: Context, text: String, sizeSp: Float, maxWidthDp: Int,
    face: Face, weight: Int, italic: Boolean, letterSpacingEm: Float, strike: Boolean,
): Bitmap {
    val metrics = context.resources.displayMetrics
    val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
        typeface = typeface(context, face, weight, italic)
        textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sizeSp, metrics)
        letterSpacing = letterSpacingEm
        color = android.graphics.Color.WHITE
    }
    val maxWidth = (maxWidthDp * metrics.density).toInt().coerceAtLeast(1)
    var shown = text
    if (paint.measureText(shown) > maxWidth) {
        while (shown.isNotEmpty() && paint.measureText("$shown…") > maxWidth) shown = shown.dropLast(1)
        shown = "${shown.trimEnd()}…"
    }
    val fm = paint.fontMetrics
    val width = paint.measureText(shown).toInt().coerceIn(1, maxWidth)
    val height = (fm.descent - fm.ascent).toInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(width + 2, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawText(shown, 0f, -fm.ascent, paint)
    if (strike) {
        // text-decoration: line-through, 1 px, through the middle of the lowercase letters
        val y = -fm.ascent - paint.textSize * 0.28f
        canvas.drawRect(0f, y, width.toFloat(), y + maxOf(1f, metrics.density), paint)
    }
    return bitmap
}

@Composable
fun BrandText(
    text: String, sizeSp: Float, color: ColorProvider, maxWidthDp: Int = 300,
    face: Face = Face.INSTRUMENT, weight: Int = 600, italic: Boolean = false, letterSpacingEm: Float = 0f,
    modifier: GlanceModifier = GlanceModifier, strike: Boolean = false,
) {
    // The system face, like native widgets (2026-10-07). The bitmap path (textBitmap) stays for the
    // few marks that need exact drawing; titles and labels are plain text now.
    Text(
        text, maxLines = 1, modifier = modifier,
        style = TextStyle(
            color = color, fontSize = sizeSp.sp,
            fontWeight = when { weight >= 650 -> FontWeight.Bold; weight >= 500 -> FontWeight.Medium; else -> FontWeight.Normal },
            fontStyle = if (italic) androidx.glance.text.FontStyle.Italic else androidx.glance.text.FontStyle.Normal,
            textDecoration = if (strike) TextDecoration.LineThrough else TextDecoration.None,
        ),
    )
}

// --- Week marks (CompleteDays.tsx) ------------------------------------------------------------

// Drawn in this order: tracks first, so the accent (today's progress) lands on top of them.
private enum class Layer { BASE, FUTURE, ACCENT22, ACCENT55, ACCENT, MUTED, BRIGHT }

/**
 * The week of CompleteDays.tsx: a 10 dp dot per day with its letter. Complete: accent. Partial:
 * half accent. Rest (nothing planned): half size. Future: a thin ring. Today: a ring that fills
 * with done/total. Each color is a white layer the launcher tints for day and night.
 */
private fun weekLayer(context: Context, snapshot: WidgetSnapshot, week: List<WidgetSnapshot.Day>, today: LocalDate, dotDp: Float, gapDp: Float, layer: Layer): Bitmap {
    val m = context.resources.displayMetrics
    val d = m.density
    val col = 16f * d
    val gap = gapDp * d
    val dot = dotDp * d
    val letterSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 11f, m)
    val bitmap = Bitmap.createBitmap((col * 7 + gap * 6).toInt() + 2, (dot + 3 * d + letterSize * 1.2f).toInt() + 2, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val white = android.graphics.Color.WHITE
    val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = white }
    val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = white; style = Paint.Style.STROKE; strokeWidth = maxOf(1f, d) }
    val thick = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = white; style = Paint.Style.STROKE; strokeWidth = dot * 0.3f }
    val letter = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = letterSize; textAlign = Paint.Align.CENTER; color = white }
    week.forEachIndexed { i, day ->
        val cx = i * (col + gap) + col / 2
        val cy = 1 + dot / 2
        val r = dot / 2
        val total = day.items.size
        val done = day.items.count { it.done }
        val isToday = day.date == today
        when {
            total == 0 -> if (layer == Layer.BASE) canvas.drawCircle(cx, cy, r / 2, fill)
            isToday && done < total -> {
                val inner = r - thick.strokeWidth / 2
                val oval = RectF(cx - inner, cy - inner, cx + inner, cy + inner)
                if (layer == Layer.ACCENT22) canvas.drawOval(oval, thick)
                if (layer == Layer.ACCENT && done > 0) canvas.drawArc(oval, -90f, 360f * done / total, false, thick)
            }
            done == total -> if (layer == Layer.ACCENT) canvas.drawCircle(cx, cy, r, fill)
            done > 0 -> {
                val oval = RectF(cx - r, cy - r, cx + r, cy + r)
                if (layer == Layer.ACCENT55) canvas.drawArc(oval, 90f, 180f, true, fill)
                if (layer == Layer.BASE) canvas.drawArc(oval, -90f, 180f, true, fill)
            }
            day.date > today -> if (layer == Layer.FUTURE) canvas.drawCircle(cx, cy, r - ring.strokeWidth / 2, ring)
            else -> if (layer == Layer.BASE) canvas.drawCircle(cx, cy, r, fill)
        }
        if ((isToday && layer == Layer.BRIGHT) || (!isToday && layer == Layer.MUTED)) {
            letter.typeface = typeface(context, Face.INSTRUMENT, if (isToday) 600 else 430, false)
            canvas.drawText(snapshot.weekdays[day.date.dayOfWeek.value % 7], cx, 1 + dot + 3 * d + letterSize * 0.95f, letter)
        }
    }
    return bitmap
}

@Composable
fun WeekMarks(snapshot: WidgetSnapshot, week: List<WidgetSnapshot.Day>, today: LocalDate, colors: WidgetColors, dotDp: Float = 10f, gapDp: Float = 6f) {
    val context = LocalContext.current
    val complete = week.count { d -> d.items.isNotEmpty() && d.items.all { it.done } }
    val tints = mapOf(
        Layer.ACCENT to colors.accent,
        Layer.ACCENT55 to colors.dn { flatten(withAlpha(it.accent, 0.55f), it.surface) },
        Layer.ACCENT22 to colors.dn { flatten(withAlpha(it.accent, 0.22f), it.surface) },
        Layer.BASE to colors.dn { flatten(withAlpha(it.text, 0.16f), it.surface) },
        Layer.FUTURE to colors.dn { flatten(withAlpha(it.text, 0.22f), it.surface) },
        Layer.MUTED to colors.dn { flatten(withAlpha(it.muted, 0.85f), it.surface) },
        Layer.BRIGHT to colors.bright,
    )
    Box {
        Layer.entries.forEach { layer ->
            Image(
                ImageProvider(weekLayer(context, snapshot, week, today, dotDp, gapDp, layer)),
                if (layer == Layer.BRIGHT) "$complete ${snapshot.label("completeDays")}" else null,
                colorFilter = ColorFilter.tint(tints.getValue(layer)),
            )
        }
    }
}

// --- Shell ------------------------------------------------------------------------------------

/** The launcher's own widget radius (Android 12+), as the widget quality guidelines ask. */
fun GlanceModifier.systemCorners(): GlanceModifier =
    if (android.os.Build.VERSION.SDK_INT >= 31) cornerRadius(android.R.dimen.system_app_widget_background_radius)
    else cornerRadius(20.dp)

/** `--surface-solid` with a 1 dp `--material-border` at 72%, padding 14/16 (14/14 when small). */
@Composable
fun Shell(colors: WidgetColors, small: Boolean = false, content: @Composable () -> Unit) {
    // One see-through surface and no edge, like the system's own widgets; the inner padding keeps
    // the 1 dp the old edge took, so every layout below measures the same.
    Box(
        GlanceModifier.fillMaxSize().appWidgetBackground().systemCorners().background(colors.surface)
            .padding(horizontal = if (small) 14.dp else 16.dp, vertical = 14.dp),
        contentAlignment = Alignment.TopStart,
    ) { content() }
}

@Composable
fun Divider(colors: WidgetColors) {
    Box(GlanceModifier.fillMaxWidth().height(1.dp).background(colors.divider)) {}
}

// --- Marks ------------------------------------------------------------------------------------

/** The app's round check: a thin ring in the source color; "✓" inside when done. */
@Composable
fun Check(done: Boolean, ink: Ink, colors: WidgetColors, size: Dp = 21.dp) {
    Box(GlanceModifier.size(size), contentAlignment = Alignment.Center) {
        Image(ImageProvider(R.drawable.widget_check_ring), null, GlanceModifier.size(size), colorFilter = ColorFilter.tint(colors.ring(ink)))
        if (done) Image(ImageProvider(R.drawable.widget_check_mark), null, GlanceModifier.size(size * 0.7f), colorFilter = ColorFilter.tint(colors.dn(ink)))
    }
}

val PERIOD_ICON = mapOf(
    "manha" to R.drawable.widget_period_manha,
    "tarde" to R.drawable.widget_period_tarde,
    "noite" to R.drawable.widget_period_noite,
)
val TONE_BY_MOMENT = mapOf("manha" to "tranquilo", "tarde" to "foco", "noite" to "leve")
fun toneOf(moment: String?) = TONE_BY_MOMENT[moment] ?: "livre"

@Composable
fun PeriodIcon(moment: String?, color: ColorProvider, size: Dp = 15.dp) {
    Image(ImageProvider(PERIOD_ICON[moment] ?: R.drawable.widget_period_none), null, GlanceModifier.size(size), colorFilter = ColorFilter.tint(color))
}

/** "☀ TARDE · a seguir": Literata 520 caps in the period tone (TodayRhythmV2). */
@Composable
fun PeriodLabel(snapshot: WidgetSnapshot, moment: String?, colors: WidgetColors, suffix: String? = null, sizeSp: Float = 13f, faded: Boolean = false) {
    val name = toneOf(moment)
    val tone: Ink = { it.tone(name) }
    val ink: Ink = { mix(it.tone(name), it.text, 0.76f) }
    Row(GlanceModifier.height(20.dp), verticalAlignment = Alignment.CenterVertically) {
        PeriodIcon(moment, if (faded) colors.faded(tone) else colors.dn(tone), 15.dp)
        Spacer(GlanceModifier.width(6.dp))
        BrandText(snapshot.label(moment ?: "none").uppercase(localeOf(snapshot)), sizeSp, if (faded) colors.faded(ink) else colors.dn(ink), 200, weight = 520, letterSpacingEm = -0.012f)
        if (suffix != null) BrandText((if (suffix.startsWith("✓")) "  " else " · ") + suffix, sizeSp, colors.dn { mix(it.tone(name), it.muted, 0.62f) }, 120, weight = 520)
    }
}

/** A practice line (1b): the name, then the check on the right, 44 dp target. */
@Composable
fun PracticeRow(item: WidgetSnapshot.Item, tone: Ink, colors: WidgetColors, height: Dp = 44.dp, sizeSp: Int = 17, checkSize: Dp = 21.dp, faded: Boolean = false) {
    Row(GlanceModifier.fillMaxWidth().height(height).clickable(toggle(item.key, !item.done)), verticalAlignment = Alignment.CenterVertically) {
        Text(
            item.title, maxLines = 1, modifier = GlanceModifier.defaultWeight(),
            style = TextStyle(
                color = when { item.done -> colors.muted; faded -> colors.faded { it.textBright }; else -> colors.bright },
                fontSize = sizeSp.sp,
                textDecoration = if (item.done) TextDecoration.LineThrough else TextDecoration.None,
            ),
        )
        Spacer(GlanceModifier.width(10.dp))
        Check(item.done, if (faded) { p -> mix(tone(p), p.surface, 0.72f) } else tone, colors, checkSize)
    }
}

/**
 * A line with the check on the LEFT (2026-10-07 design): ring in the period tone, filled when
 * done, the title beside it. 36 dp, the whole line toggles.
 */
@Composable
fun CheckLine(item: WidgetSnapshot.Item, colors: WidgetColors, toneName: String, faded: Boolean = false, meta: String? = null) {
    val tone: Ink = { it.tone(toneName) }
    Row(GlanceModifier.fillMaxWidth().height(36.dp).clickable(toggle(item.key, !item.done)), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.size(20.dp), contentAlignment = Alignment.Center) {
            if (item.done) {
                Image(ImageProvider(R.drawable.widget_check_fill), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(colors.dn(tone)))
                Image(ImageProvider(R.drawable.widget_check_mark), null, GlanceModifier.size(14.dp), colorFilter = ColorFilter.tint(colors.dn { withAlpha(it.surface, 1f) }))
            } else {
                Image(ImageProvider(R.drawable.widget_check_ring), null, GlanceModifier.size(20.dp), colorFilter = ColorFilter.tint(if (faded) colors.faded(tone) else colors.dn(tone)))
            }
        }
        Spacer(GlanceModifier.width(12.dp))
        Text(
            item.title, maxLines = 1, modifier = GlanceModifier.defaultWeight(),
            style = TextStyle(
                color = when { item.done -> colors.muted; faded -> colors.faded { it.textBright }; else -> colors.bright },
                fontSize = 15.sp,
                textDecoration = if (item.done) TextDecoration.LineThrough else TextDecoration.None,
            ),
        )
        if (meta != null) Text(meta, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
    }
}

/** The week as seven short bars: complete in the accent, partial half-way, nothing planned faint. */
@Composable
fun WeekBars(week: List<WidgetSnapshot.Day>, today: LocalDate, colors: WidgetColors, widthDp: Float) {
    Row(GlanceModifier.width(widthDp.dp).height(6.dp), verticalAlignment = Alignment.CenterVertically) {
        week.forEachIndexed { i, day ->
            if (i > 0) Spacer(GlanceModifier.width(3.dp))
            val total = day.items.size
            val done = day.items.count { it.done }
            val ink = when {
                total == 0 -> colors.dn { withAlpha(it.text, 0.08f) }
                done == total -> colors.accent
                done > 0 -> colors.dn { mix(it.accent, flatten(withAlpha(it.text, 0.16f), it.surface), 0.5f) }
                day.date.isAfter(today) -> colors.dn { withAlpha(it.text, 0.12f) }
                else -> colors.dn { withAlpha(it.text, 0.16f) }
            }
            Box(GlanceModifier.defaultWeight().height(5.dp).cornerRadius(3.dp).background(ink)) {}
        }
    }
}

/** A task line (1l): check on the left in the source color, the title at 16 sp. */
@Composable
fun TaskRow(item: WidgetSnapshot.Item, color: Ink, colors: WidgetColors, chip: (@Composable () -> Unit)? = null, height: Dp = 40.dp) {
    Row(GlanceModifier.fillMaxWidth().height(height).clickable(toggle(item.key, !item.done)), verticalAlignment = Alignment.CenterVertically) {
        // The Tasks screen draws a neutral ring; the source color stays in the header icon.
        Check(item.done, { p -> mix(p.muted, p.surface, 0.55f) }, colors, 20.dp)
        Spacer(GlanceModifier.width(12.dp))
        Column(GlanceModifier.defaultWeight()) {
            Text(
                item.title, maxLines = 1,
                style = TextStyle(
                    color = if (item.done) colors.muted else colors.bright, fontSize = 17.sp,
                    textDecoration = if (item.done) TextDecoration.LineThrough else TextDecoration.None,
                ),
            )
            if (chip != null) { Spacer(GlanceModifier.height(3.dp)); chip() }
        }
    }
}

/** "HOJE" / "6 DE OUT." under a task (1l 4x3). */
@Composable
fun DateChip(text: String, strong: Boolean, colors: WidgetColors) {
    Box(GlanceModifier.background(if (strong) colors.text else colors.border).cornerRadius(6.dp).padding(1.dp)) {
        Box(GlanceModifier.background(colors.surface).cornerRadius(5.dp).padding(horizontal = 6.dp, vertical = 1.dp)) {
            BrandText(text, 11f, if (strong) colors.text else colors.muted, 160, Face.INSTRUMENT, 500, letterSpacingEm = 0.08f)
        }
    }
}

/** Source header (1l, 1i): icon in the source color, Literata title, a quiet note on the right. */
@Composable
fun SourceHeader(icon: Int, color: ColorProvider, title: String, note: String?, colors: WidgetColors, open: Action) {
    Row(GlanceModifier.fillMaxWidth().height(26.dp).clickable(open), verticalAlignment = Alignment.CenterVertically) {
        Image(ImageProvider(icon), null, GlanceModifier.size(18.dp), colorFilter = ColorFilter.tint(color))
        Spacer(GlanceModifier.width(8.dp))
        BrandText(title, 17f, colors.text, 180)
        Spacer(GlanceModifier.defaultWeight())
        if (note != null) Text(note, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 13.sp))
    }
}

/** The bottom link; when the list was cut, "+N" sits on the same line instead of taking its own. */
@Composable
fun Footer(text: String, colors: WidgetColors, action: Action, hidden: Int = 0, more: Action = action) {
    Row(GlanceModifier.fillMaxWidth().height(24.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, maxLines = 1, modifier = GlanceModifier.defaultWeight().clickable(action), style = TextStyle(color = colors.muted, fontSize = 13.sp))
        if (hidden > 0) Text("+$hidden", modifier = GlanceModifier.clickable(more), style = TextStyle(color = colors.muted, fontSize = 13.sp, fontWeight = FontWeight.Medium))
    }
}

/** The full-width action button (1f "Feito"): 44 dp, accent, radius-action. */
@Composable
fun ActionButton(text: String, colors: WidgetColors, action: Action) {
    Box(
        GlanceModifier.fillMaxWidth().height(44.dp).background(colors.accent).cornerRadius(8.dp).clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        BrandText(text, 15f, colors.onAccent, 240, Face.INSTRUMENT, 600)
    }
}

/**
 * The 2026-10-07 header: bold title with an optional muted line under it, a note on the right and
 * a round "+" like the system calendar's.
 */
@Composable
fun WidgetHeader(title: String, colors: WidgetColors, open: Action, sub: String? = null, note: String? = null, plus: Action? = null, plusLabel: String? = null) {
    Row(GlanceModifier.fillMaxWidth().height(if (sub != null) 44.dp else 36.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(GlanceModifier.defaultWeight().clickable(open)) {
            Text(title, maxLines = 1, style = TextStyle(color = colors.bright, fontSize = 16.sp, fontWeight = androidx.glance.text.FontWeight.Bold))
            if (sub != null) Text(sub, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
        }
        if (note != null) Text(note, maxLines = 1, style = TextStyle(color = colors.muted, fontSize = 12.sp))
        if (plus != null) {
            Spacer(GlanceModifier.width(8.dp))
            Box(GlanceModifier.size(34.dp).cornerRadius(17.dp).background(colors.dn { withAlpha(it.text, 0.12f) }).clickable(plus), contentAlignment = Alignment.Center) {
                Image(ImageProvider(R.drawable.widget_plus), plusLabel, GlanceModifier.size(18.dp), colorFilter = ColorFilter.tint(colors.bright))
            }
        }
    }
}

/** A row inside a scrolling list, clear of the scrollbar the host draws on the right edge. */
@Composable
fun ListRow(content: @Composable () -> Unit) {
    Box(GlanceModifier.fillMaxWidth().padding(end = 8.dp)) { content() }
}

/** A round pill button: filled in the accent for the main action, a faint fill for the other. */
@Composable
fun Pill(text: String, colors: WidgetColors, action: Action, modifier: GlanceModifier, filled: Boolean) {
    Box(
        modifier.height(40.dp).cornerRadius(20.dp).background(if (filled) colors.accent else colors.dn { withAlpha(it.text, 0.12f) }).clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, maxLines = 1, style = TextStyle(color = if (filled) colors.onAccent else colors.bright, fontSize = 14.sp,
            fontWeight = if (filled) androidx.glance.text.FontWeight.Bold else androidx.glance.text.FontWeight.Medium))
    }
}

@Composable
fun Message(text: String, colors: WidgetColors, action: Action? = null) {
    Column(GlanceModifier.fillMaxWidth().padding(vertical = 8.dp).let { if (action != null) it.clickable(action) else it }) {
        Text(text, style = TextStyle(color = colors.muted, fontSize = 14.sp))
    }
}

/** Before the first sign-in, after sign-out, or when the snapshot can no longer be read. */
@Composable
fun SignedOut(context: Context, colors: WidgetColors) {
    Column(GlanceModifier.fillMaxSize().clickable(openApp(context, "today")), verticalAlignment = Alignment.CenterVertically) {
        BrandText("eutimea", 20f, colors.bright, 200, weight = 400)
        Spacer(GlanceModifier.height(6.dp))
        Text(context.getString(R.string.widget_signed_out), style = TextStyle(color = colors.muted, fontSize = 14.sp))
    }
}

// --- Fitting ----------------------------------------------------------------------------------

/** One drawable line of a fitted list. Headings do not count as content left out. */
class Entry(val height: Int, val counts: Boolean, val render: @Composable () -> Unit)

/** Takes entries while they fit in [availableDp], keeping room for a "+N" line when cut. */
fun fit(entries: List<Entry>, availableDp: Float, footerDp: Int = 24): Pair<List<Entry>, Int> {
    if (entries.sumOf { it.height } <= availableDp) return entries to 0
    val shown = mutableListOf<Entry>()
    var used = 0
    for (entry in entries) {
        if (used + entry.height > availableDp - footerDp) break
        shown += entry
        used += entry.height
    }
    while (shown.lastOrNull()?.counts == false) shown.removeAt(shown.lastIndex)
    return shown to (entries.count { it.counts } - shown.count { it.counts })
}

/** Glance keeps at most ten children per container, so long lists are nested in blocks. */
@Composable
fun Entries(entries: List<Entry>) {
    // Each entry may draw several children (spacer, divider, spacer), so each gets its own box.
    entries.chunked(8).forEach { block ->
        Column(GlanceModifier.fillMaxWidth()) { block.forEach { entry -> Column(GlanceModifier.fillMaxWidth()) { entry.render() } } }
    }
}

@Composable
fun More(hidden: Int, colors: WidgetColors, action: Action) {
    Row(GlanceModifier.fillMaxWidth().height(24.dp).clickable(action), verticalAlignment = Alignment.CenterVertically) {
        Text("+$hidden", style = TextStyle(color = colors.muted, fontSize = 13.sp, fontWeight = FontWeight.Medium))
    }
}

/** Rhythm lines grouped the way the Today screen groups them: morning, afternoon, evening, then free. */
fun groupByMoment(items: List<WidgetSnapshot.Item>): List<Pair<String?, List<WidgetSnapshot.Item>>> {
    val order = listOf("manha", "tarde", "noite")
    val grouped = order.mapNotNull { m -> items.filter { it.moment == m }.takeIf { it.isNotEmpty() }?.let { m to it } }
    val free = items.filter { it.moment !in order }
    return if (free.isEmpty()) grouped else grouped + (null to free)
}

/** The period to show now: the current one if it still has something open, else the next open one. */
fun periodOfNow(items: List<WidgetSnapshot.Item>): Pair<String?, List<WidgetSnapshot.Item>>? {
    val groups = groupByMoment(items)
    val order = listOf("manha", "tarde", "noite")
    val now = order.indexOf(currentMoment())
    val ahead = groups.filter { (m, _) -> m == null || order.indexOf(m) >= now }
    return ahead.firstOrNull { (_, lines) -> lines.any { !it.done } }
        ?: groups.firstOrNull { (_, lines) -> lines.any { !it.done } }
}

fun isPast(moment: String?): Boolean {
    val order = listOf("manha", "tarde", "noite")
    return moment != null && order.indexOf(moment) < order.indexOf(currentMoment())
}
