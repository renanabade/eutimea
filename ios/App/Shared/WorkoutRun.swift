import Foundation

/**
 * A workout in progress, as the Live Activity shows it on the Lock Screen and the Dynamic Island:
 * today's session from its first marked set to its last. The app starts, follows and ends the
 * activity (App/Native/WorkoutActivity.swift); its views live in the widget extension.
 */
struct WorkoutRun: Equatable {
    let sourceId: String
    let sessionKey: String
    let title: String
    let exercise: String
    let exerciseIndex: Int
    let exerciseCount: Int
    let setIndex: Int
    let setCount: Int
    let load: String?
    /// The sets of this exercise, as the widget draws them (up to eight).
    let marks: [Bool]
    /// The next set to mark; nil once the session is complete.
    let setKey: String?
    /// Sets marked in the whole session: a rise means a set was just marked.
    let doneCount: Int
    /// The rest after the set marked last.
    let restSec: Int?
    let finished: Bool
    let tintLight: UInt32
    let tintDark: UInt32

    /**
     * Today's session with sets marked and sets left. With [following] (the session the activity
     * shows), that session once it is complete, so the activity can close on "Treino concluído".
     */
    static func of(_ s: Snapshot, today: LocalDay, following: String? = nil) -> WorkoutRun? {
        guard let workout = s.workout, workout.date == today else { return nil }
        func marks(_ session: Snapshot.Session) -> [Bool] { session.entries.flatMap(\.setsDone) }
        if let session = workout.sessions.first(where: { session in
            let all = marks(session)
            return !session.done && all.contains(true) && all.contains(false)
        }) {
            return make(s, workout, session, finished: false)
        }
        guard let following, let session = workout.sessions.first(where: { $0.key == following }) else { return nil }
        let all = marks(session)
        guard session.done || (!all.isEmpty && !all.contains(false)) else { return nil }
        return make(s, workout, session, finished: true)
    }

    private static func make(_ s: Snapshot, _ workout: Snapshot.Workout, _ session: Snapshot.Session, finished: Bool) -> WorkoutRun? {
        guard !session.entries.isEmpty else { return nil }
        let index = finished ? session.entries.count - 1 : session.entries.firstIndex { $0.setsDone.contains(false) } ?? 0
        let entry = session.entries[index]
        let setIndex = finished ? max(0, entry.sets - 1) : entry.setsDone.firstIndex(of: false) ?? 0
        // This exercise's rest, or the one before it while this one has not started.
        let restOf = setIndex == 0 && index > 0 ? session.entries[index - 1] : entry
        let load = entry.load.map { "\(formatLoad($0)) \(entry.unit ?? "kg")" + (entry.reps.map { " × \($0)" } ?? "") } ?? entry.reps.map { "× \($0)" }
        let title = [session.title, workout.title].first { !$0.isEmpty } ?? s.label("workout")
        let tint = tint(workout.color, s)
        return WorkoutRun(
            sourceId: workout.sourceId, sessionKey: session.key, title: title, exercise: entry.name,
            exerciseIndex: index, exerciseCount: session.entries.count, setIndex: setIndex, setCount: max(1, entry.sets),
            load: load, marks: Array(entry.setsDone.prefix(8)),
            setKey: finished || setIndex >= entry.setKeys.count ? nil : entry.setKeys[setIndex],
            doneCount: session.entries.reduce(0) { $0 + $1.setsDone.filter { $0 }.count },
            restSec: restOf.restSec, finished: finished, tintLight: tint.light, tintDark: tint.dark)
    }

    /// The source color for light and dark (Ink.source in the widgets), else the accent.
    static func tint(_ color: Snapshot.SourceColor, _ s: Snapshot) -> (light: UInt32, dark: UInt32) {
        if let hex = color.hex { return (hex, hex) }
        let n = color.cat
        guard n >= 1, n <= s.light.cats.count, n <= s.dark.cats.count else { return (0xFF181B1F, 0xFFECEFF3) }
        return (s.light.cats[n - 1], s.dark.cats[n - 1])
    }

    /**
     * The rest countdown: it starts when a set is marked and lasts the exercise's rest; while no
     * new set is marked, the running one is kept. Unmarking or finishing stops it.
     * [previousDone] is nil when the activity is about to start.
     */
    static func rest(_ run: WorkoutRun, previousDone: Int?, previous: (start: Date, end: Date)?, now: Date) -> (start: Date, end: Date)? {
        guard !run.finished else { return nil }
        let marked = previousDone.map { run.doneCount > $0 } ?? (run.doneCount == 1)
        if marked, let seconds = run.restSec, seconds > 0 { return (now, now.addingTimeInterval(TimeInterval(seconds))) }
        if previousDone == run.doneCount, let previous, previous.end > now { return previous }
        return nil
    }
}

func formatLoad(_ load: Double) -> String {
    load.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(load)) : String(load)
}
