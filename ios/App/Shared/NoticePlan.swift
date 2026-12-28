import Foundation

/// One notification the device should show. Built from the snapshot ahead of time: iOS runs no
/// code when a notification fires, so every change to the snapshot plans the whole set again.
struct PlannedNotice: Equatable {
    let id: String
    /// nil: show now.
    let at: Date?
    let title: String
    let body: String
    /// Screen it opens: com.eutimea.app://widget/<path>.
    let path: String
    /// Key the "Feito" button marks, when the notification has one.
    let doneKey: String?
    let thread: String
}

/// The plan of android/…/widgets/Notifier.kt: rhythm reminders at each practice's "Lembrar às",
/// tasks at their time on their day, the day summary (counts only), check-ins naming the open
/// practices of each period, a note when the day is complete and a ladder of notices after days
/// away that stops by itself. Calendar reminders stay with the app's LocalNotifications.
enum NoticePlan {
    /// iOS keeps 64 pending notifications per app; the calendar takes at most
    /// IOS_CALENDAR_REMINDER_LIMIT (src/lib/nativeNotifications.ts) and two stay free.
    static let budget = 38
    static let prefix = "eut."
    /// Days without opening the app before each notice; after the last one the ladder stops.
    static let awaySteps = [2, 5, 10, 21]
    static let awayHour = 18
    /// A practice with its own reminder this close to a check-in is left to that reminder.
    static let ownReminderMinutes = 60

    static func plan(_ s: Snapshot, now: Date, lastSeen: Date?) -> [PlannedNotice] {
        let today = LocalDay(now)
        var timed: [PlannedNotice] = []
        var reserved: [PlannedNotice] = []

        if s.notify.rhythm {
            for day in s.rhythm?.days ?? [] where day.date >= today {
                for item in day.items where !item.done {
                    guard let time = ClockTime(item.remind) else { continue }
                    let at = day.date.at(time)
                    guard at > now else { continue }
                    timed.append(PlannedNotice(
                        id: "\(prefix)rhythm|\(item.key)", at: at, title: s.label(item.moment ?? "none"), body: item.title,
                        path: "rhythm", doneKey: item.key, thread: "rhythm"))
                }
            }
            for item in s.rhythmReminders where !item.done {
                guard let date = item.date, date >= today, let time = ClockTime(item.remind) else { continue }
                let at = date.at(time)
                guard at > now else { continue }
                timed.append(PlannedNotice(
                    id: "\(prefix)rhythm|\(item.key)", at: at, title: s.label(item.moment ?? "none"), body: item.title,
                    path: "rhythm", doneKey: item.key, thread: "rhythm"))
            }
        }

        for notice in s.notices {
            guard let time = ClockTime(notice.at) else { continue }
            let at = notice.date.at(time)
            guard at > now else { continue }
            timed.append(PlannedNotice(
                id: "\(prefix)notice|\(notice.key)", at: at, title: notice.title, body: notice.body,
                path: notice.path, doneKey: nil, thread: "notices"))
        }

        if s.notify.tasks {
            // Today's list carries remind only for tasks due today; upcoming lines carry their own day.
            let dated = s.tasks.map { ($0, s.tasksDate) } + s.upcomingTasks.compactMap { t in t.date.map { (t, $0) } }
            for (item, date) in dated where !item.done && date >= today {
                guard let time = ClockTime(item.remind) else { continue }
                let at = date.at(time)
                guard at > now else { continue }
                timed.append(PlannedNotice(
                    id: "\(prefix)task|\(item.key)", at: at, title: item.title, body: s.fill("notifyTaskBody", ["time": item.remind ?? ""]),
                    path: "tasks", doneKey: item.key, thread: "tasks"))
            }
        }

        if let time = ClockTime(s.notify.summary) {
            for day in [today, today.adding(1)] {
                let at = day.at(time)
                guard at > now else { continue }
                reserved.append(PlannedNotice(
                    id: "\(prefix)summary|\(day.iso)", at: at, title: s.label("notifySummaryTitle"), body: summary(s, day),
                    path: "today", doneKey: nil, thread: "summary"))
            }
        }

        if s.notify.away, let lastSeen {
            let opened = LocalDay(lastSeen)
            for (index, days) in awaySteps.enumerated() {
                let day = opened.adding(days)
                let at = day.at(hour: awayHour)
                guard at > now else { continue }
                let step = index + 1
                let next = s.rhythmOn(day)?.first { !$0.done }
                let (title, body): (String, String)
                switch step {
                case 1: (title, body) = (s.label("notifyAwayTitle"), next.map { s.fill("away1Body", ["practice": $0.title]) } ?? s.label("notifyAwayBody"))
                case 2: (title, body) = (s.label("away2Title"), s.label("notifyAwayBody"))
                case 3: (title, body) = (s.label("away3Title"), s.label("away3Body"))
                default: (title, body) = (s.label("away4Title"), s.label("away4Body"))
                }
                reserved.append(PlannedNotice(id: "\(prefix)away|\(step)", at: at, title: title, body: body, path: "rhythm", doneKey: nil, thread: "away"))
            }
        }

        if s.rhythm?.inToday != false {
            for day in [today, today.adding(1)] {
                for period in periodOrder {
                    guard let time = ClockTime(s.notify.checkins[period]) else { continue }
                    let at = day.at(time)
                    guard at > now, let notice = checkin(s, period: period, day: day, at: at) else { continue }
                    timed.append(notice)
                }
            }
        }

        let room = max(0, budget - reserved.count)
        let chosen = Array(timed.sorted { ($0.at ?? now) < ($1.at ?? now) }.prefix(room)) + reserved
        return chosen.sorted { ($0.at ?? now) < ($1.at ?? now) }
    }

    /// "2 práticas · 1 tarefa · 1 compromisso", or the free-day line.
    static func summary(_ s: Snapshot, _ day: LocalDay) -> String {
        let practices = s.rhythmOn(day)?.filter { !$0.done }.count ?? 0
        let tasks = (day == s.tasksDate ? s.tasks : s.upcomingTasks.filter { $0.date == day }).filter { !$0.done }.count
        let events = s.events.filter { $0.date == day && !$0.done }.count
        func count(_ n: Int, _ one: String, _ many: String) -> String? { n == 0 ? nil : n == 1 ? s.label(one) : s.fill(many, ["n": n]) }
        let parts = [count(practices, "practicesOne", "practicesMany"), count(tasks, "tasksOne", "tasksMany"),
                     count(events, "eventsOne", "eventsMany"),
                     count(s.day == day ? s.behind : 0, "behindOne", "behindMany")].compactMap { $0 }
        return parts.isEmpty ? s.label("nothingToday") : parts.joined(separator: " · ")
    }

    /**
     * The morning takes its own practices and those without a period; the afternoon its own; the
     * evening closes the day, so it takes everything still open. A practice with its own reminder
     * within an hour of the check-in is left to it. Nothing open: no notification.
     */
    static func checkin(_ s: Snapshot, period: String, day: LocalDay, at: Date) -> PlannedNotice? {
        let clock = ClockTime(at)
        let open = (s.rhythmOn(day) ?? []).filter { !$0.done }.filter { item in
            switch period {
            case "manha": return item.moment == "manha" || item.moment == nil
            case "tarde": return item.moment == "tarde"
            default: return true
            }
        }.filter { item in
            guard let own = ClockTime(item.remind) else { return true }
            return abs(own.minutes - clock.minutes) > ownReminderMinutes
        }
        guard let first = open.first else { return nil }
        let n = open.count
        let streak = s.rhythm?.streak?.current ?? 0
        let name = period.prefix(1).uppercased() + period.dropFirst()
        let title: String
        let body: String
        // Account streak at risk (ARCHITECTURE §13): in the evening, with the day still uncredited, the
        // notice says so in place of the check-in. A check made after the snapshot counts as credit.
        let credited = (s.day == day && s.accountCredited) || (s.rhythmOn(day) ?? []).contains { $0.done }
        if period == "noite" && s.accountStreak >= 1 && !credited {
            title = s.fill("riskTitle", ["n": s.accountStreak])
            body = s.fill("riskBody", ["practice": first.title])
        } else if period == "noite" && streak >= 3 && n == 1 && s.rhythm?.hideProgress != true {
            title = s.fill("streakMany", ["n": streak])
            body = s.fill("checkinStreakBody", ["practice": first.title])
        } else {
            // The third text of each period counts practices; with a single one it is skipped.
            // Android rotates at each delivery; planned ahead, the day picks the text.
            let variants = n > 1 ? 3 : 2
            let variant = (day.dayOfYear + (periodOrder.firstIndex(of: period) ?? 0)) % variants + 1
            title = s.label("checkin\(name)Title\(variant)")
            body = s.fill("checkin\(name)Body\(variant)", ["practice": first.title, "n": n])
        }
        return PlannedNotice(id: "\(prefix)checkin|\(period)|\(day.iso)", at: at, title: title, body: body, path: "rhythm",
                             doneKey: n == 1 ? first.key : nil, thread: "checkin")
    }

    /// Off by default. Once a day, when every practice of today is marked before the evening check-in.
    static func complete(_ s: Snapshot, now: Date) -> PlannedNotice? {
        guard s.notify.complete else { return nil }
        let today = LocalDay(now)
        let items = s.rhythmOn(today) ?? []
        guard !items.isEmpty, items.allSatisfy(\.done) else { return nil }
        let evening = ClockTime(s.notify.checkins["noite"]) ?? ClockTime(hour: 19, minute: 0)
        guard ClockTime(now) < evening else { return nil }
        return PlannedNotice(id: "\(prefix)complete|\(today.iso)", at: nil, title: s.label("completeTitle"), body: s.label("completeBody"),
                             path: "rhythm", doneKey: nil, thread: "checkin")
    }
}
