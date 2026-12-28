import ActivityKit
import SwiftUI
import WidgetKit

/**
 * The workout in progress on the Lock Screen and the Dynamic Island: the exercise in Literata,
 * the next set with its marks, the rest counting down and "Série feita", like the Série em
 * andamento widget. The island is always dark, so it takes the dark tone of the source color.
 */
struct WorkoutLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutActivityAttributes.self) { context in
            WorkoutLockView(attributes: context.attributes, state: context.state, stale: context.isStale)
                .activityBackgroundTint(Color(uiColor: .systemBackground))
                .activitySystemActionForegroundColor(Ink.text)
                .widgetURL(Eutimea.widgetURL("source/\(context.attributes.sourceId)"))
        } dynamicIsland: { context in
            let island = WorkoutIsland(attributes: context.attributes, state: context.state, stale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { island.leading }
                DynamicIslandExpandedRegion(.trailing) { island.trailing }
                DynamicIslandExpandedRegion(.center) { island.center }
                DynamicIslandExpandedRegion(.bottom) { island.bottom }
            } compactLeading: {
                island.compactLeading
            } compactTrailing: {
                island.compactTrailing
            } minimal: {
                island.minimal
            }
            .widgetURL(Eutimea.widgetURL("source/\(context.attributes.sourceId)"))
            .keylineTint(island.tint)
        }
    }
}

/// The sets of the exercise: filled when marked, a hairline when not.
struct SetMarks: View {
    let marks: [Bool]
    let tint: Color
    var hair: Color = Ink.hair
    var size: CGFloat = 10

    var body: some View {
        HStack(spacing: 4) {
            ForEach(Array(marks.enumerated()), id: \.offset) { _, done in
                Circle().fill(done ? tint : .clear)
                    .overlay(Circle().strokeBorder(done ? tint : hair, lineWidth: 1))
                    .frame(width: size, height: size)
            }
        }
    }
}

/// "descanso 1:12", counting down on its own between updates.
struct RestText: View {
    let state: WorkoutActivityAttributes.ContentState
    let window: ClosedRange<Date>
    var label = true

    var body: some View {
        HStack(spacing: 0) {
            if label && !state.restBefore.isEmpty { Text(state.restBefore) }
            Text(timerInterval: window, countsDown: true)
                .monospacedDigit()
                .multilineTextAlignment(label ? .leading : .trailing)
                .frame(width: 44, alignment: label ? .leading : .trailing)
            if label && !state.restAfter.isEmpty { Text(state.restAfter) }
        }
        .lineLimit(1)
    }
}

/// The set button: ink on the Lock Screen, the source color on the island.
struct SetButton: View {
    let state: WorkoutActivityAttributes.ContentState
    let key: String
    let fill: Color
    let text: Color

    var body: some View {
        Button(intent: WorkoutSetIntent(key: key)) {
            Text(state.setDone)
                .font(Face.sans(15, 600))
                .foregroundStyle(text)
                .lineLimit(1)
                .padding(.horizontal, 18)
                .frame(minHeight: 40)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(fill))
        }
        .buttonStyle(.plain)
    }
}

struct WorkoutLockView: View {
    let attributes: WorkoutActivityAttributes
    let state: WorkoutActivityAttributes.ContentState
    let stale: Bool

    var body: some View {
        let tint = Color.pair(attributes.tintLight, attributes.tintDark)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                IconView(icon: state.finished ? Icon.check : Icon.workout, size: 16).foregroundStyle(tint)
                Text(state.finished ? attributes.title : "\(attributes.title) · \(state.exerciseLine)")
                    .font(Face.sans(13, 400)).foregroundStyle(Ink.muted).lineLimit(1)
                Spacer(minLength: 8)
                if let window = state.restWindow(stale: stale) {
                    RestText(state: state, window: window).font(Face.sans(14, 600)).foregroundStyle(tint)
                }
            }
            Text(state.finished ? state.finishedLine : state.exercise)
                .font(Face.serif(22, 650)).lineLimit(1).padding(.top, 6)
            if !state.finished {
                HStack(alignment: .bottom, spacing: 10) {
                    VStack(alignment: .leading, spacing: 7) {
                        Text([state.setLine, state.load].compactMap { $0 }.joined(separator: " · "))
                            .font(Face.sans(14)).foregroundStyle(Ink.text).lineLimit(1)
                        SetMarks(marks: state.marks, tint: tint)
                    }
                    Spacer(minLength: 8)
                    if let key = state.setKey {
                        SetButton(state: state, key: key, fill: Ink.text, text: Color(uiColor: .systemBackground))
                    }
                }
                .padding(.top, 8)
            }
        }
        .padding(16)
    }
}

/// The island's regions, drawn from the same state.
struct WorkoutIsland {
    let attributes: WorkoutActivityAttributes
    let state: WorkoutActivityAttributes.ContentState
    let stale: Bool

    var tint: Color { Color(argb: attributes.tintDark) }
    private var muted: Color { Color.white.opacity(0.62) }
    private var rest: ClosedRange<Date>? { state.restWindow(stale: stale) }

    var leading: some View {
        IconView(icon: state.finished ? Icon.check : Icon.workout, size: 22)
            .foregroundStyle(tint)
            .padding(.leading, 6)
            .padding(.top, 4)
    }

    var trailing: some View {
        Group {
            if let rest {
                Text(timerInterval: rest, countsDown: true)
                    .monospacedDigit().multilineTextAlignment(.trailing)
                    .font(Face.sans(19, 600)).foregroundStyle(tint)
            } else if !state.finished {
                Text(state.progress).font(Face.sans(17, 600)).foregroundStyle(.white)
            }
        }
        .frame(maxWidth: 64, alignment: .trailing)
        .padding(.trailing, 6)
        .padding(.top, 4)
    }

    var center: some View {
        VStack(spacing: 2) {
            Text(state.finished ? state.finishedLine : state.exercise)
                .font(Face.serif(18, 650)).foregroundStyle(.white).lineLimit(1)
            Text(state.finished ? attributes.title : state.exerciseLine)
                .font(Face.sans(13, 400)).foregroundStyle(muted).lineLimit(1)
        }
    }

    var bottom: some View {
        Group {
            if !state.finished {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text([state.setLine, state.load].compactMap { $0 }.joined(separator: " · "))
                            .font(Face.sans(14)).foregroundStyle(.white).lineLimit(1)
                        SetMarks(marks: state.marks, tint: tint, hair: Color.white.opacity(0.3))
                    }
                    Spacer(minLength: 8)
                    if let key = state.setKey { SetButton(state: state, key: key, fill: tint, text: .black) }
                }
                .padding(.horizontal, 6)
                .padding(.top, 6)
            }
        }
    }

    var compactLeading: some View {
        IconView(icon: Icon.workout, size: 18).foregroundStyle(tint).padding(.leading, 2)
    }

    var compactTrailing: some View {
        Group {
            if let rest {
                Text(timerInterval: rest, countsDown: true)
                    .monospacedDigit().multilineTextAlignment(.trailing)
                    .font(Face.sans(14, 600)).foregroundStyle(tint)
                    .frame(width: 40, alignment: .trailing)
            } else if state.finished {
                IconView(icon: Icon.check, size: 18).foregroundStyle(tint)
            } else {
                Text(state.progress).font(Face.sans(14, 600)).foregroundStyle(.white)
            }
        }
        .padding(.trailing, 2)
    }

    var minimal: some View {
        Group {
            if let rest {
                ProgressView(timerInterval: rest, countsDown: true) {
                    EmptyView()
                } currentValueLabel: {
                    IconView(icon: Icon.workout, size: 12)
                }
                .progressViewStyle(.circular)
                .tint(tint)
                .foregroundStyle(tint)
            } else {
                IconView(icon: state.finished ? Icon.check : Icon.workout, size: 18).foregroundStyle(tint)
            }
        }
    }
}
