import AppIntents
import SwiftUI
import WidgetKit

// MARK: - Treino

/// Today's session as the Today card shows it: letter, name, exercises, ring.
struct WorkoutWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "WorkoutWidget", provider: EutimeaProvider()) { entry in
            WorkoutWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.workout.name", bundle: .widgets))
        .description(Text("widget.workout.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct WorkoutWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry) { s in
            let today = entry.today
            let url = Eutimea.widgetURL(s.workout.map { "source/\($0.sourceId)" } ?? "today")
            if let workout = s.workout {
                let tint = Ink.source(workout.color, s)
                let small = family == .systemSmall
                VStack(alignment: .leading, spacing: 0) {
                    SourceHeader(icon: Icon.workout, tint: tint, title: workout.title.isEmpty ? s.label("workout") : workout.title,
                                 note: small ? nil : s.label(workout.sequence ? "nextWorkout" : "today"), noteSerif: true, url: url)
                    if workout.date != today {
                        Message(text: s.label("stale"))
                    } else if workout.sessions.isEmpty {
                        Message(text: s.label("restDay"))
                    } else {
                        let rows = workout.sessions.map { session in
                            FitRow(id: session.key, height: 64, counts: true, view: AnyView(SessionLine(s: s, session: session, tint: tint, small: small)))
                        }
                        let (shown, hidden) = fit(rows, entry.size.height - 32 - 26 - 22, footer: 0)
                        ForEach(shown) { $0.view }
                        Spacer(minLength: 0)
                        let last = workout.lastDate.map { s.fill("lastTime", ["day": Dates(s).weekday($0)]) }
                        if last != nil || hidden > 0 {
                            HStack {
                                Text(last ?? "").font(Face.sans(13.5, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                                Spacer()
                                if hidden > 0 { More(hidden: hidden) }
                            }
                            .frame(height: 22)
                        }
                    }
                    Spacer(minLength: 0)
                }
            } else {
                Link(destination: url) { Message(text: s.label("restDay")) }
            }
        }
    }
}

/// A session: the letter in a ring of the source color, the name, the exercises in Literata.
struct SessionLine: View {
    let s: Snapshot
    let session: Snapshot.Session
    let tint: Color
    var small = false

    var body: some View {
        Button(intent: ToggleIntent(key: session.key, done: !session.done)) {
            HStack(spacing: 12) {
                Text(session.letter)
                    .font(Face.serif(16, 500))
                    .foregroundStyle(tint)
                    .frame(width: small ? 32 : 38, height: small ? 32 : 38)
                    .background(Circle().strokeBorder(tint, lineWidth: 1))
                VStack(alignment: .leading, spacing: 2) {
                    Text(session.title.isEmpty ? s.label("workout") : session.title)
                        .font(Face.sans(17)).strikethrough(session.done).foregroundStyle(session.done ? Ink.muted : Ink.text).lineLimit(1)
                    if !session.exercises.isEmpty && !small {
                        Text(session.exercises.prefix(3).joined(separator: " · ")).font(Face.serif(14, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if !small { Ring(done: session.done, tint: tint, size: 21) }
            }
            .frame(height: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Série em andamento

/// The exercise of now, its next set and a large button that marks it.
struct WorkoutRunWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "WorkoutRunWidget", provider: EutimeaProvider()) { entry in
            WorkoutRunView(entry: entry)
        }
        .configurationDisplayName(Text("widget.workoutRun.name", bundle: .widgets))
        .description(Text("widget.workoutRun.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct WorkoutRunView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry) { s in
            let workout = s.workout
            let url = Eutimea.widgetURL(workout.map { "source/\($0.sourceId)" } ?? "today")
            let tint = workout.map { Ink.source($0.color, s) } ?? Ink.accent
            let title = (workout?.title).flatMap { $0.isEmpty ? nil : $0 } ?? s.label("workout")
            let sessions = workout?.date == entry.today ? workout?.sessions ?? [] : []
            let session = sessions.first { $0.entries.contains { $0.setsDone.contains(false) } } ?? sessions.first
            if let session, !session.entries.isEmpty {
                if let index = session.entries.firstIndex(where: { $0.setsDone.contains(false) }) {
                    RunningSet(s: s, session: session, index: index, tint: tint, url: url, small: family == .systemSmall)
                } else {
                    VStack(alignment: .leading) {
                        SourceHeader(icon: Icon.workout, tint: tint, title: title, url: url)
                        Spacer()
                        Text(s.label("workoutDone")).font(Face.serif(20, 600))
                        Spacer()
                    }
                }
            } else {
                VStack(alignment: .leading) {
                    SourceHeader(icon: Icon.workout, tint: tint, title: title, url: url)
                    Message(text: s.label(workout != nil && workout?.date != entry.today ? "stale" : "restDay"))
                }
            }
        }
    }
}

struct RunningSet: View {
    let s: Snapshot
    let session: Snapshot.Session
    let index: Int
    let tint: Color
    let url: URL
    let small: Bool

    var body: some View {
        let entry = session.entries[index]
        let setIndex = entry.setsDone.firstIndex(of: false) ?? 0
        let started = entry.setsDone.contains(true)
        let rest = started ? entry.restSec.map { " · " + s.fill("rest", ["t": String(format: "%d:%02d", $0 / 60, $0 % 60)]) } ?? "" : ""
        let load = entry.load.map { " · \(formatLoad($0)) \(entry.unit ?? "kg")" + (entry.reps.map { " × \($0)" } ?? "") } ?? (entry.reps.map { " · × \($0)" } ?? "")
        VStack(alignment: .leading, spacing: 3) {
            Link(destination: url) {
                HStack(spacing: 6) {
                    IconView(icon: Icon.workout, size: 16).foregroundStyle(tint)
                    Text(s.fill("exerciseOf", ["n": index + 1, "m": session.entries.count]) + (small ? "" : rest))
                        .font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                }
            }
            Text(entry.name).font(Face.serif(small ? 19 : 22, 650)).lineLimit(small ? 2 : 1).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
            HStack(spacing: 4) {
                Text(s.fill("setOf", ["n": setIndex + 1, "m": entry.sets]) + (small ? "" : load)).font(Face.sans(14)).lineLimit(1)
                if !small {
                    ForEach(Array(entry.setsDone.prefix(8).enumerated()), id: \.offset) { _, done in
                        Circle().fill(done ? tint : .clear).overlay(Circle().strokeBorder(done ? tint : Ink.hair, lineWidth: 1)).frame(width: 10, height: 10)
                    }
                    .padding(.leading, 4)
                }
            }
            Spacer(minLength: 0)
            if setIndex < entry.setKeys.count {
                // The Live Activity follows this set too (WorkoutSetIntent runs in the app).
                SolidButton(text: s.label("setDone"), intent: WorkoutSetIntent(key: entry.setKeys[setIndex]), height: small ? 38 : 44)
            }
        }
    }
}

// MARK: - Mercado

/// Small: how many are left and their names. Larger: the list to tick in the store, with what's left.
struct ShoppingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ShoppingWidget", provider: EutimeaProvider()) { entry in
            ShoppingWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.shopping.name", bundle: .widgets))
        .description(Text("widget.shopping.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct ShoppingWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry, url: family == .systemSmall ? Eutimea.widgetURL(entry.snapshot?.shopping.map { "source/\($0.sourceId)" } ?? "today") : nil) { s in
            if let list = s.shopping {
                let url = Eutimea.widgetURL("source/\(list.sourceId)")
                let tint = Ink.source(list.color, s)
                let title = list.title.isEmpty ? s.label("shopping") : list.title
                let left = list.items.filter { !$0.done }
                let dates = Dates(s)
                if family == .systemSmall {
                    VStack(alignment: .leading, spacing: 0) {
                        SourceHeader(icon: Icon.shopping, tint: tint, title: title, url: url)
                        HStack(alignment: .lastTextBaseline, spacing: 7) {
                            Text("\(left.count)").font(Face.serif(38, 400))
                            Text(s.label("items")).font(Face.sans(13.5, 400)).foregroundStyle(Ink.muted)
                        }
                        Spacer(minLength: 0)
                        if !left.isEmpty { Text(left.map(\.title).joined(separator: ", ")).font(Face.sans(14)).lineLimit(2) }
                    }
                } else {
                    let large = family == .systemLarge
                    let rows = list.items.map { item in
                        FitRow(id: item.key, height: large ? 50 : 32, counts: true, view: AnyView(ShopLine(item: item, tint: tint, currency: list.currency, dates: dates, withUnit: large)))
                    }
                    // The "+N" of what did not fit sits in the total bar instead of taking a line.
                    let heading: CGFloat = large ? 62 : 30
                    let bar: CGFloat = large ? 44 : 36
                    let (shown, hidden) = fit(rows, entry.size.height - 32 - heading - bar - 6, footer: 0)
                    VStack(alignment: .leading, spacing: 0) {
                        if large {
                            Link(destination: url) {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(s.label("shopping").uppercased(with: dates.locale)).font(Face.sans(11, 560)).tracking(1.6).foregroundStyle(tint)
                                    Text(title).font(Face.serif(22, 650)).foregroundStyle(Ink.text).lineLimit(1)
                                    Rectangle().fill(tint).frame(height: 1.5).padding(.top, 5)
                                }
                            }
                            .frame(height: heading, alignment: .top)
                        } else {
                            SourceHeader(icon: Icon.shopping, tint: tint, title: title, url: url).frame(height: heading, alignment: .top)
                        }
                        if list.items.isEmpty { Message(text: s.label("emptyList")) } else { ForEach(shown) { $0.view } }
                        Spacer(minLength: 6)
                        Spacer(minLength: 0)
                        Link(destination: url) {
                            HStack(spacing: 8) {
                                Text(s.label("missing").uppercased(with: dates.locale)).font(Face.sans(11, 560)).tracking(1.6).foregroundStyle(Ink.muted)
                                if hidden > 0 { Text("+\(hidden)").font(Face.sans(13, 600)).foregroundStyle(Ink.muted) }
                                Spacer()
                                Text(dates.money(left.reduce(0) { $0 + $1.price * Double($1.qty) }, list.currency)).font(Face.serif(large ? 20 : 17, 650)).foregroundStyle(tint)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: bar)
                            .background(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(Ink.hair, lineWidth: 1))
                        }
                    }
                }
            } else {
                Link(destination: Eutimea.widgetURL("today")) { Message(text: s.label("emptyList")) }
            }
        }
    }
}

struct ShopLine: View {
    let item: Snapshot.ShopItem
    let tint: Color
    let currency: String
    let dates: Dates
    var withUnit = true

    var body: some View {
        Button(intent: ToggleIntent(key: item.key, done: !item.done)) {
            HStack(spacing: 13) {
                Ring(done: item.done, tint: tint, size: 21)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title).font(Face.sans(16)).strikethrough(item.done).foregroundStyle(item.done ? Ink.muted : Ink.text).lineLimit(1)
                    if withUnit {
                        Text("\(item.qty) × \(dates.money(item.price, currency))").font(Face.sans(12.5, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                Text(dates.money(item.price * Double(item.qty), currency)).font(Face.sans(15)).foregroundStyle(item.done ? Ink.muted : Ink.text)
            }
            .frame(height: withUnit ? 50 : 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Agora

/// One good thing drawn from the pool. "Outra" draws again; "Vou fazer" keeps it.
struct NowWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NowWidget", provider: EutimeaProvider()) { entry in
            NowWidgetView(entry: entry)
        }
        .configurationDisplayName(Text("widget.now.name", bundle: .widgets))
        .description(Text("widget.now.description", bundle: .widgets))
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/// The day's own pick until something is drawn on the widget.
func dailyPick(_ pool: [(id: String, title: String)], today: LocalDay = .today) -> (id: String, title: String)? {
    pool.isEmpty ? nil : pool[today.dayOfYear % pool.count]
}

struct NowWidgetView: View {
    let entry: EutimeaEntry
    @Environment(\.widgetFamily) private var systemFamily
    @Environment(\.previewFamily) private var previewFamily
    private var family: WidgetFamily { previewFamily ?? systemFamily }

    var body: some View {
        WidgetFrame(entry: entry) { s in
            let pool = s.picker?.items ?? []
            let drawn = entry.picks.drawn
            let item = pool.first { $0.id == drawn?.id } ?? dailyPick(pool, today: entry.today)
            let phase = item?.id == drawn?.id ? drawn?.phase ?? "drawn" : "drawn"
            let small = family == .systemSmall
            VStack(alignment: .leading, spacing: 0) {
                Link(destination: Eutimea.widgetURL("now")) {
                    HStack(spacing: 7) {
                        IconView(icon: Icon.picker, size: 18).foregroundStyle(Ink.muted)
                        Text(s.label("nowTitle")).font(Face.sans(15, 400)).foregroundStyle(Ink.muted)
                        Spacer()
                        if !small, let title = s.picker?.title { Text(title).font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1) }
                    }
                }
                .frame(height: 22)
                if let item {
                    Link(destination: Eutimea.widgetURL("now")) {
                        Text(item.title).font(Face.sans(small ? 18 : 21)).foregroundStyle(Ink.text).lineLimit(small ? 3 : 2)
                            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.top, 10)
                    Spacer(minLength: 6)
                    switch phase {
                    case "accepted":
                        SolidButton(text: s.label("doneButton"), intent: NowStepIntent(step: "done"))
                    case "done":
                        HStack(spacing: 8) {
                            Ring(done: true, tint: Ink.accent, size: 20)
                            Text(s.label("doneButton")).font(Face.sans(14)).lineLimit(1)
                            Spacer(minLength: 4)
                            LineButton(text: s.label("another"), intent: NowStepIntent(step: "another")).frame(width: small ? 72 : 110)
                        }
                    default:
                        if small {
                            LineButton(text: s.label("another"), intent: NowStepIntent(step: "another"))
                        } else {
                            HStack(spacing: 8) {
                                SolidButton(text: s.label("willDo"), intent: NowStepIntent(step: "accept"))
                                LineButton(text: s.label("another"), intent: NowStepIntent(step: "another"))
                            }
                        }
                    }
                } else {
                    Link(destination: Eutimea.widgetURL("now")) { Message(text: s.label("emptyPool")) }
                }
            }
        }
    }
}
