import Foundation
import UserNotifications
import WidgetKit

/// The device's own reminders (NoticePlan), handed to iOS. Calendar reminders stay with the app's LocalNotifications.
enum Notifier {
    static let doneCategory = "eut.done"
    static let doneAction = "eut.done"

    static func isOurs(_ identifier: String) -> Bool { identifier.hasPrefix(NoticePlan.prefix) }

    /// The app was opened: the away ladder restarts from here.
    static func markOpened() {
        Eutimea.defaults.set(Date().timeIntervalSince1970, forKey: "openedAt")
        Task { await replan() }
    }

    static func lastSeen(_ snapshot: Snapshot) -> Date? {
        let seen = max(Eutimea.defaults.double(forKey: "openedAt"), Double(snapshot.updatedAt) / 1000)
        return seen > 0 ? Date(timeIntervalSince1970: seen) : nil
    }

    /// Replaces every notification of ours from the current snapshot. Called whenever it changes.
    static func replan() async { await Planner.shared.run() }

    static func reloadWidgets() { WidgetCenter.shared.reloadAllTimelines() }

    /**
     * A check from a widget or a notification: drawn at once, queued, sent if the network allows,
     * then the reminders follow (a marked practice stays silent).
     */
    static func setDone(_ key: String, _ done: Bool) async {
        guard SharedStore.setDone(key, done) else { return }
        if done { removeDelivered(for: key) }
        reloadWidgets()
        if await WidgetSync.sendPending() { reloadWidgets() }
        await replan()
        if done { await celebrateIfComplete() }
    }

    /// A marked practice or task takes its reminder off the screen.
    static func removeDelivered(for key: String) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["\(NoticePlan.prefix)rhythm|\(key)", "\(NoticePlan.prefix)task|\(key)"])
    }

    /// Once a day, when every practice of today is marked before the evening (off by default).
    static func celebrateIfComplete() async {
        guard let snapshot = SharedStore.snapshot(), let notice = NoticePlan.complete(snapshot, now: Date()) else { return }
        let today = LocalDay.today.iso
        guard Eutimea.defaults.string(forKey: "completeSent") != today else { return }
        Eutimea.defaults.set(today, forKey: "completeSent")
        try? await UNUserNotificationCenter.current().add(Planner.request(notice))
    }

    /// Sign-out: none of the old account's reminders may fire.
    static func clear() async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter(isOurs)
        center.removePendingNotificationRequests(withIdentifiers: pending)
        let delivered = await center.deliveredNotifications().map(\.request.identifier).filter(isOurs)
        center.removeDeliveredNotifications(withIdentifiers: delivered)
    }
}

/// One plan at a time: the app, its notifications and the widgets may all ask at once.
actor Planner {
    static let shared = Planner()

    func run() async {
        let center = UNUserNotificationCenter.current()
        let ours = await center.pendingNotificationRequests().map(\.identifier).filter(Notifier.isOurs)
        let settings = await center.notificationSettings()
        let allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        guard allowed, let snapshot = SharedStore.snapshot() else {
            center.removePendingNotificationRequests(withIdentifiers: ours)
            return
        }
        await Planner.registerCategory(snapshot)
        let plan = NoticePlan.plan(snapshot, now: Date(), lastSeen: Notifier.lastSeen(snapshot))
        let wanted = Set(plan.map(\.id))
        center.removePendingNotificationRequests(withIdentifiers: ours.filter { !wanted.contains($0) })
        // The same identifier replaces the earlier request, whose text or time may have changed.
        for notice in plan { try? await center.add(Planner.request(notice)) }
    }

    /// The "Feito" button, kept beside the categories Capacitor's LocalNotifications may have set.
    static func registerCategory(_ snapshot: Snapshot) async {
        let center = UNUserNotificationCenter.current()
        let done = UNNotificationAction(identifier: Notifier.doneAction, title: snapshot.label("doneButton"), options: [])
        let category = UNNotificationCategory(
            identifier: Notifier.doneCategory, actions: [done], intentIdentifiers: [],
            hiddenPreviewsBodyPlaceholder: snapshot.label("notifyRhythmPublic"), options: [])
        let existing = await center.notificationCategories().filter { $0.identifier != Notifier.doneCategory }
        center.setNotificationCategories(existing.union([category]))
    }

    static func request(_ notice: PlannedNotice) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = notice.title
        content.body = notice.body
        content.sound = .default
        content.threadIdentifier = notice.thread
        content.userInfo = ["eutimea": 1, "path": notice.path, "key": notice.doneKey ?? ""]
        if notice.doneKey != nil { content.categoryIdentifier = Notifier.doneCategory }
        let trigger = notice.at.map { date in
            UNCalendarNotificationTrigger(
                dateMatching: localCalendar.dateComponents([.year, .month, .day, .hour, .minute], from: date), repeats: false)
        }
        return UNNotificationRequest(identifier: notice.id, content: content, trigger: trigger)
    }
}
