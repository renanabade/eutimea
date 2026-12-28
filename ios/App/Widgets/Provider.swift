import SwiftUI
import WidgetKit

/// Choices made on a widget: widget state only, they never change data (README, Interações).
/// Each lasts while the day (and for the period, the period of now) stays the same.
struct WidgetPicks {
    var day: LocalDay?
    var period: String?
    var drawn: (id: String, phase: String)?

    private static let dayKey = "widget.day"
    private static let periodKey = "widget.period"
    private static let drawnKey = "widget.drawn"

    static func load(now: Date = Date()) -> WidgetPicks {
        let defaults = Eutimea.defaults
        let today = LocalDay(now).iso
        var picks = WidgetPicks()
        if let parts = defaults.string(forKey: dayKey)?.components(separatedBy: "|"), parts.count == 2, parts[0] == today {
            picks.day = LocalDay(parts[1])
        }
        if let parts = defaults.string(forKey: periodKey)?.components(separatedBy: "|"), parts.count == 3,
           parts[0] == today, parts[1] == currentMoment(now) {
            picks.period = parts[2]
        }
        if let parts = defaults.string(forKey: drawnKey)?.components(separatedBy: "|"), parts.count == 3, parts[0] == today {
            picks.drawn = (parts[1], parts[2])
        }
        return picks
    }

    static func pickDay(_ day: String) {
        Eutimea.defaults.set("\(LocalDay.today.iso)|\(day)", forKey: dayKey)
    }

    static func pickPeriod(_ period: String) {
        Eutimea.defaults.set("\(LocalDay.today.iso)|\(currentMoment())|\(period)", forKey: periodKey)
    }

    static func setDrawn(_ id: String, _ phase: String) {
        Eutimea.defaults.set("\(LocalDay.today.iso)|\(id)|\(phase)", forKey: drawnKey)
    }
}

struct EutimeaEntry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot?
    let picks: WidgetPicks
    let size: CGSize

    var today: LocalDay { LocalDay(date) }
}

/**
 * One timeline for every widget: an entry now and one at each turn of the day (6h, 12h, 18h,
 * midnight), the hours the Today screen uses for its periods, plus 21h for the streak widget's
 * last-hours mood. After drawing, it does what the
 * Android workers do in the background: sends checks still queued, brings marks made elsewhere
 * and plans the reminders again; when anything moved, the widgets redraw.
 */
struct EutimeaProvider: TimelineProvider {
    func placeholder(in context: Context) -> EutimeaEntry {
        EutimeaEntry(date: Date(), snapshot: Sample.snapshot, picks: WidgetPicks(), size: context.displaySize)
    }

    func getSnapshot(in context: Context, completion: @escaping (EutimeaEntry) -> Void) {
        let stored = context.isPreview ? nil : SharedStore.snapshot()
        completion(EutimeaEntry(date: Date(), snapshot: stored ?? (context.isPreview ? Sample.snapshot : nil), picks: .load(), size: context.displaySize))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<EutimeaEntry>) -> Void) {
        let now = Date()
        let snapshot = SharedStore.snapshot()
        let picks = WidgetPicks.load(now: now)
        let turns = Self.turns(after: now)
        var entries = [EutimeaEntry(date: now, snapshot: snapshot, picks: picks, size: context.displaySize)]
        // Later entries drop the picks: on another period or day the widget follows the clock again.
        entries += turns.map { EutimeaEntry(date: $0, snapshot: snapshot, picks: WidgetPicks.load(now: $0), size: context.displaySize) }
        // Back in half an hour for marks made elsewhere (SyncWorker runs every 30 min on Android).
        completion(Timeline(entries: entries, policy: .after(min(turns.first ?? now, now.addingTimeInterval(30 * 60)))))
        guard snapshot != nil else { return }
        Task {
            let sent = await WidgetSync.sendPending()
            var pulled = false
            if !sent { pulled = await WidgetSync.pull() }
            await Notifier.replan()
            if sent || pulled { WidgetCenter.shared.reloadAllTimelines() }
        }
    }

    /// The next turns of the day, 20 s late so "now" is already the new period.
    static func turns(after now: Date) -> [Date] {
        let today = LocalDay(now)
        let candidates = [today.at(hour: 6), today.at(hour: 12), today.at(hour: 18), today.at(hour: 21), today.adding(1).at(hour: 0),
                          today.adding(1).at(hour: 6), today.adding(1).at(hour: 12)]
        return candidates.map { $0.addingTimeInterval(20) }.filter { $0 > now }.prefix(4).map { $0 }
    }
}

/// The frame every widget shares: system background, the signed-out state, and the app's deep link.
struct WidgetFrame<Content: View>: View {
    let entry: EutimeaEntry
    var url: URL? = nil
    @ViewBuilder let content: (Snapshot) -> Content

    var body: some View {
        Group {
            if let snapshot = entry.snapshot {
                content(snapshot).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                SignedOut()
            }
        }
        .widgetURL(url)
        .containerBackground(for: .widget) { Color(uiColor: .systemBackground) }
    }
}

/// The family a preview render asks for (WidgetPreviews); in a real widget the system's own.
private struct PreviewFamilyKey: EnvironmentKey {
    static let defaultValue: WidgetFamily? = nil
}

extension EnvironmentValues {
    var previewFamily: WidgetFamily? {
        get { self[PreviewFamilyKey.self] }
        set { self[PreviewFamilyKey.self] = newValue }
    }
}
