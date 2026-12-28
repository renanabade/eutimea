import CryptoKit
import Foundation
import Security

/**
 * The widgets' private copy of what the app last showed (WidgetStore.kt on Android). Names of
 * practices and tasks are personal data, so the file is sealed with AES-GCM under a key kept in
 * this device's keychain (shared with the extensions through the app group, never in a backup).
 * Losing the key (restored backup, new phone) only means the widget asks to open the app again.
 *
 * The app and its extensions run as separate processes, so every read-modify-write holds a file
 * lock in the app group for the few milliseconds it takes.
 */
enum SharedStore {
    struct Pending: Equatable {
        let key: String
        let done: Bool
        let at: Int64
    }

    enum Failure: Error { case unavailable, tooLarge, invalid }

    static let maxSnapshotBytes = 512 * 1024
    private static let snapshotFile = "snapshot.bin"
    private static let pendingFile = "pending.bin"

    // MARK: Keychain

    private static let service = "com.eutimea.shared"

    private static func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            // An app group is also a keychain access group shared by the app and its extensions.
            kSecAttrAccessGroup as String: Eutimea.appGroup,
        ]
    }

    static func keychain(_ account: String) -> Data? {
        var request = query(account)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    static func setKeychain(_ data: Data?, _ account: String) {
        SecItemDelete(query(account) as CFDictionary)
        guard let data else { return }
        var item = query(account)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    /**
     * The app's session cookie, copied from its own jar (HTTPCookieStorage) each time the app
     * publishes, so a check on the widget reaches the server with the app closed. The Android
     * widget reads the WebView jar in-process; here the extension is another process.
     */
    static var sessionCookie: String? {
        get { keychain("session-cookie").flatMap { String(data: $0, encoding: .utf8) } }
        set { setKeychain(newValue.flatMap { $0.data(using: .utf8) }, "session-cookie") }
    }

    private static func sealKey() -> SymmetricKey? {
        if let stored = keychain("seal-key"), stored.count == 32 { return SymmetricKey(data: stored) }
        let fresh = SymmetricKey(size: .bits256)
        setKeychain(fresh.withUnsafeBytes { Data($0) }, "seal-key")
        guard let stored = keychain("seal-key"), stored.count == 32 else { return nil }
        return SymmetricKey(data: stored)
    }

    // MARK: Files

    private static func url(_ name: String) -> URL? { Eutimea.container?.appendingPathComponent(name) }

    private static func read(_ name: String) -> Data? {
        guard let url = url(name), let sealed = try? Data(contentsOf: url),
              let box = try? AES.GCM.SealedBox(combined: sealed), let key = sealKey() else { return nil }
        return try? AES.GCM.open(box, using: key)
    }

    private static func write(_ name: String, _ plain: Data) throws {
        guard let url = url(name), let key = sealKey(), let sealed = try AES.GCM.seal(plain, using: key).combined else {
            throw Failure.unavailable
        }
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try sealed.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static func remove(_ name: String) {
        if let url = url(name) { try? FileManager.default.removeItem(at: url) }
    }

    private static let local = NSLock()

    /// One writer at a time across the app and the extensions.
    static func locked<T>(_ body: () throws -> T) rethrows -> T {
        local.lock()
        defer { local.unlock() }
        var descriptor: Int32 = -1
        if let dir = Eutimea.container {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            descriptor = Darwin.open(dir.appendingPathComponent("store.lock").path, O_CREAT | O_RDWR, 0o600)
            if descriptor >= 0 { flock(descriptor, LOCK_EX) }
        }
        defer {
            if descriptor >= 0 {
                flock(descriptor, LOCK_UN)
                close(descriptor)
            }
        }
        return try body()
    }

    // MARK: Snapshot

    private static func raw() -> NSMutableDictionary? {
        guard let data = read(snapshotFile) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data, options: [.mutableContainers])) as? NSMutableDictionary
    }

    private static func commit(_ json: NSMutableDictionary) throws {
        try write(snapshotFile, try JSONSerialization.data(withJSONObject: json))
    }

    static func snapshot() -> Snapshot? {
        locked { raw().flatMap { ($0 as? [String: Any]).flatMap { try? Snapshot.parse($0) } } }
    }

    static func account() -> String? {
        locked { raw()?["account"] as? String }
    }

    /// The app publishes what it shows. Checks still waiting for the server win over it.
    static func save(_ data: Data) throws {
        guard data.count <= maxSnapshotBytes else { throw Failure.tooLarge }
        guard let json = (try? JSONSerialization.jsonObject(with: data, options: [.mutableContainers])) as? NSMutableDictionary,
              let plain = json as? [String: Any], let next = try? Snapshot.parse(plain) else { throw Failure.invalid }
        try locked {
            let previous = raw()?["account"] as? String
            if let previous, previous != next.account { remove(pendingFile) }
            for item in readPending() { Snapshot.applyDone(json, key: item.key, done: item.done) }
            try commit(json)
        }
    }

    /// A tap on a widget or a notification: drawn at once, remembered until the server or the app confirms.
    @discardableResult
    static func setDone(_ key: String, _ done: Bool) -> Bool {
        locked {
            guard let json = raw() else { return false }
            Snapshot.applyDone(json, key: key, done: done)
            do { try commit(json) } catch { return false }
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            try? writePending(readPending().filter { $0.key != key } + [Pending(key: key, done: done, at: now)])
            return true
        }
    }

    /// Server state for one rhythm week ([prefix] = "week-YYYY-MM-DD"). Keys still queued keep the widget's value.
    static func mergeServerDone(account: String, prefix: String, done: Set<String>) -> Bool {
        locked {
            guard let json = raw(), json["account"] as? String == account,
                  let days = (json["rhythm"] as? NSDictionary)?["days"] as? NSArray else { return false }
            let queued = Set(readPending().map(\.key))
            var changed = false
            for case let day as NSDictionary in days {
                for case let item as NSMutableDictionary in (day["items"] as? NSArray) ?? [] {
                    guard let key = item["key"] as? String, !queued.contains(key) else { continue }
                    let parts = key.components(separatedBy: "|")
                    guard parts.count > 1, parts[1].hasPrefix("\(prefix)-") else { continue }
                    let value = done.contains(key)
                    if (item["done"] as? Bool) != value {
                        item["done"] = value
                        changed = true
                    }
                }
            }
            if changed { try? commit(json) }
            return changed
        }
    }

    /// The streak as the server counts it now.
    static func setStreak(account: String, sourceId: String, current: Int, best: Int) -> Bool {
        locked {
            guard let json = raw(), json["account"] as? String == account,
                  let rhythm = json["rhythm"] as? NSMutableDictionary, rhythm["sourceId"] as? String == sourceId else { return false }
            let before = rhythm["streak"] as? NSDictionary
            if (before?["current"] as? NSNumber)?.intValue == current && (before?["best"] as? NSNumber)?.intValue == best { return false }
            rhythm["streak"] = ["current": current, "best": best]
            try? commit(json)
            return true
        }
    }

    /// The range the snapshot's events cover and the calendars it may show (nativeWidgets.ts).
    static func eventQuery() -> (from: String, to: String, sources: Set<String>)? {
        locked {
            guard let json = raw(), let range = json["eventRange"] as? NSDictionary,
                  let from = range["from"] as? String, let to = range["to"] as? String,
                  let ids = json["eventSources"] as? [Any] else { return nil }
            let sources = Set(ids.compactMap { $0 as? String }.filter { !$0.isEmpty })
            return sources.isEmpty ? nil : (from, to, sources)
        }
    }

    /// Replaces the snapshot's events with occurrences from GET /api/agenda, filtered to the widget's
    /// calendars and range, in the order and shape nativeWidgets.ts builds. A done mark the device
    /// already had for the same key stays.
    static func setEvents(account: String, occurrences: [[String: Any]]) -> Bool {
        locked {
            guard let json = raw(), json["account"] as? String == account,
                  let range = json["eventRange"] as? NSDictionary,
                  let from = range["from"] as? String, let to = range["to"] as? String,
                  let ids = json["eventSources"] as? [Any] else { return false }
            let sources = Set(ids.compactMap { $0 as? String })
            let previous = (json["events"] as? [[String: Any]]) ?? []
            let doneBefore = Set(previous.filter { ($0["done"] as? Bool) == true }.compactMap { $0["key"] as? String })
            func str(_ o: [String: Any], _ key: String) -> String? { (o[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
            var events: [[String: Any]] = occurrences.compactMap { o in
                guard let source = o["source_id"] as? String, sources.contains(source),
                      let key = str(o, "source_key"), let date = str(o, "viewer_date") ?? str(o, "date"),
                      date >= from, date <= to else { return nil }
                let allDay = (o["all_day"] as? Bool) ?? false
                let start: Any = allDay ? NSNull() : (str(o, "viewer_start_time") ?? str(o, "start_time")).map { $0 as Any } ?? NSNull()
                let end: Any = allDay ? NSNull() : (str(o, "viewer_end_time") ?? str(o, "end_time")).map { $0 as Any } ?? NSNull()
                return ["key": key, "title": (o["title"] as? String) ?? "", "date": date, "start": start, "end": end,
                        "allDay": allDay, "done": doneBefore.contains(key),
                        "tone": str(o, "tone").map { $0 as Any } ?? NSNull(), "birthday": (o["event_kind"] as? String) == "birthday"]
            }
            events.sort { a, b in
                let da = a["date"] as? String ?? "", db = b["date"] as? String ?? ""
                if da != db { return da < db }
                let aa = (a["allDay"] as? Bool) ?? false, ab = (b["allDay"] as? Bool) ?? false
                if aa != ab { return aa }
                return (a["start"] as? String ?? "") < (b["start"] as? String ?? "")
            }
            let next = Array(events.prefix(200))
            let before = try? JSONSerialization.data(withJSONObject: previous, options: [.sortedKeys])
            let after = try? JSONSerialization.data(withJSONObject: next, options: [.sortedKeys])
            if before == after { return false }
            json["events"] = next
            try? commit(json)
            return true
        }
    }

    // MARK: Pending checks

    private static func readPending() -> [Pending] {
        guard let data = read(pendingFile), let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
        return array.compactMap { item in
            guard let key = item["key"] as? String, let done = item["done"] as? Bool, let at = (item["at"] as? NSNumber)?.int64Value else { return nil }
            return Pending(key: key, done: done, at: at)
        }
    }

    private static func writePending(_ items: [Pending]) throws {
        if items.isEmpty { return remove(pendingFile) }
        let array = items.map { ["key": $0.key, "done": $0.done, "at": $0.at] as [String: Any] }
        try write(pendingFile, try JSONSerialization.data(withJSONObject: array))
    }

    static func pending() -> [Pending] { locked { readPending() } }

    /// Removes only the entries that were confirmed; a newer tap on the same item stays queued.
    static func acknowledge(account: String, confirmed: [Pending]) {
        locked {
            guard raw()?["account"] as? String == account else { return }
            try? writePending(readPending().filter { item in !confirmed.contains { $0.key == item.key && $0.at == item.at } })
        }
    }

    /// Logout, account deletion or another account: nothing from the old one may stay.
    static func clear() {
        locked {
            remove(snapshotFile)
            remove(pendingFile)
        }
        sessionCookie = nil
    }
}
