import AppIntents
import WidgetKit

/// A check on a widget: the same queue and endpoint as the Android ToggleAction. The widget
/// redraws from the store right after; the request goes out from the timeline (EutimeaProvider).
struct ToggleIntent: AppIntent {
    static var title: LocalizedStringResource = "widget.intent.toggle"
    static var isDiscoverable = false

    @Parameter(title: "widget.intent.key") var key: String
    @Parameter(title: "widget.intent.done") var done: Bool

    init() {}

    init(key: String, done: Bool) {
        self.key = key
        self.done = done
    }

    func perform() async throws -> some IntentResult {
        guard SharedStore.setDone(key, done) else { return .result() }
        if done {
            Notifier.removeDelivered(for: key)
            await Notifier.celebrateIfComplete()
        }
        await Notifier.replan()
        return .result()
    }
}

/// The period picked on the Ritmo semanal strip.
struct ChoosePeriodIntent: AppIntent {
    static var title: LocalizedStringResource = "widget.intent.period"
    static var isDiscoverable = false

    @Parameter(title: "widget.intent.period") var period: String

    init() {}
    init(period: String?) { self.period = period ?? "none" }

    func perform() async throws -> some IntentResult {
        WidgetPicks.pickPeriod(period)
        return .result()
    }
}

/// The day picked on the month or the agenda week.
struct SelectDayIntent: AppIntent {
    static var title: LocalizedStringResource = "widget.intent.day"
    static var isDiscoverable = false

    @Parameter(title: "widget.intent.day") var day: String

    init() {}
    init(day: LocalDay) { self.day = day.iso }

    func perform() async throws -> some IntentResult {
        WidgetPicks.pickDay(day)
        return .result()
    }
}

/// Agora: the draw lives on the widget, as on the Now screen it is never saved ("estado efêmero").
struct NowStepIntent: AppIntent {
    static var title: LocalizedStringResource = "widget.intent.now"
    static var isDiscoverable = false

    @Parameter(title: "widget.intent.step") var step: String

    init() {}
    init(step: String) { self.step = step }

    func perform() async throws -> some IntentResult {
        let picks = WidgetPicks.load()
        let pool = SharedStore.snapshot()?.picker?.items ?? []
        let current = picks.drawn?.id
        switch step {
        case "accept": WidgetPicks.setDrawn(current ?? dailyPick(pool)?.id ?? "", "accepted")
        case "done": WidgetPicks.setDrawn(current ?? dailyPick(pool)?.id ?? "", "done")
        default:
            // "Outra": draw again, never the one on screen when there is a choice.
            let shown = current ?? dailyPick(pool)?.id
            let choices = pool.filter { $0.id != shown }
            WidgetPicks.setDrawn((choices.isEmpty ? pool : choices).randomElement()?.id ?? "", "drawn")
        }
        return .result()
    }
}
