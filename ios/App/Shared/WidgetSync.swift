import Foundation

/// The three requests the widgets make, through the same endpoints the app uses, with the app's own session.
enum Api {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        return URLSession(configuration: config)
    }()

    private static func request(_ path: String, _ query: [URLQueryItem] = [], cookie: String) -> URLRequest? {
        guard var parts = URLComponents(string: Eutimea.apiOrigin + path) else { return nil }
        if !query.isEmpty { parts.queryItems = query }
        guard let url = parts.url else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.setValue(Eutimea.apiOrigin, forHTTPHeaderField: "Origin")
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        return request
    }

    /// POST /api/completion/toggle with an explicit state, so a retry is idempotent. -1 when offline.
    static func toggle(cookie: String, key: String, done: Bool) async -> Int {
        guard var request = request("/api/completion/toggle", cookie: cookie) else { return -1 }
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["source_key": key, "done": done])
        guard let (_, response) = try? await session.data(for: request) else { return -1 }
        return (response as? HTTPURLResponse)?.statusCode ?? -1
    }

    private static func json(_ request: URLRequest?) async -> [String: Any]? {
        guard let request, let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// GET /api/completion?scope_prefix=week-…
    static func doneKeys(cookie: String, prefix: String) async -> Set<String>? {
        guard let body = await json(request("/api/completion", [URLQueryItem(name: "scope_prefix", value: prefix)], cookie: cookie)) else { return nil }
        return Set((body["done_keys"] as? [Any] ?? []).compactMap { $0 as? String })
    }

    /// GET /api/completion/rhythm-streak; nil when it failed or the person hides progress.
    static func streak(cookie: String, sourceId: String) async -> (current: Int, best: Int)? {
        guard let body = await json(request("/api/completion/rhythm-streak", [URLQueryItem(name: "source_id", value: sourceId)], cookie: cookie)),
              body["progress_hidden"] as? Bool != true else { return nil }
        return ((body["current"] as? NSNumber)?.intValue ?? 0, (body["best"] as? NSNumber)?.intValue ?? 0)
    }

    /// GET /api/agenda?scope=calendars — the same read the app makes, in the device's time zone.
    static func agenda(cookie: String, from: String, to: String) async -> [[String: Any]]? {
        guard let body = await json(request("/api/agenda", [
            URLQueryItem(name: "scope", value: "calendars"), URLQueryItem(name: "from", value: from),
            URLQueryItem(name: "to", value: to), URLQueryItem(name: "viewer_tz", value: TimeZone.current.identifier),
        ], cookie: cookie)) else { return nil }
        return body["occurrences"] as? [[String: Any]]
    }
}

/// CompletionWorker and SyncWorker of the Android widgets.
enum WidgetSync {
    /**
     * Sends the checks made on widgets and notifications. 404/422: the item is gone or no longer
     * shared, nothing left to write. 401/403: signed out here; the queue waits for the same
     * account (it is wiped on an account change). Anything else stays for the next try.
     */
    @discardableResult
    static func sendPending() async -> Bool {
        guard let account = SharedStore.account(), let cookie = SharedStore.sessionCookie else { return false }
        var confirmed: [SharedStore.Pending] = []
        for item in SharedStore.pending() {
            let code = await Api.toggle(cookie: cookie, key: item.key, done: item.done)
            if [200, 404, 422].contains(code) { confirmed.append(item) } else if code == 401 || code == 403 { break }
        }
        SharedStore.acknowledge(account: account, confirmed: confirmed)
        // The streak may have moved.
        if !confirmed.isEmpty { await pull() }
        return !confirmed.isEmpty
    }

    /**
     * Brings in rhythm marks made on another device or on the web, so the widget follows the app
     * without being opened. Checks still waiting in the queue win.
     */
    @discardableResult
    static func pull() async -> Bool {
        guard let account = SharedStore.account(), let cookie = SharedStore.sessionCookie,
              let snapshot = SharedStore.snapshot(), let week = snapshot.weekOf(.today) else { return false }
        let prefixes = Set(week.flatMap(\.items).compactMap { item -> String? in
            let parts = item.key.components(separatedBy: "|")
            guard parts.count > 1 else { return nil }
            let scope = parts[1].components(separatedBy: "-dow-")[0]
            return scope.hasPrefix("week-") ? scope : nil
        })
        var changed = false
        for prefix in prefixes {
            guard let done = await Api.doneKeys(cookie: cookie, prefix: prefix) else { return changed }
            changed = SharedStore.mergeServerDone(account: account, prefix: prefix, done: done) || changed
        }
        if let rhythm = snapshot.rhythm, !rhythm.hideProgress, let streak = await Api.streak(cookie: cookie, sourceId: rhythm.sourceId) {
            changed = SharedStore.setStreak(account: account, sourceId: rhythm.sourceId, current: streak.current, best: streak.best) || changed
        }
        // Appointments: the Calendar widget keeps up with the agenda without the app open (only the calendars
        // the app has already set to show; the text arrives decrypted by the server, as in the app).
        if let query = SharedStore.eventQuery(), let occurrences = await Api.agenda(cookie: cookie, from: query.from, to: query.to) {
            changed = SharedStore.setEvents(account: account, occurrences: occurrences) || changed
        }
        return changed
    }
}
