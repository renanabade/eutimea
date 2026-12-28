import AppIntents
import SwiftUI
import WidgetKit

/// The bottom line: a quiet link on the left, "+N" on the right when the list was cut.
struct FooterLink: View {
    let text: String
    let url: URL
    var hidden = 0

    var body: some View {
        HStack {
            Link(destination: url) { Text(text).font(Face.sans(14, 400)).foregroundStyle(Ink.muted).lineLimit(1) }
            Spacer()
            if hidden > 0 { Link(destination: url) { More(hidden: hidden) } }
        }
        .frame(height: 22)
    }
}

// MARK: - Tarefas

/// Small: how many are left and the first one. Larger: the open list (with its days on the large).
struct TasksWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TasksWidget", provider: EutimeaProvider()) { entry in
            TasksWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.tasks.name", bundle: .widgets))
        .description(Text("widget.tasks.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct TasksWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry) { s in
            let today = entry.today
            let tint = Ink.source(s.tasksColor, s)
            let url = Eutimea.widgetURL("tasks")
            let tasks = s.tasksOn(today)
            let open = tasks?.filter { !$0.done } ?? []
            // Rolled to a new day without the app: yesterday's "upcoming" for today now counts as due.
            let upcoming = s.upcomingTasks.filter { !$0.done && $0.date != nil && $0.date! > today }
            let count = tasks == nil ? nil : open.count == 1 ? s.label("openOne") : s.fill("openCount", ["n": open.count])
            if family == .systemSmall {
                VStack(alignment: .leading, spacing: 0) {
                    SourceHeader(icon: Icon.tasks, tint: tint, title: s.label("tasks"), url: url)
                    if tasks == nil {
                        Message(text: s.label("stale"))
                    } else {
                        HStack(alignment: .lastTextBaseline, spacing: 7) {
                            Text("\(open.count)").font(Face.serif(38, 400))
                            Text(s.label("forToday")).font(Face.sans(13, 400)).foregroundStyle(Ink.muted)
                        }
                        .padding(.top, 2)
                        Spacer(minLength: 0)
                        if let first = open.first {
                            Button(intent: ToggleIntent(key: first.key, done: true)) {
                                HStack(alignment: .top, spacing: 8) {
                                    Ring(done: false, tint: Ink.neutral, size: 18)
                                    Text(first.title).font(Face.sans(14)).lineLimit(2).multilineTextAlignment(.leading)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            } else {
                let large = family == .systemLarge
                VStack(alignment: .leading, spacing: 0) {
                    SourceHeader(icon: Icon.tasks, tint: tint, title: s.label("tasks"), note: count, url: url)
                        .padding(.bottom, 4)
                    if tasks == nil {
                        Message(text: s.label("stale"))
                    } else if open.isEmpty && upcoming.isEmpty {
                        Message(text: s.label("noTasks"))
                    } else {
                        let rows = (open + (large ? upcoming : [])).map { task in
                            FitRow(id: task.key, height: large ? 50 : 38, counts: true, view: AnyView(TaskLine(s: s, task: task, today: today, tint: tint, withDay: large)))
                        }
                        let (shown, hidden) = fit(rows, entry.size.height - 32 - 30 - 22, footer: 0)
                        ForEach(shown) { $0.view }
                        Spacer(minLength: 0)
                        FooterLink(text: "+ " + s.label("add"), url: url, hidden: hidden + (large ? 0 : upcoming.count))
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }
}

/// One task: the neutral ring to mark it, the title and, on the large widget, its day and time
/// under it (due ones in the list color).
struct TaskLine: View {
    let s: Snapshot
    let task: Snapshot.Item
    let today: LocalDay
    let tint: Color
    var withDay = false

    var body: some View {
        let day: String? = task.date.map { date in
            date == today ? s.label("today").lowercased() : date == today.adding(1) ? s.label("tomorrow").lowercased() : Dates(s).caption(date)
        }
        let meta = withDay ? [day, task.remind].compactMap { $0 }.joined(separator: " · ") : (task.remind ?? "")
        let due = task.date.map { $0 <= today } ?? false
        Button(intent: ToggleIntent(key: task.key, done: !task.done)) {
            HStack(spacing: 14) {
                Ring(done: task.done, tint: Ink.neutral, size: 21)
                if withDay {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(task.title).font(Face.sans(16.5)).strikethrough(task.done).lineLimit(1)
                        if !meta.isEmpty { Text(meta).font(Face.sans(12.5, 400)).foregroundStyle(due ? tint : Ink.muted).lineLimit(1) }
                    }
                } else {
                    Text(task.title).font(Face.sans(16.5)).strikethrough(task.done).lineLimit(1)
                }
                Spacer(minLength: 4)
                if !withDay && !meta.isEmpty { Text(meta).font(Face.sans(12.5, 400)).foregroundStyle(due ? tint : Ink.muted) }
            }
            .frame(height: withDay ? 50 : 38)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Calendário

/// Small: the next event, the time large. Medium: what comes next, by the clock. Large: the month,
/// a dot on days with events; tapping a day swaps the list below.
struct CalendarWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CalendarWidget", provider: EutimeaProvider()) { entry in
            CalendarWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.calendar.name", bundle: .widgets))
        .description(Text("widget.calendar.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct CalendarWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry, url: family == .systemSmall ? Eutimea.widgetURL("calendar") : nil) { s in
            switch family {
            case .systemSmall: NextEvent(s: s, entry: entry)
            case .systemMedium: EventList(s: s, entry: entry)
            default: MonthView(s: s, entry: entry)
            }
        }
    }
}

/// "próximo", the time in Literata, the name, "até 11:15".
struct NextEvent: View {
    let s: Snapshot
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let next = s.upcoming(today: today, now: ClockTime(entry.date).text).first { !$0.done }
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                IconView(icon: Icon.calendar, size: 16).foregroundStyle(Ink.cat(5, s))
                Text(next == nil || next!.date == today ? s.label("nextLower") : Dates(s).relative(s, next!.date, today: today).lowercased())
                    .font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
            }
            Spacer(minLength: 0)
            if let next {
                Text(next.allDay ? s.label("allDay") : next.start ?? "")
                    .font(Face.serif(next.allDay ? 24 : 38, 400)).lineLimit(1).minimumScaleFactor(0.6)
                Text(next.title).font(Face.sans(16)).lineLimit(1)
                Spacer(minLength: 0)
                if let end = next.end, !next.allDay { Text(s.fill("until", ["time": end])).font(Face.sans(13, 400)).foregroundStyle(Ink.muted) }
            } else {
                Text(s.label("dayFree")).font(Face.serif(22, 500))
                Text(s.label("emptyEvents")).font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted).lineLimit(2)
                Spacer(minLength: 0)
            }
        }
    }
}

/// An event as the calendar screen draws it: a bar in its color, the time above the title.
struct EventBlock: View {
    let s: Snapshot
    let event: Snapshot.Event
    var day: String? = nil

    var body: some View {
        Link(destination: Eutimea.widgetURL("calendar")) {
            HStack(spacing: 11) {
                RoundedRectangle(cornerRadius: 1.5).fill(Ink.event(event, s)).frame(width: 3.5).padding(.vertical, 3)
                VStack(alignment: .leading, spacing: 1) {
                    Text([day, eventTime(s, event)].compactMap { $0 }.joined(separator: " · "))
                        .font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                    Text(event.title).font(Face.sans(16.5)).strikethrough(event.done)
                        .foregroundStyle(event.done ? Ink.muted : Ink.text).lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .frame(height: 48)
        }
    }
}

/// Medium (1i): "Calendário" with the next time on the right; what comes next, by the clock.
struct EventList: View {
    let s: Snapshot
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let dates = Dates(s)
        let ahead = s.upcoming(today: today, now: ClockTime(entry.date).text).filter { !$0.done }
        let url = Eutimea.widgetURL("calendar")
        let note = ahead.first { !$0.allDay }.flatMap { e in e.start.map { s.fill("nextAt", ["time": $0]) } }
        VStack(alignment: .leading, spacing: 0) {
            SourceHeader(icon: Icon.calendar, tint: Ink.cat(5, s), title: s.label("calendarTitle"), note: note, url: url)
                .padding(.bottom, 4)
            if ahead.isEmpty {
                Message(text: s.label("emptyEvents"))
                Spacer(minLength: 0)
            } else {
                let rows = ahead.map { e in
                    FitRow(id: e.key, height: 50, counts: true, view: AnyView(
                        EventBlock(s: s, event: e, day: e.date == today ? nil : dates.relative(s, e.date, today: today).lowercased())))
                }
                let (shown, hidden) = fit(rows, entry.size.height - 32 - 30, footer: 0)
                ForEach(shown) { $0.view }
                Spacer(minLength: 0)
                if hidden > 0 { HStack { Spacer(); Link(destination: url) { More(hidden: hidden) } }.padding(.top, -20) }
            }
        }
    }
}

/// Large: the month with a dot under event days; the chosen day's events below.
struct MonthView: View {
    let s: Snapshot
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let dates = Dates(s)
        let first = LocalDay(year: today.year, month: today.month, day: 1)
        let start = first.weekStart(s.weekStart)
        let next = LocalDay(year: today.month == 12 ? today.year + 1 : today.year, month: today.month % 12 + 1, day: 1)
        let weeks = (start.days(to: next) + 6) / 7
        let selected = entry.picks.day.flatMap { $0.year == today.year && $0.month == today.month ? $0 : nil } ?? today
        let byDay = Dictionary(grouping: s.events, by: \.date)
        let events = byDay[selected] ?? []
        VStack(alignment: .leading, spacing: 0) {
            Link(destination: Eutimea.widgetURL("calendar")) {
                HStack(alignment: .firstTextBaseline) {
                    Text(dates.month(today)).font(Face.serif(20))
                    Spacer()
                    Text(verbatim: "\(today.year)").font(Face.sans(13, 400)).foregroundStyle(Ink.muted)
                }
            }
            .frame(height: 28)
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { i in
                    Text(s.weekdays[(s.weekStart + i) % 7]).font(Face.sans(11, 430)).foregroundStyle(Ink.muted).frame(maxWidth: .infinity)
                }
            }
            .frame(height: 18)
            ForEach(0..<weeks, id: \.self) { w in
                HStack(spacing: 0) {
                    ForEach(0..<7, id: \.self) { d in
                        let day = start.adding(w * 7 + d)
                        Group {
                            if day.month == today.month {
                                Button(intent: SelectDayIntent(day: day)) {
                                    DayCell(day: day, selected: day == selected, isToday: day == today, event: !(byDay[day] ?? []).isEmpty, s: s)
                                }
                                .buttonStyle(.plain)
                            } else {
                                Color.clear
                            }
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                .frame(height: 30)
            }
            Divider1().padding(.vertical, 5)
            let available = entry.size.height - 32 - 28 - 18 - CGFloat(weeks) * 30 - 11 - 24
            let (shown, hidden) = fit(events.map { e in FitRow(id: e.key, height: 50, counts: true, view: AnyView(EventBlock(s: s, event: e))) }, available, footer: 0)
            HStack {
                Text(dates.relative(s, selected, today: today)).font(Face.serif(15, 500))
                Spacer()
                if hidden > 0 { More(hidden: hidden) }
            }
            .frame(height: 24)
            if events.isEmpty { Text(s.label("dayFree")).font(Face.sans(14, 400)).foregroundStyle(Ink.muted) }
            ForEach(shown) { $0.view }
            Spacer(minLength: 0)
        }
    }
}

/// A day of the month: filled in ink when picked, ringed when today, a dot under event days.
struct DayCell: View {
    let day: LocalDay
    let selected: Bool
    let isToday: Bool
    let event: Bool
    let s: Snapshot

    var body: some View {
        VStack(spacing: 2) {
            Text("\(day.day)")
                .font(Face.sans(13, selected || isToday ? 600 : 430))
                .foregroundStyle(selected ? Color(uiColor: .systemBackground) : Ink.text)
                .frame(width: 24, height: 24)
                .background {
                    if selected { Circle().fill(Ink.text) } else if isToday { Circle().strokeBorder(Ink.text, lineWidth: 1.2) }
                }
            Circle().fill(event ? Ink.cat(5, s) : .clear).frame(width: 4, height: 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
    }
}

// MARK: - Semana da agenda

/// Seven day buttons; the chosen day's events below.
struct AgendaWeekWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AgendaWeekWidget", provider: EutimeaProvider()) { entry in
            AgendaWeekView(entry: entry)
        }
        .configurationDisplayName(Text("widget.agendaWeek.name", bundle: .widgets))
        .description(Text("widget.agendaWeek.description", bundle: .widgets))
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

struct AgendaWeekView: View {
    let entry: EutimeaEntry

    var body: some View {
        WidgetFrame(entry: entry) { s in
            let today = entry.today
            let start = today.weekStart(s.weekStart)
            let days = (0..<7).map { start.adding($0) }
            let selected = entry.picks.day.flatMap { days.contains($0) ? $0 : nil } ?? today
            let byDay = Dictionary(grouping: s.events, by: \.date)
            let dates = Dates(s)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 2) {
                    ForEach(days, id: \.self) { day in
                        Button(intent: SelectDayIntent(day: day)) {
                            VStack(spacing: 2) {
                                Text(dates.weekdayShort(day)).font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted)
                                Text("\(day.day)").font(Face.sans(17, day == selected ? 600 : 400))
                                    .foregroundStyle(day == selected ? Ink.text : Ink.muted)
                                Circle().fill((byDay[day] ?? []).isEmpty ? .clear : Ink.cat(5, s)).frame(width: 4, height: 4)
                            }
                            .frame(maxWidth: .infinity, minHeight: 54)
                            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(day == selected ? Ink.soft : .clear))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                Divider1().padding(.vertical, 6)
                let events = byDay[selected] ?? []
                if events.isEmpty {
                    Link(destination: Eutimea.widgetURL("calendar")) { Message(text: s.label("dayFree")) }
                } else {
                    let rows = events.map { e in
                        FitRow(id: e.key, height: 32, counts: true, view: AnyView(
                            Link(destination: Eutimea.widgetURL("calendar")) {
                                HStack(spacing: 10) {
                                    RoundedRectangle(cornerRadius: 1.5).fill(Ink.event(e, s)).frame(width: 3.5, height: 22)
                                    Text(eventTime(s, e).components(separatedBy: "–")[0]).font(Face.sans(14, 400)).foregroundStyle(Ink.muted).monospacedDigit()
                                    Text(e.title).font(Face.sans(16)).lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                                .frame(height: 32)
                            }))
                    }
                    let (shown, hidden) = fit(rows, entry.size.height - 32 - 54 - 13)
                    ForEach(shown) { $0.view }
                    if hidden > 0 { Link(destination: Eutimea.widgetURL("calendar")) { More(hidden: hidden) } }
                }
                Spacer(minLength: 0)
            }
        }
    }
}

// MARK: - Discreto (lock screen)

/// For the lock screen: never a personal title, only counts, times and the period name.
struct DiscreetWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "DiscreetWidget", provider: EutimeaProvider()) { entry in
            DiscreetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.discreet.name", bundle: .widgets))
        .description(Text("widget.discreet.description", bundle: .widgets))
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

struct DiscreetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        Group {
            if let s = entry.snapshot {
                let today = entry.today
                let items = s.rhythmOn(today)
                let done = items?.filter(\.done).count ?? 0
                let total = items?.count ?? 0
                let next = s.upcoming(today: today, now: ClockTime(entry.date).text).first { !$0.done && !$0.allDay && $0.date == today }
                let tasks = s.tasksOn(today)?.filter { !$0.done }.count
                switch family {
                case .accessoryCircular:
                    Gauge(value: Double(done), in: 0...Double(max(total, 1))) {
                        IconView(icon: Icon.rhythm, size: 12)
                    } currentValueLabel: {
                        Text(verbatim: "\(done)/\(total)").font(Face.serif(15, 500))
                    }
                    .gaugeStyle(.accessoryCircular)
                case .accessoryInline:
                    Text(verbatim: "\(done)/\(total) " + s.label("practicesToday") + (next?.start.map { " · \($0)" } ?? ""))
                default:
                    VStack(alignment: .leading, spacing: 1) {
                        Text(s.label("rhythm")).font(Face.serif(13, 600)).lineLimit(1).widgetAccentable()
                        HStack(alignment: .lastTextBaseline, spacing: 5) {
                            Text(verbatim: "\(done)/\(total)").font(Face.serif(22, 500))
                            Text(s.label("practicesToday")).font(Face.sans(11, 400)).lineLimit(1)
                        }
                        HStack(spacing: 4) {
                            if let start = next?.start { IconView(icon: Icon.calendar, size: 11); Text(start).font(Face.sans(12, 600)) }
                            if let tasks { IconView(icon: Icon.tasks, size: 11).padding(.leading, next?.start == nil ? 0 : 6); Text("\(tasks)").font(Face.sans(12, 600)) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                Text(verbatim: "eutimea").font(Face.serif(14, 500))
            }
        }
        .widgetURL(Eutimea.widgetURL("today"))
        .containerBackground(for: .widget) { Color.clear }
    }
}
