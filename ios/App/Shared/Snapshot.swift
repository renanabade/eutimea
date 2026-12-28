import Foundation

/// Mirror of `WidgetSnapshot` in src/lib/nativeWidgets.ts (version 2), read the way
/// android/…/widgets/WidgetSnapshot.kt reads it.
let defaultCheckins = ["manha": "09:00", "tarde": "14:00", "noite": "19:00"]
let periodOrder = ["manha", "tarde", "noite"]

struct Snapshot {
    /// What this device may announce (nativeNotifyPrefs.ts). [checkins]: "HH:MM" per period, absent when off.
    /// Notifications only on request (#73): without preferences, only items with their own time or
    /// due date notify; the summary, check-ins and away notices stay off.
    struct Notify {
        var rhythm = true
        var tasks = true
        var summary: String? = nil
        var away = false
        var checkins: [String: String] = [:]
        var complete = false
    }
    struct WorkoutEntry {
        let id: String, name: String, sets: Int, load: Double?, unit: String?, reps: String?
        let restSec: Int?, setKeys: [String], setsDone: [Bool]
    }
    struct Session {
        let key: String, title: String, letter: String, done: Bool, focus: String?, exercises: [String], entries: [WorkoutEntry]
    }
    struct Workout {
        let sourceId: String, title: String, color: SourceColor, sequence: Bool, date: LocalDay, lastDate: LocalDay?, sessions: [Session]
    }
    struct ShopItem { let key: String, title: String, qty: Int, price: Double, done: Bool }
    struct Shopping { let sourceId: String, title: String, color: SourceColor, currency: String, items: [ShopItem] }
    struct Picker { let title: String, items: [(id: String, title: String)] }

    /// Colors are ARGB, as the app sends them ("#AARRGGBB" or "#RRGGBB").
    struct Palette {
        let tones: [String: UInt32]
        let cats: [UInt32]
    }
    struct Item {
        let key: String, title: String, done: Bool, time: String?, moment: String?
        var date: LocalDay? = nil
        var itemId: String
        var remind: String? = nil
    }
    struct Day { let date: LocalDay, items: [Item] }
    /// Bills and exams with their text ready (nativeNotices.ts); the plan only schedules them.
    struct Notice { let key: String, date: LocalDay, at: String, title: String, body: String, path: String }
    /// A source's color: the chosen one, else --cat-n of the theme (sourceColor in sources.ts).
    struct SourceColor { let hex: UInt32?, cat: Int }
    struct Streak { let current: Int, best: Int }
    struct Rhythm {
        let sourceId: String, title: String, color: SourceColor, hideProgress: Bool, inToday: Bool
        let streak: Streak?, days: [Day]
    }
    struct Event {
        let key: String, title: String, date: LocalDay, start: String?, end: String?
        let allDay: Bool, done: Bool, tone: String?, birthday: Bool
    }

    let account: String
    let updatedAt: Int64
    let day: LocalDay
    let weekStart: Int
    let locale: String
    let weekdays: [String]
    let light: Palette
    let dark: Palette
    /// Face of the rhythm period labels in this theme: serif (Literata, Tinta) or sans.
    let rhythmLabelSerif: Bool
    let labels: [String: String]
    let rhythm: Rhythm?
    let tasksDate: LocalDay
    let tasks: [Item]
    let tasksColor: SourceColor
    let upcomingTasks: [Item]
    /// Practices with a reminder from the other visible rhythms, each with its `date`.
    let rhythmReminders: [Item]
    let notices: [Notice]
    let events: [Event]
    /// Open items from past days not already in `tasks`; meaningful only while `day` is today.
    let behind: Int
    let workout: Workout?
    let shopping: Shopping?
    let picker: Picker?
    let notify: Notify
    /// Account streak for the evening risk notice (0 = hidden or unknown), and whether the
    /// snapshot's day had already counted when it was built (nativeWidgets.ts).
    var accountStreak: Int = 0
    var accountCredited: Bool = false

    func label(_ key: String) -> String { labels[key] ?? key }

    /// The label with each "{name}" replaced.
    func fill(_ key: String, _ values: [String: Any]) -> String {
        values.reduce(label(key)) { text, pair in text.replacingOccurrences(of: "{\(pair.key)}", with: "\(pair.value)") }
    }

    /// Rhythm lines for [date], if the snapshot covers it (two weeks from the week start).
    func rhythmOn(_ date: LocalDay) -> [Item]? { rhythm?.days.first { $0.date == date }?.items }

    /// Days of the week that contains [date], starting at the account's first weekday.
    func weekOf(_ date: LocalDay) -> [Day]? {
        guard let days = rhythm?.days else { return nil }
        let start = date.weekStart(weekStart)
        var week: [Day] = []
        for offset in 0..<7 {
            let d = start.adding(offset)
            guard let found = days.first(where: { $0.date == d }) else { return nil }
            week.append(found)
        }
        return week
    }

    func tasksOn(_ date: LocalDay) -> [Item]? { date == tasksDate ? tasks : nil }

    func upcoming(today: LocalDay, now: String) -> [Event] {
        events.filter { $0.date > today || ($0.date == today && ($0.allDay || ($0.end ?? $0.start ?? "99:99") >= now)) }
    }
}

// MARK: - Reading

enum SnapshotError: Error { case invalid }

private extension Dictionary where Key == String, Value == Any {
    /// A non-empty string; JSON null, a missing key or "" give nil.
    func str(_ key: String) -> String? {
        guard let value = self[key] as? String, !value.isEmpty else { return nil }
        return value
    }
    func text(_ key: String, _ fallback: String = "") -> String { str(key) ?? fallback }
    func bool(_ key: String, _ fallback: Bool = false) -> Bool { (self[key] as? Bool) ?? (self[key] as? NSNumber)?.boolValue ?? fallback }
    func int(_ key: String, _ fallback: Int = 0) -> Int { (self[key] as? NSNumber)?.intValue ?? fallback }
    func double(_ key: String) -> Double? { (self[key] as? NSNumber)?.doubleValue }
    func obj(_ key: String) -> [String: Any]? { self[key] as? [String: Any] }
    func list(_ key: String) -> [[String: Any]] { (self[key] as? [Any] ?? []).compactMap { $0 as? [String: Any] } }
    func strings(_ key: String) -> [String] { (self[key] as? [Any] ?? []).map { ($0 as? String) ?? "" } }
}

/// "#RRGGBB" or "#AARRGGBB" (Android order) as ARGB; anything else is nil.
func parseColor(_ value: String?) -> UInt32? {
    guard let value, value.hasPrefix("#") else { return nil }
    let hex = String(value.dropFirst())
    guard let number = UInt32(hex, radix: 16) else { return nil }
    switch hex.count {
    case 6: return 0xFF00_0000 | number
    case 8: return number
    default: return nil
    }
}

extension Snapshot {
    private static func palette(_ json: [String: Any], dark: Bool) -> Palette {
        let text = parseColor(json.str("text")) ?? (dark ? 0xFFECE8DE : 0xFF161514)
        let tones = json.obj("tones") ?? [:]
        return Palette(
            tones: tones.reduce(into: [:]) { result, pair in result[pair.key] = parseColor(pair.value as? String) ?? text },
            cats: (json["cats"] as? [Any] ?? []).map { parseColor($0 as? String) ?? text }
        )
    }

    private static func items(_ array: [[String: Any]]) -> [Item] {
        array.compactMap { it in
            guard let key = it.str("key") else { return nil }
            let remind = it.str("remind").flatMap { ClockTime($0) == nil ? nil : $0 }
            return Item(key: key, title: it.text("title"), done: it.bool("done"), time: it.str("time"), moment: it.str("moment"),
                        date: LocalDay(it.str("date")), itemId: it.str("itemId") ?? key, remind: remind)
        }
    }

    private static func sourceColor(_ json: [String: Any], _ fallbackCat: Int) -> SourceColor {
        SourceColor(hex: parseColor(json.str("color")), cat: min(7, max(1, json.int("cat", fallbackCat))))
    }

    static func parse(_ json: [String: Any]) throws -> Snapshot {
        guard json.int("version") == 2, let account = json.str("account"), let theme = json.obj("theme"),
              let day = LocalDay(json.str("day")), let tasks = json.obj("tasks"), let tasksDate = LocalDay(tasks.str("date")) else {
            throw SnapshotError.invalid
        }
        let rhythm: Rhythm? = try json.obj("rhythm").map { r in
            guard let sourceId = r.str("sourceId") else { throw SnapshotError.invalid }
            return Rhythm(
                sourceId: sourceId, title: r.text("title"), color: sourceColor(r, 1), hideProgress: r.bool("hideProgress"),
                inToday: r.bool("inToday", true),
                streak: r.obj("streak").map { Streak(current: $0.int("current"), best: $0.int("best")) },
                days: try r.list("days").map { d in
                    guard let date = LocalDay(d.str("date")) else { throw SnapshotError.invalid }
                    return Day(date: date, items: items(d.list("items")))
                }
            )
        }
        let weekdays = json.strings("weekdays")
        let notify: Notify = {
            guard let n = json.obj("notify") else { return Notify() }
            var result = Notify()
            result.rhythm = n.bool("rhythm", true)
            result.tasks = n.bool("tasks", true)
            result.summary = n.str("summary").flatMap { ClockTime($0) == nil ? nil : $0 }
            result.away = n.bool("away", false)
            // Missing check-ins stay off: the app always sends the person's choices.
            if let c = n.obj("checkins") {
                result.checkins = defaultCheckins.keys.reduce(into: [:]) { out, period in
                    if let time = c.str(period), ClockTime(time) != nil { out[period] = time }
                }
            }
            result.complete = n.bool("complete")
            return result
        }()
        return Snapshot(
            account: account,
            updatedAt: Int64((json["updatedAt"] as? NSNumber)?.int64Value ?? 0),
            day: day,
            weekStart: min(6, max(0, json.int("weekStart", 1))),
            locale: json.text("locale", "pt"),
            weekdays: (0..<7).map { i in i < weekdays.count && !weekdays[i].isEmpty ? weekdays[i] : "·" },
            light: palette(theme.obj("light") ?? [:], dark: false),
            dark: palette(theme.obj("dark") ?? [:], dark: true),
            rhythmLabelSerif: theme.text("rhythmLabel", "serif") == "serif",
            labels: (json.obj("labels") ?? [:]).reduce(into: [:]) { out, pair in out[pair.key] = pair.value as? String },
            rhythm: rhythm,
            tasksDate: tasksDate,
            tasks: items(tasks.list("items")),
            tasksColor: sourceColor(tasks, 3),
            upcomingTasks: items(tasks.list("upcoming")),
            rhythmReminders: items(json.list("rhythmReminders")).filter { $0.date != nil && $0.remind != nil },
            notices: json.list("notices").compactMap { n in
                guard let key = n.str("key"), !key.isEmpty, let date = LocalDay(n.str("date")),
                      let at = n.str("at"), ClockTime(at) != nil else { return nil }
                let raw = n.text("path")
                let path = raw == "finance" || raw.range(of: "^source/[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil ? raw : "today"
                return Notice(key: key, date: date, at: at, title: n.text("title"), body: n.text("body"), path: path)
            },
            events: json.list("events").compactMap { e in
                guard let key = e.str("key"), let date = LocalDay(e.str("date")) else { return nil }
                return Event(key: key, title: e.text("title"), date: date, start: e.str("start"), end: e.str("end"),
                             allDay: e.bool("allDay"), done: e.bool("done"), tone: e.str("tone"), birthday: e.bool("birthday"))
            },
            behind: max(0, json.int("behind", 0)),
            workout: json.obj("workout").flatMap { w in
                guard let sourceId = w.str("sourceId"), let date = LocalDay(w.str("date")) else { return nil }
                return Workout(
                    sourceId: sourceId, title: w.text("title"), color: sourceColor(w, 2), sequence: w.str("mode") == "sequence",
                    date: date, lastDate: LocalDay(w.str("lastDate")),
                    sessions: w.list("sessions").compactMap { s in
                        guard let key = s.str("key") else { return nil }
                        return Session(
                            key: key, title: s.text("title"), letter: s.text("letter"), done: s.bool("done"), focus: s.str("focus"),
                            exercises: s.strings("exercises"),
                            entries: s.list("entries").map { e in
                                WorkoutEntry(
                                    id: e.text("id"), name: e.text("name"), sets: e.int("sets", 1), load: e.double("load"),
                                    unit: e.str("unit"), reps: e.str("reps"), restSec: (e["restSec"] as? NSNumber)?.intValue,
                                    setKeys: e.strings("setKeys"),
                                    setsDone: (e["setsDone"] as? [Any] ?? []).map { ($0 as? Bool) ?? ($0 as? NSNumber)?.boolValue ?? false }
                                )
                            }
                        )
                    }
                )
            },
            shopping: json.obj("shopping").flatMap { sh in
                guard let sourceId = sh.str("sourceId") else { return nil }
                return Shopping(
                    sourceId: sourceId, title: sh.text("title"), color: sourceColor(sh, 2), currency: sh.text("currency", "BRL"),
                    items: sh.list("items").compactMap { it in
                        guard let key = it.str("key") else { return nil }
                        return ShopItem(key: key, title: it.text("title"), qty: it.int("qty", 1), price: it.double("price") ?? 0, done: it.bool("done"))
                    }
                )
            },
            picker: json.obj("picker").map { p in
                Picker(title: p.text("title"), items: p.list("items").map { (id: $0.text("id"), title: $0.text("title")) })
            },
            notify: notify,
            accountStreak: max(0, json.int("accountStreak", 0)),
            accountCredited: json.bool("accountCredited")
        )
    }

    /// Sets the done flag of every line carrying [key] in the raw JSON (a source_key is unique per occurrence).
    static func applyDone(_ json: NSMutableDictionary, key: String, done: Bool) {
        func mark(_ array: Any?) {
            for case let item as NSMutableDictionary in (array as? NSArray) ?? [] where item["key"] as? String == key {
                item["done"] = done
            }
        }
        for case let day as NSDictionary in ((json["rhythm"] as? NSDictionary)?["days"] as? NSArray) ?? [] { mark(day["items"]) }
        mark((json["tasks"] as? NSDictionary)?["items"])
        mark((json["tasks"] as? NSDictionary)?["upcoming"])
        mark(json["events"])
        mark(json["rhythmReminders"])
        mark((json["shopping"] as? NSDictionary)?["items"])
        for case let session as NSMutableDictionary in ((json["workout"] as? NSDictionary)?["sessions"] as? NSArray) ?? [] {
            if session["key"] as? String == key { session["done"] = done }
            for case let entry as NSDictionary in (session["entries"] as? NSArray) ?? [] {
                guard let keys = entry["setKeys"] as? NSArray, let flags = entry["setsDone"] as? NSMutableArray else { continue }
                for k in 0..<min(keys.count, flags.count) where keys[k] as? String == key { flags[k] = done }
            }
        }
    }
}

// MARK: - Shared helpers (WidgetUi.kt)

let toneByMoment = ["manha": "tranquilo", "tarde": "foco", "noite": "leve"]
func toneOf(_ moment: String?) -> String { moment.flatMap { toneByMoment[$0] } ?? "livre" }

/// The period the person is in now; before 6h the morning is what comes next.
func currentMoment(_ now: Date = Date()) -> String {
    let hour = localCalendar.component(.hour, from: now)
    return hour < 12 ? "manha" : hour < 18 ? "tarde" : "noite"
}

/// Rhythm lines grouped the way the Today screen groups them: morning, afternoon, evening, then free.
func groupByMoment(_ items: [Snapshot.Item]) -> [(moment: String?, items: [Snapshot.Item])] {
    var groups: [(moment: String?, items: [Snapshot.Item])] = periodOrder.compactMap { m in
        let lines = items.filter { $0.moment == m }
        return lines.isEmpty ? nil : (moment: m, items: lines)
    }
    let free = items.filter { $0.moment == nil || !periodOrder.contains($0.moment!) }
    if !free.isEmpty { groups.append((moment: nil, items: free)) }
    return groups
}

/// The period to show now: the current one if it still has something open, else the next open one.
func periodOfNow(_ items: [Snapshot.Item], now: Date = Date()) -> (moment: String?, items: [Snapshot.Item])? {
    let groups = groupByMoment(items)
    let current = periodOrder.firstIndex(of: currentMoment(now)) ?? 0
    let ahead = groups.filter { g in g.moment == nil || (periodOrder.firstIndex(of: g.moment!) ?? 0) >= current }
    return ahead.first { g in g.items.contains { !$0.done } } ?? groups.first { g in g.items.contains { !$0.done } }
}

func isPast(_ moment: String?, now: Date = Date()) -> Bool {
    guard let moment, let index = periodOrder.firstIndex(of: moment) else { return false }
    return index < (periodOrder.firstIndex(of: currentMoment(now)) ?? 0)
}
