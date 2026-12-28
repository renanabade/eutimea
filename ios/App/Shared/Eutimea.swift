import Foundation

/// Identifiers shared by the app and its extensions.
enum Eutimea {
    static let appGroup = "group.com.eutimea.app"
    /// Production only, as on Android release builds; the widgets never talk to a local Worker.
    static let apiOrigin = "https://eutimea.com"
    static let scheme = "com.eutimea.app"

    /// Deep link a widget or notification opens; `widgetDestination` in nativeWidgets.ts accepts it.
    static func widgetURL(_ path: String) -> URL {
        URL(string: "\(scheme)://widget/\(path)") ?? URL(string: "\(scheme)://widget/today")!
    }

    static var defaults: UserDefaults { UserDefaults(suiteName: appGroup) ?? .standard }

    /// The app group folder, outside backups' reach of other apps; nil without the entitlement.
    static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("widgets", isDirectory: true)
    }
}
