import Capacitor
import UIKit

/// The Capacitor screen with the app's own native plugins registered (local plugins are not
/// discovered from the Swift package like the npm ones).
final class EutimeaBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(EutimeaWidgetsPlugin())
        bridge?.registerPluginInstance(EutimeaApplePlugin())
        // The bridge has just made its NotificationRouter the delegate; stand in front of it again.
        NotificationProxy.shared.install()
    }
}

/**
 * Text shared from another app (the Share extension). The extension opens
 * com.eutimea.app://share?text=…, as the Android SEND intent does; when iOS does not let it open
 * the app, the text waits in the app group and is handed over the next time the app is active.
 * The page asks what to make of it and never saves on its own.
 */
enum ShareHandoff {
    static let key = "pendingShare"

    static func deliverPending() {
        let defaults = Eutimea.defaults
        guard let text = defaults.string(forKey: key) else { return }
        defaults.removeObject(forKey: key)
        var parts = URLComponents()
        parts.scheme = Eutimea.scheme
        parts.host = "share"
        parts.queryItems = [URLQueryItem(name: "text", value: text)]
        guard let url = parts.url else { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }
}
