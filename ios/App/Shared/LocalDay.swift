import Foundation

/// The phone's Gregorian calendar in its own time zone, as the Android side uses java.time.
let localCalendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    return calendar
}()

/// A calendar day without a time, like java.time.LocalDate.
struct LocalDay: Hashable, Comparable {
    let year: Int
    let month: Int
    let day: Int

    init(year: Int, month: Int, day: Int) {
        self.year = year
        self.month = month
        self.day = day
    }

    /// "YYYY-MM-DD".
    init?(_ iso: String?) {
        guard let iso, iso.count == 10 else { return nil }
        let parts = iso.split(separator: "-")
        guard parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              (1...12).contains(m), (1...31).contains(d) else { return nil }
        self.init(year: y, month: m, day: d)
    }

    init(_ date: Date, calendar: Calendar = localCalendar) {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        self.init(year: parts.year ?? 1970, month: parts.month ?? 1, day: parts.day ?? 1)
    }

    static var today: LocalDay { LocalDay(Date()) }

    var iso: String { String(format: "%04d-%02d-%02d", year, month, day) }

    /// This day at a wall-clock time in the phone's zone.
    func at(hour: Int, minute: Int = 0, calendar: Calendar = localCalendar) -> Date {
        var parts = DateComponents()
        parts.year = year
        parts.month = month
        parts.day = day
        parts.hour = hour
        parts.minute = minute
        return calendar.date(from: parts) ?? Date.distantPast
    }

    func at(_ time: ClockTime, calendar: Calendar = localCalendar) -> Date { at(hour: time.hour, minute: time.minute, calendar: calendar) }

    /// Noon keeps day arithmetic clear of daylight-saving jumps.
    var noon: Date { at(hour: 12) }

    func adding(_ days: Int) -> LocalDay {
        LocalDay(localCalendar.date(byAdding: .day, value: days, to: noon) ?? noon)
    }

    /// 0 = Sunday … 6 = Saturday (`dayOfWeek.value % 7` on Android).
    var weekday0: Int { localCalendar.component(.weekday, from: noon) - 1 }

    var dayOfYear: Int { localCalendar.ordinality(of: .day, in: .year, for: noon) ?? 1 }

    /// Whole days from this one to [other] (negative when [other] is earlier).
    func days(to other: LocalDay) -> Int {
        localCalendar.dateComponents([.day], from: noon, to: other.noon).day ?? 0
    }

    /// First day of the week that contains this day, for a week starting at [weekStart] (0 = Sunday).
    func weekStart(_ weekStart: Int) -> LocalDay { adding(-((weekday0 - weekStart + 7) % 7)) }

    static func < (a: LocalDay, b: LocalDay) -> Bool {
        (a.year, a.month, a.day) < (b.year, b.month, b.day)
    }
}

/// "HH:MM" on the 24-hour clock.
struct ClockTime: Hashable, Comparable {
    let hour: Int
    let minute: Int

    init?(_ text: String?) {
        guard let text, text.count == 5, text[text.index(text.startIndex, offsetBy: 2)] == ":",
              let h = Int(text.prefix(2)), let m = Int(text.suffix(2)), (0...23).contains(h), (0...59).contains(m) else { return nil }
        hour = h
        minute = m
    }

    init(hour: Int, minute: Int) {
        self.hour = hour
        self.minute = minute
    }

    init(_ date: Date, calendar: Calendar = localCalendar) {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        hour = parts.hour ?? 0
        minute = parts.minute ?? 0
    }

    var text: String { String(format: "%02d:%02d", hour, minute) }
    var minutes: Int { hour * 60 + minute }

    static func < (a: ClockTime, b: ClockTime) -> Bool { a.minutes < b.minutes }
}
