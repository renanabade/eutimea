import AppIntents
import CoreText
import SwiftUI
import WidgetKit

// The look of the Android widgets (WidgetUi.kt and the picker previews): Literata for titles,
// period names and large numbers, Instrument Sans for the lines, thin rings with a ✓, the source
// icon in the source color. The surface follows the phone, light or dark, like the system widgets.

extension Color {
    init(argb: UInt32) {
        self.init(.sRGB,
                  red: Double((argb >> 16) & 0xFF) / 255,
                  green: Double((argb >> 8) & 0xFF) / 255,
                  blue: Double(argb & 0xFF) / 255,
                  opacity: Double((argb >> 24) & 0xFF) / 255)
    }

    /// A pair the system resolves for light and dark on its own, with the app closed.
    static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(Color(argb: dark)) : UIColor(Color(argb: light)) })
    }
}

enum Ink {
    static let accent = Color.pair(0xFF181B1F, 0xFFECEFF3)
    static let onAccent = Color.pair(0xFFFFFFFF, 0xFF131518)
    static let text = Color.primary
    static let muted = Color.secondary
    static let soft = Color.primary.opacity(0.07)
    static let hair = Color.primary.opacity(0.12)
    static let divider = Color.primary.opacity(0.09)
    /// The neutral ring of a task (the Tasks screen draws it grey; the color stays in the icon).
    static let neutral = Color.primary.opacity(0.32)

    private static let tonesLight: [String: UInt32] = [
        "tranquilo": 0xFF3F7A47, "foco": 0xFF8A5A12, "leve": 0xFF2F6696, "livre": 0xFF6B6B6B, "urgente": 0xFFB3402F,
    ]
    private static let tonesDark: [String: UInt32] = [
        "tranquilo": 0xFFA8D5A2, "foco": 0xFFE3B66C, "leve": 0xFF9DBFE8, "livre": 0xFFBDBDBD, "urgente": 0xFFF08C7E,
    ]

    static func hasTone(_ name: String?) -> Bool { name.map { tonesLight[$0] != nil } ?? false }

    static func tone(_ name: String?) -> Color {
        let key = hasTone(name) ? name! : "livre"
        return .pair(tonesLight[key]!, tonesDark[key]!)
    }

    /// --cat-n of the account theme (1-based), else the accent.
    static func cat(_ n: Int, _ s: Snapshot?) -> Color {
        guard let s, n >= 1, n <= s.light.cats.count, n <= s.dark.cats.count else { return accent }
        return .pair(s.light.cats[n - 1], s.dark.cats[n - 1])
    }

    static func source(_ color: Snapshot.SourceColor, _ s: Snapshot?) -> Color {
        color.hex.map { Color(argb: $0) } ?? cat(color.cat, s)
    }

    /// Calendar color: the event's tone when it has one, else --cat-5 as on the Today card.
    static func event(_ e: Snapshot.Event, _ s: Snapshot?) -> Color { hasTone(e.tone) ? tone(e.tone) : cat(5, s) }
}

// MARK: - Type

/// Instrument Sans (Caminho 1), the face of the app, clamped to the variable font's [400, 700] axis.
enum Face {
    private static let registered: Bool = {
        for name in ["InstrumentSans"] {
            if let url = Bundle.widgets.url(forResource: name, withExtension: "ttf") {
                CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
            }
        }
        return true
    }()

    private static let weightAxis = NSNumber(value: 0x7767_6874) // 'wght'

    private static func font(_ name: String, _ size: CGFloat, _ axes: [NSNumber: CGFloat]) -> Font {
        _ = registered
        let variation = axes.mapValues { NSNumber(value: Double($0)) }
        let descriptor = UIFontDescriptor(fontAttributes: [
            .name: name,
            UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): variation,
        ])
        return Font(UIFont(descriptor: descriptor, size: size) as CTFont)
    }

    /// Titles, period names and large numbers: Instrument Sans, slightly stronger weight.
    static func serif(_ size: CGFloat, _ weight: CGFloat = 600) -> Font {
        font("InstrumentSans-Regular", size, [weightAxis: min(700, max(400, weight + 60))])
    }

    /// Instrument Sans: the lines at 430, notes at 400, buttons at 600.
    static func sans(_ size: CGFloat, _ weight: CGFloat = 430) -> Font {
        font("InstrumentSans-Regular", size, [weightAxis: min(700, max(400, weight))])
    }
}

// MARK: - Dates in the app's language (the snapshot's locale, not the phone's)

struct Dates {
    let locale: Locale

    init(_ s: Snapshot?) { locale = Locale(identifier: s?.locale ?? Locale.current.identifier) }

    private func format(_ template: String, _ day: LocalDay) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = localCalendar
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter.string(from: day.noon)
    }

    private func exact(_ pattern: String, _ day: LocalDay) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = localCalendar
        formatter.dateFormat = pattern
        return formatter.string(from: day.noon)
    }

    func caption(_ day: LocalDay) -> String { format("EEEdMMM", day) }
    func short(_ day: LocalDay) -> String { format("dMMM", day) }
    func weekday(_ day: LocalDay) -> String { exact("EEEE", day) }
    /// "sábado · 3 de outubro".
    func long(_ day: LocalDay) -> String { weekday(day) + " · " + format("dMMMM", day) }
    func weekdayShort(_ day: LocalDay) -> String {
        let text = exact("EEE", day).trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return text.prefix(1).uppercased(with: locale) + text.dropFirst()
    }
    func month(_ day: LocalDay) -> String {
        let text = exact("LLLL", day)
        return text.prefix(1).uppercased(with: locale) + text.dropFirst()
    }

    /// "Hoje", "Amanhã" or "Terça, 6".
    func relative(_ s: Snapshot, _ day: LocalDay, today: LocalDay) -> String {
        if day == today { return s.label("today") }
        if day == today.adding(1) { return s.label("tomorrow") }
        let name = weekday(day)
        return name.prefix(1).uppercased(with: locale) + name.dropFirst() + ", \(day.day)"
    }

    func money(_ value: Double, _ currency: String) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.locale = locale
        formatter.currencyCode = currency
        return formatter.string(from: NSNumber(value: value)) ?? String(format: "%.2f", value)
    }
}

func eventTime(_ s: Snapshot, _ e: Snapshot.Event) -> String {
    if e.allDay { return s.label("allDay") }
    if let start = e.start, let end = e.end { return "\(start)–\(end)" }
    return e.start ?? ""
}

func streakText(_ s: Snapshot) -> String? {
    guard let n = s.rhythm?.streak?.current, n > 0 else { return nil }
    return n == 1 ? s.label("streakOne") : s.fill("streakMany", ["n": n])
}

func periodIcon(_ moment: String?) -> Icon {
    switch moment {
    case "manha": return Icon.manha
    case "tarde": return Icon.tarde
    case "noite": return Icon.noite
    default: return Icon.none
    }
}

// MARK: - Pieces

/// The app's round check: a thin ring in the tone, a thin ✓ inside when done (RhythmCheck).
struct Ring: View {
    let done: Bool
    var tint: Color = Ink.accent
    var size: CGFloat = 20
    var faded = false

    var body: some View {
        ZStack {
            Circle().strokeBorder(tint.opacity(0.62), lineWidth: 1.4)
            if done { IconView(icon: Icon.check, size: size, weight: 1.6).foregroundStyle(tint) }
        }
        .frame(width: size, height: size)
        .opacity(faded ? 0.55 : 1)
        .widgetAccentable()
    }
}

/// "☼ TARDE · agora": the period icon and name in its tone, Literata caps (TodayRhythmV2).
struct PeriodLabel: View {
    let snapshot: Snapshot
    let moment: String?
    var settled = false
    var now = false
    var past = false
    var size: CGFloat = 12.5

    var body: some View {
        let tone = Ink.tone(toneOf(moment))
        HStack(spacing: 6) {
            IconView(icon: periodIcon(moment), size: size + 3).foregroundStyle(tone.opacity(0.9))
            Text(snapshot.label(moment ?? "none").uppercased(with: Dates(snapshot).locale))
                .font(snapshot.rhythmLabelSerif ? Face.serif(size, 520) : Face.sans(size - 0.5, 600))
                .tracking(snapshot.rhythmLabelSerif ? -0.1 : 1.1)
            if settled { IconView(icon: Icon.check, size: size + 2).foregroundStyle(tone) }
            if now {
                Text("· " + snapshot.label("now"))
                    .font(snapshot.rhythmLabelSerif ? Face.serif(size, 520) : Face.sans(size - 0.5, 600))
                    .opacity(0.7)
            }
        }
        .foregroundStyle(tone)
        .opacity(past ? 0.6 : 1)
        .lineLimit(1)
    }
}

/// Source header (1l, 1i): the icon in the source color, the Literata title, a quiet note on the right.
struct SourceHeader: View {
    let icon: Icon
    let tint: Color
    let title: String
    var note: String? = nil
    var noteSerif = false
    let url: URL

    var body: some View {
        Link(destination: url) {
            HStack(spacing: 8) {
                IconView(icon: icon, size: 19).foregroundStyle(tint).widgetAccentable()
                Text(title).font(Face.serif(17)).foregroundStyle(Ink.text).lineLimit(1)
                Spacer(minLength: 6)
                if let note {
                    Text(note).font(noteSerif ? Face.serif(14, 400) : Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                }
            }
        }
        .frame(height: 26)
    }
}

/// The full-width action ("Feito", "Série feita"): ink on the page, like the Android previews.
struct SolidButton<I: AppIntent>: View {
    let text: String
    let intent: I
    var height: CGFloat = 40

    var body: some View {
        Button(intent: intent) {
            Text(text)
                .font(Face.sans(15, 600))
                .foregroundStyle(Color(uiColor: .systemBackground))
                .frame(maxWidth: .infinity, minHeight: height)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Ink.text))
        }
        .buttonStyle(.plain)
    }
}

/// The quiet action ("Outra"): a hairline around it.
struct LineButton<I: AppIntent>: View {
    let text: String
    let intent: I
    var height: CGFloat = 40

    var body: some View {
        Button(intent: intent) {
            Text(text)
                .font(Face.sans(15, 600))
                .foregroundStyle(Ink.text)
                .frame(maxWidth: .infinity, minHeight: height)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Ink.text.opacity(0.85), lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}

struct Message: View {
    let text: String
    var body: some View {
        Text(text).font(Face.sans(14, 400)).foregroundStyle(Ink.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
    }
}

struct Divider1: View {
    var body: some View { Rectangle().fill(Ink.divider).frame(height: 1) }
}

/// "+3" when the list was cut.
struct More: View {
    let hidden: Int
    var body: some View { Text("+\(hidden)").font(Face.sans(13, 600)).foregroundStyle(Ink.muted).frame(height: 20) }
}

/// Before the first sign-in, after sign-out, or when the snapshot can no longer be read.
struct SignedOut: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "eutimea").font(Face.serif(20, 400))
            Text("widget.signedOut", bundle: .widgets).font(Face.sans(14, 400)).foregroundStyle(Ink.muted)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(Eutimea.widgetURL("today"))
    }
}

/// The week of CompleteDays.tsx: a dot per day with its letter. Complete: accent. Partial: half.
/// Nothing planned: a small dot. Future: a thin ring. Today: a pie that fills with done/total.
struct WeekMarks: View {
    let snapshot: Snapshot
    let week: [Snapshot.Day]
    let today: LocalDay
    var dot: CGFloat = 11
    var gap: CGFloat = 7

    var body: some View {
        HStack(spacing: gap) {
            ForEach(week, id: \.date) { day in
                VStack(spacing: 4) {
                    mark(day).frame(width: dot, height: dot)
                    Text(snapshot.weekdays[day.date.weekday0])
                        .font(Face.sans(dot >= 14 ? 13 : 11, day.date == today ? 600 : 430))
                        .foregroundStyle(day.date == today ? Ink.text : Ink.muted)
                }
                .frame(width: max(14, dot + 2))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(week.filter { !$0.items.isEmpty && $0.items.allSatisfy(\.done) }.count) \(snapshot.label("completeDays"))")
    }

    @ViewBuilder private func mark(_ day: Snapshot.Day) -> some View {
        let total = day.items.count
        let done = day.items.filter(\.done).count
        if total == 0 {
            Circle().fill(Color.primary.opacity(0.18)).frame(width: dot / 2.4, height: dot / 2.4)
        } else if day.date == today && done < total {
            ZStack {
                Circle().fill(Color.primary.opacity(0.13))
                PieSlice(fraction: CGFloat(done) / CGFloat(total)).fill(Ink.text).widgetAccentable()
                Circle().strokeBorder(Ink.text, lineWidth: 1)
            }
        } else if done == total {
            Circle().fill(Ink.accent).widgetAccentable()
        } else if done > 0 {
            ZStack {
                Circle().fill(Color.primary.opacity(0.13))
                PieSlice(fraction: 0.5).fill(Ink.accent.opacity(0.75))
            }
        } else if day.date > today {
            Circle().strokeBorder(Color.primary.opacity(0.24), lineWidth: 1)
        } else {
            Circle().fill(Color.primary.opacity(0.16))
        }
    }
}

/// A slice from twelve o'clock, clockwise.
struct PieSlice: Shape {
    let fraction: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard fraction > 0 else { return path }
        let center = CGPoint(x: rect.midX, y: rect.midY)
        path.move(to: center)
        path.addArc(center: center, radius: min(rect.width, rect.height) / 2, startAngle: .degrees(-90),
                    endAngle: .degrees(-90 + 360 * Double(min(1, fraction))), clockwise: false)
        path.closeSubpath()
        return path
    }
}

// MARK: - Fitting

/// One drawable line of a fitted list. Headings do not count as content left out.
struct FitRow: Identifiable {
    let id: String
    let height: CGFloat
    let counts: Bool
    let view: AnyView
}

/// Takes rows while they fit in [available], keeping room for a "+N" line when cut.
func fit(_ rows: [FitRow], _ available: CGFloat, footer: CGFloat = 20) -> (shown: [FitRow], hidden: Int) {
    if rows.reduce(0, { $0 + $1.height }) <= available { return (rows, 0) }
    var shown: [FitRow] = []
    var used: CGFloat = 0
    for row in rows {
        if used + row.height > available - footer { break }
        shown.append(row)
        used += row.height
    }
    while let last = shown.last, !last.counts { shown.removeLast() }
    return (shown, rows.filter(\.counts).count - shown.filter(\.counts).count)
}

private final class BundleToken {}

extension Bundle {
    /// The extension's own bundle, also when the views are drawn from the WidgetPreviews tests.
    static let widgets = Bundle(for: BundleToken.self)
}
