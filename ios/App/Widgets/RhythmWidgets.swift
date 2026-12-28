import AppIntents
import SwiftUI
import WidgetKit

private func rhythmTitle(_ s: Snapshot) -> String {
    (s.rhythm?.title).flatMap { $0.isEmpty ? nil : $0 } ?? s.label("rhythm")
}

/// The wave of the rhythm source, in its color, beside the Literata title.
struct RhythmHeading: View {
    let s: Snapshot

    var body: some View {
        HStack(spacing: 8) {
            IconView(icon: Icon.rhythm, size: 22).foregroundStyle(s.rhythm.map { Ink.source($0.color, s) } ?? Ink.accent).widgetAccentable()
            Text(rhythmTitle(s)).font(Face.serif(17)).lineLimit(1)
        }
    }
}

/// A practice: the name in Instrument Sans, the ring on the right; done = muted and struck.
struct RhythmLine: View {
    let item: Snapshot.Item
    var past = false
    var height: CGFloat = 38

    var body: some View {
        Button(intent: ToggleIntent(key: item.key, done: !item.done)) {
            HStack(spacing: 10) {
                Text(item.title)
                    .font(Face.sans(16))
                    .strikethrough(item.done)
                    .foregroundStyle(item.done || past ? Ink.muted : Ink.text)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Ring(done: item.done, tint: Ink.tone(toneOf(item.moment)), faded: past && !item.done)
            }
            .frame(height: height)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Ritmo semanal

/// The rhythm card of the Today screen on the home screen. Small: the next practice and "Feito".
/// Medium: the periods on a strip, the practices of one of them below. Large: the whole day.
struct RhythmWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RhythmWidget", provider: EutimeaProvider()) { entry in
            RhythmWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.rhythm.name", bundle: .widgets))
        .description(Text("widget.rhythm.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct RhythmWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry, url: family == .systemSmall ? Eutimea.widgetURL("rhythm") : nil) { s in
            if s.rhythm == nil {
                VStack(alignment: .leading, spacing: 4) { RhythmHeading(s: s); Message(text: s.label("emptyRhythm")) }
            } else if let items = s.rhythmOn(entry.today) {
                switch family {
                case .systemSmall: NextPractice(s: s, items: items, now: entry.date)
                case .systemMedium: PeriodStrip(s: s, items: items, entry: entry)
                default: RhythmCard(s: s, items: items, entry: entry)
                }
            } else {
                VStack(alignment: .leading, spacing: 4) { RhythmHeading(s: s); Message(text: s.label("stale")) }
            }
        }
    }
}

/// Small: one practice and a button. Marking it brings the next one.
struct NextPractice: View {
    let s: Snapshot
    let items: [Snapshot.Item]
    let now: Date

    var body: some View {
        let period = periodOfNow(items, now: now)
        if items.isEmpty {
            VStack(alignment: .leading, spacing: 4) { RhythmHeading(s: s); Message(text: s.label("emptyRhythm")) }
        } else if let period, let next = period.items.first(where: { !$0.done }) {
            VStack(alignment: .leading, spacing: 0) {
                PeriodLabel(snapshot: s, moment: period.moment, now: period.moment == currentMoment(now), size: 12)
                Text(next.title).font(Face.sans(18)).lineLimit(2).padding(.top, 10)
                Spacer(minLength: 6)
                SolidButton(text: s.label("doneButton"), intent: ToggleIntent(key: next.key, done: true))
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                RhythmHeading(s: s)
                Spacer(minLength: 0)
                Text(s.label("allRhythmDone")).font(Face.sans(16))
                Spacer(minLength: 0)
            }
        }
    }
}

/// Medium: the heading with the week; the periods on a strip (the chosen one tinted, ✓ beside the
/// settled ones); the practices of that period, each with its ring; the streak below.
struct PeriodStrip: View {
    let s: Snapshot
    let items: [Snapshot.Item]
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let groups = groupByMoment(items)
        let chosen = groups.first { ($0.moment ?? "none") == entry.picks.period }
            ?? periodOfNow(items, now: entry.date).flatMap { now in groups.first { $0.moment == now.moment } }
            ?? groups.first { $0.moment == currentMoment(entry.date) }
            ?? groups.last
        let strip: CGFloat = groups.count > 1 ? 36 : 0
        VStack(alignment: .leading, spacing: 0) {
            Link(destination: Eutimea.widgetURL("rhythm")) {
                HStack(alignment: .top) {
                    RhythmHeading(s: s).frame(height: 26)
                    Spacer(minLength: 8)
                    if let week = s.weekOf(today) { WeekMarks(snapshot: s, week: week, today: today, dot: 10, gap: 5) }
                }
            }
            if groups.count > 1, let chosen {
                HStack(spacing: 6) {
                    ForEach(groups.indices, id: \.self) { index in
                        PeriodTab(group: groups[index], chosen: groups[index].moment == chosen.moment)
                    }
                }
                .frame(height: 32)
                .padding(.top, 4)
            }
            if let chosen {
                let past = isPast(chosen.moment, now: entry.date)
                let rows = chosen.items.map { line in
                    FitRow(id: line.key, height: 34, counts: true, view: AnyView(RhythmLine(item: line, past: past, height: 34)))
                }
                let (shown, hidden) = fit(rows, entry.size.height - 32 - 30 - strip - 18, footer: 0)
                ForEach(shown) { $0.view }
                Spacer(minLength: 0)
                HStack {
                    Text(footer).font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                    Spacer()
                    if hidden > 0 { More(hidden: hidden) }
                }
                .frame(height: 18)
            } else {
                Message(text: s.label("emptyRhythm"))
            }
        }
    }

    private var footer: String {
        guard s.rhythm?.hideProgress != true else { return "" }
        return streakText(s) ?? s.fill("todayCount", ["done": items.filter(\.done).count, "total": items.count])
    }
}

/// One period on the strip: its icon in its tone, ✓ beside it once done. The chosen one is tinted.
struct PeriodTab: View {
    let group: (moment: String?, items: [Snapshot.Item])
    let chosen: Bool

    var body: some View {
        let tone = Ink.tone(toneOf(group.moment))
        Button(intent: ChoosePeriodIntent(period: group.moment)) {
            HStack(spacing: 4) {
                IconView(icon: periodIcon(group.moment), size: 19).foregroundStyle(tone.opacity(0.9))
                if group.items.allSatisfy(\.done) { IconView(icon: Icon.check, size: 15).foregroundStyle(tone) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(chosen ? tone.opacity(0.11) : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Large: the Today card. Heading and week; summary and streak; the periods stacked with dividers.
/// When the day does not fit, settled periods other than now fold to their label.
struct RhythmCard: View {
    let s: Snapshot
    let items: [Snapshot.Item]
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let hide = s.rhythm?.hideProgress == true
        VStack(alignment: .leading, spacing: 0) {
            Link(destination: Eutimea.widgetURL("rhythm")) {
                HStack(alignment: .top) {
                    RhythmHeading(s: s).frame(height: 26)
                    Spacer(minLength: 8)
                    if let week = s.weekOf(today) { WeekMarks(snapshot: s, week: week, today: today) }
                }
            }
            .frame(height: 34, alignment: .top)
            HStack(spacing: 7) {
                if !hide && !items.isEmpty {
                    IconView(icon: Icon.summary, size: 15, weight: 1.5).foregroundStyle(Ink.muted)
                    Text(s.fill("todayCount", ["done": items.filter(\.done).count, "total": items.count]))
                }
                Spacer()
                if !hide, let streak = streakText(s) { Text(streak) }
            }
            .font(Face.sans(13.5, 430))
            .foregroundStyle(Ink.muted)
            .frame(height: 24)
            Divider1().padding(.top, 4)
            if items.isEmpty {
                Message(text: s.label("emptyRhythm"))
            } else {
                let available = entry.size.height - 32 - 34 - 28 - 1
                let full = rows(fold: false)
                let all = full.reduce(0) { $0 + $1.height } <= available ? full : rows(fold: true)
                let (shown, hidden) = fit(all, available)
                ForEach(shown) { $0.view }
                if hidden > 0 { More(hidden: hidden) }
            }
            Spacer(minLength: 0)
        }
    }

    private func rows(fold: Bool) -> [FitRow] {
        let now = currentMoment(entry.date)
        var rows: [FitRow] = []
        for (index, group) in groupByMoment(items).enumerated() {
            let past = isPast(group.moment, now: entry.date)
            let settled = group.items.allSatisfy(\.done)
            let folded = fold && group.moment != now && settled
            if index > 0 { rows.append(FitRow(id: "div-\(index)", height: 1, counts: false, view: AnyView(Divider1()))) }
            let label = PeriodLabel(snapshot: s, moment: group.moment, settled: settled, now: group.moment == now, past: past)
                .frame(height: 30, alignment: .bottom)
            rows.append(FitRow(id: "label-\(index)", height: 30, counts: folded, view: AnyView(label)))
            if !folded {
                for line in group.items {
                    rows.append(FitRow(id: line.key, height: 38, counts: true, view: AnyView(RhythmLine(item: line, past: past))))
                }
            }
        }
        return rows
    }
}

// MARK: - Hoje

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TodayWidget", provider: EutimeaProvider()) { entry in
            TodayWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.today.name", bundle: .widgets))
        .description(Text("widget.today.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

/// One line of the day: a task to mark, or an event to read.
enum DayLine {
    case task(Snapshot.Item, String?)
    case event(Snapshot.Event)

    var id: String {
        switch self {
        case .task(let item, _): return item.key
        case .event(let event): return event.key
        }
    }
}

/// Events and timed tasks by the clock, then the rest of the day's tasks.
func dayLines(_ s: Snapshot, date: LocalDay, today: LocalDay) -> [DayLine] {
    let events = s.events.filter { $0.date == date && !$0.done }
    let tasks = date == today
        ? s.tasks.filter { !$0.done && ($0.date == nil || $0.date! <= today) }
        : s.upcomingTasks.filter { $0.date == date && !$0.done }
    let timed: [(String, DayLine)] = events.filter { !$0.allDay }.map { ($0.start ?? "", DayLine.event($0)) }
        + tasks.filter { $0.remind != nil }.map { ($0.remind ?? "", DayLine.task($0, $0.remind)) }
    return events.filter(\.allDay).map { DayLine.event($0) } + timed.sorted { $0.0 < $1.0 }.map(\.1)
        + tasks.filter { $0.remind == nil }.map { DayLine.task($0, nil) }
}

struct TodayWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry, url: family == .systemSmall ? Eutimea.widgetURL("today") : nil) { s in
            let today = entry.today
            let rhythm = s.rhythmOn(today) ?? []
            if family == .systemSmall {
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.label("today")).font(Face.serif(17))
                    Text(Dates(s).caption(today)).font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted)
                    Spacer(minLength: 0)
                    if !rhythm.isEmpty {
                        Text("\(rhythm.filter(\.done).count)/\(rhythm.count)").font(Face.serif(34, 400))
                        Text(s.label("practicesToday")).font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted)
                    } else {
                        Text(s.label("freeToday")).font(Face.sans(14, 400)).foregroundStyle(Ink.muted)
                    }
                }
            } else {
                TodayColumns(s: s, rhythm: rhythm, entry: entry, large: family == .systemLarge)
            }
        }
    }
}

/// Medium and large (1c): "Hoje" and the date; morning, afternoon and evening side by side, the
/// period of now tinted, each with its next practice and the ring to mark it. Large adds the day's
/// events and tasks below.
struct TodayColumns: View {
    let s: Snapshot
    let rhythm: [Snapshot.Item]
    let entry: EutimeaEntry
    let large: Bool

    var body: some View {
        let today = entry.today
        let groups = groupByMoment(rhythm)
        let now = periodOfNow(rhythm, now: entry.date)?.moment ?? currentMoment(entry.date)
        VStack(alignment: .leading, spacing: 0) {
            Link(destination: Eutimea.widgetURL("today")) {
                HStack(alignment: .firstTextBaseline) {
                    Text(s.label("today")).font(Face.serif(20))
                    Spacer(minLength: 8)
                    Text(Dates(s).long(today)).font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                }
            }
            .frame(height: 26)
            if groups.isEmpty {
                agenda(today, room: entry.size.height - 32 - 26)
            } else {
                HStack(alignment: .top, spacing: 6) {
                    ForEach(groups.indices, id: \.self) { index in
                        TodayColumn(s: s, group: groups[index], current: groups[index].moment == now, past: isPast(groups[index].moment, now: entry.date),
                                    lines: large ? 2 : 1)
                    }
                }
                .frame(height: large ? 170 : 108)
                .padding(.top, 4)
                if large {
                    Divider1().padding(.vertical, 8)
                    agenda(today, room: entry.size.height - 32 - 26 - 174 - 17)
                }
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder private func agenda(_ today: LocalDay, room: CGFloat) -> some View {
        let lines = dayLines(s, date: today, today: today)
        if lines.isEmpty {
            Message(text: s.label("freeToday"))
        } else {
            let rows = lines.map { line in FitRow(id: line.id, height: 30, counts: true, view: AnyView(AgendaLine(s: s, line: line))) }
            let (shown, hidden) = fit(rows, room)
            ForEach(shown) { $0.view }
            if hidden > 0 { Link(destination: Eutimea.widgetURL("today")) { More(hidden: hidden) } }
        }
    }
}

/// A period of the day: its label, the next practice (or the first, struck, when all are done),
/// the ring that marks it, and "+N" for the rest.
struct TodayColumn: View {
    let s: Snapshot
    let group: (moment: String?, items: [Snapshot.Item])
    let current: Bool
    let past: Bool
    let lines: Int

    var body: some View {
        let open = group.items.filter { !$0.done }
        let shown = Array((open.isEmpty ? Array(group.items.prefix(1)) : open).prefix(lines))
        let rest = group.items.count - shown.count
        VStack(alignment: .leading, spacing: 5) {
            PeriodLabel(snapshot: s, moment: group.moment, past: past && !current, size: 11.5)
            ForEach(Array(shown.enumerated()), id: \.element.key) { index, item in
                Button(intent: ToggleIntent(key: item.key, done: !item.done)) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(item.title)
                            .font(Face.sans(14.5))
                            .strikethrough(item.done)
                            .foregroundStyle(item.done ? Ink.muted : Ink.text)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 8) {
                            Ring(done: item.done, tint: Ink.tone(toneOf(group.moment)), size: 20)
                            if rest > 0 && index == shown.count - 1 { Text("+\(rest)").font(Face.sans(13, 600)).foregroundStyle(Ink.muted) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(current ? Ink.soft : .clear))
    }
}

struct AgendaLine: View {
    let s: Snapshot
    let line: DayLine

    var body: some View {
        switch line {
        case .task(let item, let time):
            Button(intent: ToggleIntent(key: item.key, done: !item.done)) {
                HStack(spacing: 10) {
                    Ring(done: item.done, tint: Ink.neutral, size: 18)
                    Text(item.title).font(Face.sans(15)).lineLimit(1)
                    Spacer(minLength: 4)
                    if let time { Text(time).font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted) }
                }
                .frame(height: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        case .event(let e):
            Link(destination: Eutimea.widgetURL("calendar")) {
                HStack(spacing: 9) {
                    RoundedRectangle(cornerRadius: 1.5).fill(Ink.event(e, s)).frame(width: 3, height: 18).padding(.leading, 7)
                    Text(e.allDay ? s.label("allDay") : e.start ?? "").font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted).monospacedDigit()
                    Text(e.title).font(Face.sans(15)).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .frame(height: 30)
            }
        }
    }
}

// MARK: - Esta semana

struct WeekWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "WeekWidget", provider: EutimeaProvider()) { entry in
            WeekWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.week.name", bundle: .widgets))
        .description(Text("widget.week.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct WeekWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry, url: family == .systemLarge ? nil : Eutimea.widgetURL("rhythm")) { s in
            let today = entry.today
            if s.rhythm == nil {
                VStack(alignment: .leading, spacing: 4) { Text(rhythmTitle(s)).font(Face.serif(17)); Message(text: s.label("emptyRhythm")) }
            } else if let week = s.weekOf(today), let items = s.rhythmOn(today) {
                if family == .systemLarge {
                    WeekGrid(s: s, week: week, entry: entry)
                } else {
                    CompleteDays(s: s, week: week, items: items, today: today, wide: family == .systemMedium)
                }
            } else {
                VStack(alignment: .leading, spacing: 4) { Text(rhythmTitle(s)).font(Face.serif(17)); Message(text: s.label("stale")) }
            }
        }
    }
}

/// "Ritmo semanal", the number done today in Literata, "de 4 hoje", then the week.
struct CompleteDays: View {
    let s: Snapshot
    let week: [Snapshot.Day]
    let items: [Snapshot.Item]
    let today: LocalDay
    var wide = false

    var body: some View {
        if wide {
            HStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(rhythmTitle(s)).font(Face.serif(17)).lineLimit(1)
                    Spacer(minLength: 0)
                    count
                    if s.rhythm?.hideProgress != true, let streak = streakText(s) {
                        Text(streak).font(Face.sans(13, 400)).foregroundStyle(Ink.muted)
                    }
                }
                Spacer(minLength: 12)
                WeekMarks(snapshot: s, week: week, today: today, dot: 15, gap: 9).padding(.bottom, 2)
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                Text(rhythmTitle(s)).font(Face.serif(17)).lineLimit(1)
                Spacer(minLength: 0)
                count
                Spacer(minLength: 0)
                WeekMarks(snapshot: s, week: week, today: today, dot: 11, gap: 5)
            }
        }
    }

    @ViewBuilder private var count: some View {
        if s.rhythm?.hideProgress != true {
            HStack(alignment: .lastTextBaseline, spacing: 7) {
                Text("\(items.filter(\.done).count)").font(Face.serif(44, 400))
                Text(s.fill("ofToday", ["total": items.count])).font(Face.sans(14, 400)).foregroundStyle(Ink.muted)
            }
        }
    }
}

/// Practices × days. Marked = filled with ✓; today's column tinted and the only one to tap.
struct WeekGrid: View {
    let s: Snapshot
    let week: [Snapshot.Day]
    let entry: EutimeaEntry

    var body: some View {
        let today = entry.today
        let dates = Dates(s)
        var seen = Set<String>()
        let practices = week.flatMap(\.items).filter { seen.insert($0.itemId).inserted }
        let total = week.reduce(0) { $0 + $1.items.count }
        let done = week.reduce(0) { $0 + $1.items.filter(\.done).count }
        let range = "\(dates.short(week.first!.date)) – \(dates.short(week.last!.date))"
        VStack(alignment: .leading, spacing: 0) {
            Link(destination: Eutimea.widgetURL("rhythm")) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.label("thisWeek")).font(Face.serif(20, 500))
                    Text(s.rhythm?.hideProgress == true ? range : range + " · " + s.fill("weekSummary", ["done": done, "total": total]))
                        .font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                }
            }
            HStack(spacing: 0) {
                ForEach(week, id: \.date) { day in
                    VStack(spacing: 1) {
                        Text(dates.weekdayShort(day.date)).font(Face.sans(12, day.date == today ? 600 : 430))
                            .foregroundStyle(day.date == today ? Ink.text : Ink.muted)
                        Text("\(day.date.day)").font(Face.sans(10, 400)).foregroundStyle(Ink.muted)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .padding(.top, 10)
            .frame(height: 42)
            Divider1()
            let rows = practices.map { practice in
                FitRow(id: practice.itemId, height: 56, counts: true, view: AnyView(GridRow(s: s, week: week, practice: practice, today: today)))
            }
            let (shown, hidden) = fit(rows, entry.size.height - 32 - 44 - 42 - 1)
            ForEach(shown) { $0.view }
            if hidden > 0 { More(hidden: hidden) }
            Spacer(minLength: 0)
        }
    }
}

struct GridRow: View {
    let s: Snapshot
    let week: [Snapshot.Day]
    let practice: Snapshot.Item
    let today: LocalDay

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(practice.title).font(Face.sans(15)).lineLimit(1)
                Text(cadence).font(Face.sans(12, 400)).foregroundStyle(Ink.muted).lineLimit(1)
            }
            .padding(.top, 6)
            HStack(spacing: 0) {
                ForEach(week, id: \.date) { day in
                    let line = day.items.first { $0.itemId == practice.itemId }
                    ZStack {
                        if day.date == today { RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Ink.soft) }
                        if let line {
                            if day.date == today {
                                Button(intent: ToggleIntent(key: line.key, done: !line.done)) {
                                    GridMark(done: line.done).frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            } else {
                                GridMark(done: line.done)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 28)
                }
            }
        }
        .frame(height: 56)
    }

    /// "todo dia · Manhã", or the weekdays it falls on.
    private var cadence: String {
        let dates = Dates(s)
        let days = week.filter { d in d.items.contains { $0.itemId == practice.itemId } }
        let when = days.count == 7 ? s.label("everyDay") : days.map { dates.weekdayShort($0.date).lowercased() }.joined(separator: ", ")
        return practice.moment.map { "\(when) · \(s.label($0))" } ?? when
    }
}

/// Marked: a filled dot with the ✓ cut out of it. Open: a hairline ring.
struct GridMark: View {
    let done: Bool

    var body: some View {
        ZStack {
            if done {
                Circle().fill(Ink.text)
                IconView(icon: Icon.check, size: 20).foregroundStyle(Color(uiColor: .systemBackground))
            } else {
                Circle().strokeBorder(Ink.hair, lineWidth: 1.2)
            }
        }
        .frame(width: 20, height: 20)
        .widgetAccentable()
    }
}
