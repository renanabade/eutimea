package com.eutimea.app.debug

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.graphics.Color
import android.os.Bundle
import android.util.TypedValue
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.ExperimentalGlanceApi
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.compose
import com.eutimea.app.widgets.AgendaWeekWidget
import com.eutimea.app.widgets.CalendarWidget
import com.eutimea.app.widgets.DiscreetWidget
import com.eutimea.app.widgets.RhythmWidget
import com.eutimea.app.widgets.TasksWidget
import com.eutimea.app.widgets.TodayWidget
import com.eutimea.app.widgets.WeekWidget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Debug only: renders widgets at exact sizes with Glance's own composer, no launcher needed.
 * Extra "specs": "Name:widthDp:heightDp[:keyguard]" separated by ";" (Name without "Widget").
 */
class WidgetGalleryActivity : Activity() {
    private val scope: CoroutineScope = MainScope()

    @OptIn(ExperimentalGlanceApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val density = resources.displayMetrics.density
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((12 * density).toInt(), (36 * density).toInt(), (12 * density).toInt(), (36 * density).toInt())
            setBackgroundColor(intent.getStringExtra("bg")?.let { Color.parseColor(it) } ?: Color.parseColor("#6E7A86"))
        }
        setContentView(ScrollView(this).apply { addView(column) })
        val widgets: Map<String, () -> GlanceAppWidget> = mapOf(
            "Rhythm" to { RhythmWidget() }, "Today" to { TodayWidget() }, "Week" to { WeekWidget() },
            "Tasks" to { TasksWidget() }, "Calendar" to { CalendarWidget() }, "AgendaWeek" to { AgendaWeekWidget() },
            "Discreet" to { DiscreetWidget() }, "Streak" to { com.eutimea.app.widgets.StreakWidget() },
            "Shopping" to { com.eutimea.app.widgets.ShoppingWidget() },
            "Now" to { com.eutimea.app.widgets.NowWidget() },
        )
        val specs = intent.getStringExtra("specs").orEmpty().split(";").filter { it.isNotBlank() }
        scope.launch {
            for (spec in specs) {
                val parts = spec.split(":")
                val widget = widgets[parts[0]]?.invoke() ?: continue
                val w = parts[1].toFloat()
                val h = parts[2].toFloat()
                val keyguard = parts.getOrNull(3) == "keyguard"
                val options = Bundle().apply {
                    putInt(AppWidgetManager.OPTION_APPWIDGET_HOST_CATEGORY,
                        if (keyguard) AppWidgetProviderInfo.WIDGET_CATEGORY_KEYGUARD else AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN)
                }
                column.addView(TextView(this@WidgetGalleryActivity).apply {
                    text = "${parts[0]} ${w.toInt()}×${h.toInt()}${if (keyguard) " · bloqueio" else ""}"
                    setTextColor(Color.WHITE); setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
                    setPadding(0, (10 * density).toInt(), 0, (4 * density).toInt())
                })
                try {
                    val views = widget.compose(this@WidgetGalleryActivity, options = options, size = DpSize(w.dp, h.dp))
                    val view = views.apply(this@WidgetGalleryActivity, column)
                    column.addView(view, LinearLayout.LayoutParams((w * density).toInt(), (h * density).toInt()))
                    // "export": also save the widget alone, transparent around its corners, for picker previews.
                    // "export": write where the widget is on screen, so a screen capture can be cut to it.
                    if (intent.getBooleanExtra("export", false)) view.post {
                        val at = IntArray(2).also { view.getLocationOnScreen(it) }
                        java.io.File(filesDir, "preview-${parts[0]}.txt").writeText("${at[0]} ${at[1]} ${view.width} ${view.height}")
                    }
                } catch (e: Exception) {
                    column.addView(TextView(this@WidgetGalleryActivity).apply { text = "erro: $e"; setTextColor(Color.YELLOW) })
                }
            }
        }
    }

    override fun onDestroy() { scope.cancel(); super.onDestroy() }
}
