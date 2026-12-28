import Capacitor
import Foundation
import UserNotifications

/// Bridge for src/lib/nativeWidgetPlugin.ts: the same four calls as the Android plugin. Calls are
/// serialized there; the store locks across processes here.
@objc(EutimeaWidgetsPlugin)
public class EutimeaWidgetsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EutimeaWidgetsPlugin"
    public let jsName = "EutimeaWidgets"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "acknowledge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    /// The session cookie of the app's own jar (CapacitorHttp keeps it in HTTPCookieStorage).
    static func sessionCookie() -> String? {
        guard let url = URL(string: Eutimea.apiOrigin), let cookies = HTTPCookieStorage.shared.cookies(for: url), !cookies.isEmpty else { return nil }
        return HTTPCookie.requestHeaderFields(with: cookies)["Cookie"]
    }

    @objc func update(_ call: CAPPluginCall) {
        guard let snapshot = call.getObject("snapshot"), JSONSerialization.isValidJSONObject(snapshot),
              let data = try? JSONSerialization.data(withJSONObject: snapshot) else {
            return call.reject("invalid_widget_snapshot")
        }
        Task.detached {
            do {
                try SharedStore.save(data)
            } catch {
                return call.reject("invalid_widget_snapshot")
            }
            SharedStore.sessionCookie = EutimeaWidgetsPlugin.sessionCookie()
            Notifier.reloadWidgets()
            await Notifier.replan()
            await WorkoutActivity.sync()
            call.resolve()
            if !SharedStore.pending().isEmpty, await WidgetSync.sendPending() { Notifier.reloadWidgets() }
        }
    }

    @objc func pending(_ call: CAPPluginCall) {
        guard let account = call.getString("account") else { return call.reject("invalid_account") }
        Task.detached {
            let items = SharedStore.account() == account ? SharedStore.pending() : []
            call.resolve(["items": items.map { ["key": $0.key, "done": $0.done, "at": Double($0.at)] as JSObject }])
        }
    }

    @objc func acknowledge(_ call: CAPPluginCall) {
        guard let account = call.getString("account") else { return call.reject("invalid_account") }
        let items: [SharedStore.Pending] = (call.getArray("items", JSObject.self) ?? []).compactMap { item in
            guard let key = item["key"] as? String, let done = item["done"] as? Bool else { return nil }
            let at = (item["at"] as? NSNumber)?.int64Value ?? (item["at"] as? Double).map { Int64($0) } ?? (item["at"] as? Int).map { Int64($0) }
            guard let at else { return nil }
            return SharedStore.Pending(key: key, done: done, at: at)
        }
        Task.detached {
            SharedStore.acknowledge(account: account, confirmed: items)
            call.resolve()
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        Task.detached {
            SharedStore.clear()
            await Notifier.clear()
            await WorkoutActivity.endAll()
            Notifier.reloadWidgets()
            call.resolve()
        }
    }
}
