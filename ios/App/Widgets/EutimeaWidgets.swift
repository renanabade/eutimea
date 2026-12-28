import SwiftUI
import WidgetKit

/// The widgets of the Android kit, drawn the iOS way (the workout widgets and Live Activity are retired).
@main
struct EutimeaWidgetBundle: WidgetBundle {
    var body: some Widget {
        RhythmWidget()
        TodayWidget()
        WeekWidget()
        TasksWidget()
        CalendarWidget()
        AgendaWeekWidget()
        DiscreetWidget()
        ShoppingWidget()
        NowWidget()
        StreakWidget()
    }
}

/// What the widget gallery shows before the first sign-in: a made-up day, never anyone's data.
enum Sample {
    static let snapshot: Snapshot? = {
        let today = LocalDay.today
        let start = today.weekStart(1)
        func item(_ key: String, _ title: String, _ moment: String, _ done: Bool) -> [String: Any] {
            ["key": key, "title": title, "done": done, "moment": moment, "itemId": key]
        }
        let days: [[String: Any]] = (0..<14).map { offset in
            let day = start.adding(offset)
            let past = day < today
            return ["date": day.iso, "items": [
                item("s|week-\(day.iso)-a", sampleText("practiceA"), "manha", past || day == today),
                item("s|week-\(day.iso)-b", sampleText("practiceB"), "tarde", past && offset % 3 != 0),
                item("s|week-\(day.iso)-c", sampleText("practiceC"), "noite", past && offset % 2 == 0),
            ]]
        }
        let json: [String: Any] = [
            "version": 2, "account": "sample", "updatedAt": 0, "day": today.iso, "weekStart": 1,
            "locale": Locale.current.identifier, "weekdays": Locale.current.calendar.veryShortWeekdaySymbols,
            "theme": ["light": [:], "dark": [:], "mode": "system"],
            "labels": sampleLabels,
            "rhythm": ["sourceId": "sample", "title": "", "cat": 1, "hideProgress": false, "inToday": true,
                       "streak": ["current": 6, "best": 12], "days": days],
            "tasks": ["date": today.iso, "cat": 3, "items": [
                ["key": "t1", "title": sampleText("taskA"), "done": false, "itemId": "t1", "date": today.iso, "remind": "16:00"],
                ["key": "t2", "title": sampleText("taskB"), "done": false, "itemId": "t2"],
            ], "upcoming": []],
            "events": [
                ["key": "e1", "title": sampleText("eventA"), "date": today.iso, "start": "10:00", "end": "11:00", "allDay": false, "done": false],
                ["key": "e2", "title": sampleText("eventB"), "date": today.adding(1).iso, "start": "19:30", "end": "21:00", "allDay": false, "done": false],
            ],
            "picker": ["title": "", "items": [["id": "p1", "title": sampleText("nowA")]]],
        ]
        return try? Snapshot.parse(json)
    }()

    private static func sampleText(_ key: String) -> String {
        Bundle.widgets.localizedString(forKey: "sample.\(key)", value: nil, table: nil)
    }

    /// Gallery labels in the phone's language (the real ones come from the app).
    private static var sampleLabels: [String: String] {
        ["rhythm", "today", "tomorrow", "manha", "tarde", "noite", "none", "now", "doneButton", "tasks", "todayCount", "streakMany",
         "nextLower", "until", "practicesToday", "ofToday", "thisWeek", "weekSummary", "everyDay", "openCount", "forToday", "nowTitle",
         "willDo", "another", "allDay", "dayFree", "newTask", "newEvent", "completeDays"]
            .reduce(into: [:]) { out, key in out[key] = Bundle.widgets.localizedString(forKey: "label.\(key)", value: key, table: nil) }
    }
}
