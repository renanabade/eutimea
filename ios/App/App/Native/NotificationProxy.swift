import Capacitor
import UIKit
import UserNotifications

/**
 * Sits in front of Capacitor's NotificationRouter: the app's own reminders (identifiers "eut.")
 * are handled here, everything else (calendar reminders from LocalNotifications) goes on to the
 * router. Installed at launch, so a "Feito" tapped while the app was closed still counts, and
 * again once the bridge has set its router.
 */
final class NotificationProxy: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationProxy()

    private weak var next: UNUserNotificationCenterDelegate?
    /// Responses for the router that arrived before it existed (a cold start from a calendar reminder).
    private var held: [(UNNotificationResponse, () -> Void)] = []

    func install() {
        let center = UNUserNotificationCenter.current()
        if let current = center.delegate, current !== self { next = current }
        center.delegate = self
        guard let next else { return }
        let waiting = held
        held = []
        for (response, done) in waiting {
            next.userNotificationCenter?(center, didReceive: response, withCompletionHandler: done) ?? done()
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        if Notifier.isOurs(notification.request.identifier) {
            completionHandler([.banner, .list, .sound])
        } else if let next, next.responds(to: #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:))) {
            next.userNotificationCenter?(center, willPresent: notification, withCompletionHandler: completionHandler)
        } else {
            completionHandler([])
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let request = response.notification.request
        guard Notifier.isOurs(request.identifier) else {
            if let next {
                next.userNotificationCenter?(center, didReceive: response, withCompletionHandler: completionHandler) ?? completionHandler()
            } else {
                held.append((response, completionHandler))
            }
            return
        }
        let info = request.content.userInfo
        if response.actionIdentifier == Notifier.doneAction, let key = info["key"] as? String, !key.isEmpty {
            Task { @MainActor in
                let task = UIApplication.shared.beginBackgroundTask(withName: "eutimea-done")
                await Notifier.setDone(key, true)
                center.removeDeliveredNotifications(withIdentifiers: [request.identifier])
                completionHandler()
                UIApplication.shared.endBackgroundTask(task)
            }
            return
        }
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            // The same deep link a widget opens; the App plugin hands it to the page (appUrlOpen).
            let url = Eutimea.widgetURL((info["path"] as? String) ?? "today")
            Task { @MainActor in
                _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
            }
        }
        completionHandler()
    }
}
