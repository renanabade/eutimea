import ActivityKit
import AppIntents
import Foundation
import WidgetKit

/// The workout Live Activity: what never changes while it lasts, and the state the app updates.
@available(iOS 16.1, *)
struct WorkoutActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var exercise: String
        /// "exercício 2 de 5"
        var exerciseLine: String
        /// "série 2 de 4"
        var setLine: String
        /// "2/4", for the compact island
        var progress: String
        var load: String?
        var marks: [Bool]
        var setKey: String?
        var setDone: String
        var finished: Bool
        var finishedLine: String
        var doneCount: Int
        /// The "descanso {t}" label split around the countdown.
        var restBefore: String
        var restAfter: String
        var restStart: Date?
        var restEnd: Date?
    }

    let sourceId: String
    let sessionKey: String
    let title: String
    let tintLight: UInt32
    let tintDark: UInt32
}

@available(iOS 16.1, *)
extension WorkoutActivityAttributes {
    init(_ run: WorkoutRun) {
        self.init(sourceId: run.sourceId, sessionKey: run.sessionKey, title: run.title, tintLight: run.tintLight, tintDark: run.tintDark)
    }
}

@available(iOS 16.1, *)
extension WorkoutActivityAttributes.ContentState {
    /// The state for [run], in the app's language (the snapshot labels); [previous] carries the rest on.
    init(_ run: WorkoutRun, _ s: Snapshot, previous: Self?, now: Date) {
        let rest = s.label("rest").components(separatedBy: "{t}")
        let window = WorkoutRun.rest(
            run, previousDone: previous?.doneCount,
            previous: previous.flatMap { p in p.restStart.flatMap { start in p.restEnd.map { (start: start, end: $0) } } }, now: now)
        self.init(
            exercise: run.exercise,
            exerciseLine: s.fill("exerciseOf", ["n": run.exerciseIndex + 1, "m": run.exerciseCount]),
            setLine: s.fill("setOf", ["n": run.setIndex + 1, "m": run.setCount]),
            progress: "\(run.setIndex + 1)/\(run.setCount)",
            load: run.load, marks: run.marks, setKey: run.setKey, setDone: s.label("setDone"),
            finished: run.finished, finishedLine: s.label("workoutDone"), doneCount: run.doneCount,
            restBefore: rest.first ?? "", restAfter: rest.count > 1 ? rest[1] : "",
            restStart: window?.start, restEnd: window?.end)
    }

    /// The countdown to draw, unless it ran out (the system marks the activity stale at its end).
    func restWindow(stale: Bool) -> ClosedRange<Date>? {
        guard !stale, !finished, let restStart, let restEnd, restEnd > restStart else { return nil }
        return restStart...restEnd
    }
}

/**
 * "Série feita" on the Live Activity and on the Série em andamento widget. A LiveActivityIntent
 * runs in the app's process, so the mark is sent and the activity follows it at once.
 */
@available(iOS 17.0, *)
struct WorkoutSetIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "widget.intent.toggle"
    static var isDiscoverable = false

    @Parameter(title: "widget.intent.key") var key: String

    init() {}
    init(key: String) { self.key = key }

    func perform() async throws -> some IntentResult {
        #if EUTIMEA_APP
        await Notifier.setDone(key, true)
        await WorkoutActivity.sync()
        #else
        if SharedStore.setDone(key, true) { WidgetCenter.shared.reloadAllTimelines() }
        #endif
        return .result()
    }
}
