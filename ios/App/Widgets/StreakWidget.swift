import SwiftUI
import WidgetKit

/// Sequência: the account streak in one glance, as on Android (StreakWidget.kt). The whole widget
/// changes mood with the day (Caminho 1): deep ink charcoal with an ember flame once today counted,
/// quiet while there is time, terracotta ember from 18h and deep crimson from 21h while a streak is
/// at stake. The 21h turn in `EutimeaProvider.turns` redraws it on time.
enum StreakMood {
    case done, calm, evening, late

    static func of(counted: Bool, streak: Int, hour: Int) -> StreakMood {
        if counted { return .done }
        if streak > 0 && hour >= 21 { return .late }
        if streak > 0 && hour >= 18 { return .evening }
        return .calm
    }

    var background: Color? {
        switch self {
        case .done: return Color(argb: 0xFF181B1F)
        case .evening: return Color(argb: 0xFFC84B1C)
        case .late: return Color(argb: 0xFFA62B2B)
        case .calm: return nil
        }
    }
}

struct StreakWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "StreakWidget", provider: EutimeaProvider()) { entry in
            StreakView(entry: entry)
        }
        .configurationDisplayName(Text("widget.streak.name", bundle: .widgets))
        .description(Text("widget.streak.description", bundle: .widgets))
        .supportedFamilies([.systemSmall])
    }
}

struct StreakView: View {
    let entry: EutimeaEntry

    var body: some View {
        let s = entry.snapshot
        let streak = s?.accountStreak ?? 0
        let counted = (s?.accountCredited ?? false) && s?.day == entry.today
        let hour = Calendar.current.component(.hour, from: entry.date)
        let mood = StreakMood.of(counted: counted, streak: streak, hour: hour)
        let tinted = mood.background != nil
        Group {
            if let s {
                VStack(spacing: 2) {
                    Image(systemName: "flame.fill")
                        .font(.system(size: 34, weight: .bold))
                        .foregroundStyle(mood == .done ? Color(argb: 0xFFF28C52) : (tinted ? Color.white : Ink.muted))
                    Text("\(streak)")
                        .font(Face.serif(38, 700))
                        .foregroundStyle(tinted ? Color.white : Ink.text)
                    Text(s.label(streak == 1 ? "streakDay" : "streakDays"))
                        .font(Face.sans(12, 500))
                        .foregroundStyle(tinted ? Color.white.opacity(0.9) : Ink.muted)
                    Text(status(s, mood, streak))
                        .font(Face.sans(13, 700))
                        .foregroundStyle(tinted ? Color.white : Ink.text)
                        .multilineTextAlignment(.center)
                        .lineLimit(2)
                        .padding(.top, 4)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                SignedOut()
            }
        }
        .widgetURL(Eutimea.widgetURL("today"))
        .containerBackground(for: .widget) {
            if let color = mood.background { color } else { Color(uiColor: .systemBackground) }
        }
    }

    private func status(_ s: Snapshot, _ mood: StreakMood, _ streak: Int) -> String {
        switch mood {
        case .done: return s.label("streakSafe")
        case .late: return s.label("streakLate")
        case .evening: return s.label("streakEvening")
        case .calm: return s.label(streak > 0 ? "streakRisk" : "streakStart")
        }
    }
}
