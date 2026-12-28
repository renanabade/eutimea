import ActivityKit
import Foundation

/**
 * Starts, follows and ends the workout Live Activity from the snapshot the app publishes and from
 * "Série feita". One at a time. Swiped away, it comes back only with the next set marked; the
 * person can also turn Live Activities off in the phone's Settings.
 */
actor WorkoutActivity {
    private static let shared = WorkoutActivity()
    private static let shownKey = "workout.live"

    static func sync(now: Date = Date()) async {
        guard #available(iOS 16.2, *) else { return }
        await shared.follow(now: now)
    }

    /// Sign-out or another account: nothing of the old one stays on the Lock Screen.
    static func endAll() async {
        guard #available(iOS 16.2, *) else { return }
        await shared.end(Activity<WorkoutActivityAttributes>.activities)
    }

    @available(iOS 16.2, *)
    private func end(_ activities: [Activity<WorkoutActivityAttributes>]) async {
        for activity in activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    @available(iOS 16.2, *)
    private func follow(now: Date) async {
        // An ended one keeps its "Treino concluído" until its own dismissal.
        let shown = Activity<WorkoutActivityAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
        let today = LocalDay(now)
        guard let snapshot = SharedStore.snapshot(),
              let run = WorkoutRun.of(snapshot, today: today, following: shown.first?.attributes.sessionKey) else {
            return await end(shown)
        }
        let same = shown.first { $0.attributes.sourceId == run.sourceId && $0.attributes.sessionKey == run.sessionKey }
        await end(shown.filter { $0.id != same?.id })
        let state = WorkoutActivityAttributes.ContentState(run, snapshot, previous: same?.content.state, now: now)
        let mark = "\(today.iso)|\(run.sessionKey)|"
        if let same {
            if run.finished {
                await same.end(ActivityContent(state: state, staleDate: nil), dismissalPolicy: .after(now.addingTimeInterval(15 * 60)))
            } else if same.content.state != state {
                await same.update(ActivityContent(state: state, staleDate: state.restEnd))
            }
        } else if !run.finished, ActivityAuthorizationInfo().areActivitiesEnabled {
            // Not again for the same sets: it was swiped away, or the app is only coming back to the front.
            let last = Eutimea.defaults.string(forKey: Self.shownKey)
            if let last, last.hasPrefix(mark), let count = Int(last.dropFirst(mark.count)), run.doneCount <= count { return }
            _ = try? Activity.request(attributes: WorkoutActivityAttributes(run),
                                      content: ActivityContent(state: state, staleDate: state.restEnd), pushType: nil)
        }
        Eutimea.defaults.set(mark + String(run.doneCount), forKey: Self.shownKey)
    }
}
