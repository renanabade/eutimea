import SwiftUI

// The Android widget icons (res/drawable/widget_*.xml), path for path, drawn at any size.
// Generated from the vector drawables; arcs are written as cubic curves.

struct Icon {
    typealias Build = (inout Path, (CGFloat, CGFloat) -> CGPoint) -> Void
    let stroke: Build
    let fill: Build?

    /// widget_source_rhythm.xml
    static let rhythm = Icon(stroke: { path, p in
        path.move(to: p(3, 13))
        path.addCurve(to: p(6.4, 9), control1: p(4.7, 13), control2: p(4.7, 9))
        path.addCurve(to: p(9.8, 13), control1: p(8.1, 9), control2: p(8.1, 13))
        path.addCurve(to: p(13.2, 9), control1: p(11.5, 13), control2: p(11.5, 9))
        path.addCurve(to: p(16.6, 13), control1: p(14.9, 9), control2: p(14.9, 13))
    }, fill: nil)

    /// widget_period_manha.xml
    static let manha = Icon(stroke: { path, p in
        path.move(to: p(12, 3))
        path.addLine(to: p(12, 7))
        path.move(to: p(5.6, 8.6))
        path.addLine(to: p(7.5, 10.5))
        path.move(to: p(18.4, 8.6))
        path.addLine(to: p(16.5, 10.5))
        path.move(to: p(7, 14))
        path.addCurve(to: p(12, 9), control1: p(7, 11.239), control2: p(9.239, 9))
        path.addCurve(to: p(17, 14), control1: p(14.761, 9), control2: p(17, 11.239))
        path.move(to: p(3, 14))
        path.addLine(to: p(21, 14))
        path.move(to: p(5, 18))
        path.addLine(to: p(19, 18))
    }, fill: nil)

    /// widget_period_tarde.xml
    static let tarde = Icon(stroke: { path, p in
        path.move(to: p(16, 12))
        path.addCurve(to: p(12, 16), control1: p(16, 14.209), control2: p(14.209, 16))
        path.addCurve(to: p(8, 12), control1: p(9.791, 16), control2: p(8, 14.209))
        path.addCurve(to: p(12, 8), control1: p(8, 9.791), control2: p(9.791, 8))
        path.addCurve(to: p(16, 12), control1: p(14.209, 8), control2: p(16, 9.791))
        path.closeSubpath()
        path.move(to: p(12, 2.5))
        path.addLine(to: p(12, 4.9))
        path.move(to: p(12, 19.1))
        path.addLine(to: p(12, 21.5))
        path.move(to: p(4.4, 4.4))
        path.addLine(to: p(6.1, 6.1))
        path.move(to: p(17.9, 17.9))
        path.addLine(to: p(19.6, 19.6))
        path.move(to: p(2.5, 12))
        path.addLine(to: p(4.9, 12))
        path.move(to: p(19.1, 12))
        path.addLine(to: p(21.5, 12))
        path.move(to: p(4.4, 19.6))
        path.addLine(to: p(6.1, 17.9))
        path.move(to: p(17.9, 6.1))
        path.addLine(to: p(19.6, 4.4))
    }, fill: nil)

    /// widget_period_noite.xml
    static let noite = Icon(stroke: { path, p in
        path.move(to: p(19.5, 14.3))
        path.addCurve(to: p(10.984, 20.422), control1: p(18.581, 18.176), control2: p(14.951, 20.786))
        path.addCurve(to: p(3.725, 12.851), control1: p(7.017, 20.057), control2: p(3.923, 16.83))
        path.addCurve(to: p(10.2, 4.6), control1: p(3.528, 8.872), control2: p(6.289, 5.355))
        path.addCurve(to: p(10, 14.1), control1: p(7.521, 7.168), control2: p(7.432, 11.421))
        path.addCurve(to: p(19.5, 14.3), control1: p(12.568, 16.779), control2: p(16.821, 16.868))
        path.closeSubpath()
    }, fill: nil)

    /// widget_period_none.xml
    static let none = Icon(stroke: { path, p in
        _ = (path, p)
    }, fill: { path, p in
        path.move(to: p(14, 12))
        path.addCurve(to: p(12, 14), control1: p(14, 13.105), control2: p(13.105, 14))
        path.addCurve(to: p(10, 12), control1: p(10.895, 14), control2: p(10, 13.105))
        path.addCurve(to: p(12, 10), control1: p(10, 10.895), control2: p(10.895, 10))
        path.addCurve(to: p(14, 12), control1: p(13.105, 10), control2: p(14, 10.895))
        path.closeSubpath()
    })

    /// widget_source_tasks.xml
    static let tasks = Icon(stroke: { path, p in
        path.move(to: p(7, 4))
        path.addLine(to: p(17, 4))
        path.addCurve(to: p(20, 7), control1: p(18.657, 4), control2: p(20, 5.343))
        path.addLine(to: p(20, 17))
        path.addCurve(to: p(17, 20), control1: p(20, 18.657), control2: p(18.657, 20))
        path.addLine(to: p(7, 20))
        path.addCurve(to: p(4, 17), control1: p(5.343, 20), control2: p(4, 18.657))
        path.addLine(to: p(4, 7))
        path.addCurve(to: p(7, 4), control1: p(4, 5.343), control2: p(5.343, 4))
        path.closeSubpath()
        path.move(to: p(8.5, 12.2))
        path.addLine(to: p(10.8, 14.5))
        path.addLine(to: p(16, 9))
    }, fill: nil)

    /// widget_source_calendar.xml
    static let calendar = Icon(stroke: { path, p in
        path.move(to: p(6, 5.5))
        path.addLine(to: p(18, 5.5))
        path.addCurve(to: p(20, 7.5), control1: p(19.105, 5.5), control2: p(20, 6.395))
        path.addLine(to: p(20, 18))
        path.addCurve(to: p(18, 20), control1: p(20, 19.105), control2: p(19.105, 20))
        path.addLine(to: p(6, 20))
        path.addCurve(to: p(4, 18), control1: p(4.895, 20), control2: p(4, 19.105))
        path.addLine(to: p(4, 7.5))
        path.addCurve(to: p(6, 5.5), control1: p(4, 6.395), control2: p(4.895, 5.5))
        path.closeSubpath()
        path.move(to: p(4, 10))
        path.addLine(to: p(20, 10))
        path.move(to: p(8, 3.5))
        path.addLine(to: p(8, 7.5))
        path.move(to: p(16, 3.5))
        path.addLine(to: p(16, 7.5))
    }, fill: nil)

    /// widget_source_workout.xml
    static let workout = Icon(stroke: { path, p in
        path.move(to: p(9.5, 8))
        path.addLine(to: p(9.5, 16))
        path.move(to: p(14.5, 8))
        path.addLine(to: p(14.5, 16))
        path.move(to: p(9.5, 12))
        path.addLine(to: p(14.5, 12))
        path.move(to: p(6.5, 9.5))
        path.addLine(to: p(6.5, 14.5))
        path.move(to: p(17.5, 9.5))
        path.addLine(to: p(17.5, 14.5))
        path.move(to: p(4.5, 10.5))
        path.addLine(to: p(4.5, 13.5))
        path.move(to: p(19.5, 10.5))
        path.addLine(to: p(19.5, 13.5))
    }, fill: nil)

    /// widget_source_shopping.xml
    static let shopping = Icon(stroke: { path, p in
        path.move(to: p(3, 4))
        path.addLine(to: p(5, 4))
        path.addLine(to: p(7, 15))
        path.addLine(to: p(17, 15))
        path.move(to: p(7, 7))
        path.addLine(to: p(20, 7))
        path.addLine(to: p(18.6, 13))
        path.addLine(to: p(7, 13))
    }, fill: { path, p in
        path.move(to: p(10.65, 19))
        path.addCurve(to: p(10.075, 19.996), control1: p(10.65, 19.411), control2: p(10.431, 19.791))
        path.addCurve(to: p(8.925, 19.996), control1: p(9.719, 20.201), control2: p(9.281, 20.201))
        path.addCurve(to: p(8.35, 19), control1: p(8.569, 19.791), control2: p(8.35, 19.411))
        path.addCurve(to: p(9.5, 17.85), control1: p(8.35, 18.365), control2: p(8.865, 17.85))
        path.addCurve(to: p(10.65, 19), control1: p(10.135, 17.85), control2: p(10.65, 18.365))
        path.closeSubpath()
        path.move(to: p(17.65, 19))
        path.addCurve(to: p(16.5, 20.15), control1: p(17.65, 19.635), control2: p(17.135, 20.15))
        path.addCurve(to: p(15.35, 19), control1: p(15.865, 20.15), control2: p(15.35, 19.635))
        path.addCurve(to: p(16.5, 17.85), control1: p(15.35, 18.365), control2: p(15.865, 17.85))
        path.addCurve(to: p(17.65, 19), control1: p(17.135, 17.85), control2: p(17.65, 18.365))
        path.closeSubpath()
    })

    /// widget_source_picker.xml
    static let picker = Icon(stroke: { path, p in
        path.move(to: p(7.5, 4))
        path.addLine(to: p(16.5, 4))
        path.addCurve(to: p(20, 7.5), control1: p(18.433, 4), control2: p(20, 5.567))
        path.addLine(to: p(20, 16.5))
        path.addCurve(to: p(16.5, 20), control1: p(20, 18.433), control2: p(18.433, 20))
        path.addLine(to: p(7.5, 20))
        path.addCurve(to: p(4, 16.5), control1: p(5.567, 20), control2: p(4, 18.433))
        path.addLine(to: p(4, 7.5))
        path.addCurve(to: p(7.5, 4), control1: p(4, 5.567), control2: p(5.567, 4))
        path.closeSubpath()
    }, fill: { path, p in
        path.move(to: p(10.15, 9))
        path.addCurve(to: p(9, 10.15), control1: p(10.15, 9.635), control2: p(9.635, 10.15))
        path.addCurve(to: p(7.85, 9), control1: p(8.365, 10.15), control2: p(7.85, 9.635))
        path.addCurve(to: p(9, 7.85), control1: p(7.85, 8.365), control2: p(8.365, 7.85))
        path.addCurve(to: p(10.15, 9), control1: p(9.635, 7.85), control2: p(10.15, 8.365))
        path.closeSubpath()
        path.move(to: p(13.15, 12))
        path.addCurve(to: p(12.575, 12.996), control1: p(13.15, 12.411), control2: p(12.931, 12.791))
        path.addCurve(to: p(11.425, 12.996), control1: p(12.219, 13.201), control2: p(11.781, 13.201))
        path.addCurve(to: p(10.85, 12), control1: p(11.069, 12.791), control2: p(10.85, 12.411))
        path.addCurve(to: p(12, 10.85), control1: p(10.85, 11.365), control2: p(11.365, 10.85))
        path.addCurve(to: p(13.15, 12), control1: p(12.635, 10.85), control2: p(13.15, 11.365))
        path.closeSubpath()
        path.move(to: p(16.15, 15))
        path.addCurve(to: p(15, 16.15), control1: p(16.15, 15.635), control2: p(15.635, 16.15))
        path.addCurve(to: p(13.85, 15), control1: p(14.365, 16.15), control2: p(13.85, 15.635))
        path.addCurve(to: p(15, 13.85), control1: p(13.85, 14.365), control2: p(14.365, 13.85))
        path.addCurve(to: p(16.15, 15), control1: p(15.635, 13.85), control2: p(16.15, 14.365))
        path.closeSubpath()
    })

    /// widget_check_thin.xml
    static let check = Icon(stroke: { path, p in
        path.move(to: p(7.6, 12.4))
        path.addLine(to: p(10.6, 15.4))
        path.addLine(to: p(16.4, 9.1))
    }, fill: nil)

    /// widget_summary_mark.xml
    static let summary = Icon(stroke: { path, p in
        path.move(to: p(21, 12))
        path.addCurve(to: p(12, 21), control1: p(21, 16.971), control2: p(16.971, 21))
        path.addCurve(to: p(3, 12), control1: p(7.029, 21), control2: p(3, 16.971))
        path.addCurve(to: p(12, 3), control1: p(3, 7.029), control2: p(7.029, 3))
        path.addCurve(to: p(21, 12), control1: p(16.971, 3), control2: p(21, 7.029))
        path.closeSubpath()
        path.move(to: p(8.5, 12.2))
        path.addLine(to: p(10.9, 14.6))
        path.addLine(to: p(15.8, 9.6))
    }, fill: nil)

}

private struct IconShape: Shape {
    let build: Icon.Build

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let scale = min(rect.width, rect.height) / 24
        let x0 = rect.midX - 12 * scale
        let y0 = rect.midY - 12 * scale
        build(&path) { x, y in CGPoint(x: x0 + x * scale, y: y0 + y * scale) }
        return path
    }
}

/// An icon in the current foreground style; strokes keep the 1.6/24 weight of the Android ones.
struct IconView: View {
    let icon: Icon
    var size: CGFloat = 18
    var weight: CGFloat = 1.6

    var body: some View {
        ZStack {
            IconShape(build: icon.stroke)
                .stroke(style: StrokeStyle(lineWidth: max(1, weight * size / 24), lineCap: .round, lineJoin: .round))
            if let fill = icon.fill { IconShape(build: fill).fill() }
        }
        .frame(width: size, height: size)
    }
}
