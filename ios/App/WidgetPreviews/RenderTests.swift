import SwiftUI
import WidgetKit
import XCTest

/// Draws every widget in each of its sizes, light and dark, as PNGs (the CI uploads them), so the
/// design can be checked without a device. A made-up day in Portuguese with the app's own labels.
final class RenderTests: XCTestCase {
    private static let labels: [String: String] = (try? JSONSerialization.jsonObject(with: Data(#"{"today": "Hoje", "rhythm": "Ritmo semanal", "week": "Esta semana", "progress": "Progresso da semana", "next": "Próximo compromisso", "tasks": "Tarefas", "events": "Agenda", "manha": "Manhã", "tarde": "Tarde", "noite": "Noite", "none": "Ao longo do dia", "empty": "Nada marcado para hoje", "emptyRhythm": "Nenhuma prática hoje", "emptyEvents": "Nenhum compromisso nos próximos dias", "allDone": "Tudo feito por hoje", "open": "Abrir", "stale": "Abra o eutimea para atualizar", "signedOut": "Entre no eutimea para ver sua rotina", "allDay": "Dia todo", "tomorrow": "Amanhã", "of": "de", "practices": "práticas", "completeDays": "dias completos", "noProgress": "Contagem oculta nos Ajustes", "more": "ver tudo", "doneTasks": "feitas", "completeDay": "dia completo", "inDays": "em # dias", "now": "agora", "newTask": "Nova tarefa", "noTasks": "Nenhuma tarefa pendente", "freeToday": "Hoje livre", "upcoming": "Próximas", "pending": "pendentes", "calendar": "Agenda", "aSeguir": "a seguir", "registeredToday": "{done} de {total} práticas registradas hoje", "allRhythmDone": "Tudo do Ritmo feito hoje", "doneButton": "Feito", "ofToday": "de {total} hoje", "thisWeek": "Esta semana", "weekSummary": "{done} de {total} práticas feitas", "everyDay": "todo dia", "openCount": "{n} abertas", "add": "Adicionar", "forToday": "para hoje", "calendarTitle": "Calendário", "nextAt": "próximo às {time}", "until": "até {time}", "openCalendar": "Abrir o calendário", "dayFree": "Dia livre", "practicesToday": "práticas hoje", "practiceNext": "prática a seguir", "tasksOpen": "tarefas abertas", "nextLower": "próximo", "streakOne": "1 dia seguido", "streakMany": "{n} dias seguidos", "todayCount": "{done} de {total} hoje", "workout": "Treino", "nextWorkout": "Próximo", "lastTime": "última vez · {day}", "exerciseOf": "exercício {n} de {m}", "setOf": "série {n} de {m}", "rest": "descanso {t}", "setDone": "Série feita", "workoutDone": "Treino concluído", "restDay": "Descanso hoje", "shopping": "Compras", "missing": "Falta", "items": "itens", "emptyList": "Lista vazia", "nowTitle": "Agora", "another": "Outra", "willDo": "Vou fazer", "emptyPool": "Guarde coisas boas no Agora", "notifyRhythmPublic": "Lembrete do Ritmo", "notifySummaryTitle": "Seu dia", "notifyAwayTitle": "O Ritmo continua aqui", "notifyAwayBody": "Uma prática pequena hoje já conta.", "practicesOne": "1 prática", "practicesMany": "{n} práticas", "tasksOne": "1 tarefa", "tasksMany": "{n} tarefas", "eventsOne": "1 compromisso", "eventsMany": "{n} compromissos", "workoutToday": "treino", "nothingToday": "Um dia leve: nada marcado.", "channelRhythm": "Lembretes do Ritmo", "channelSummary": "Resumo do dia", "channelAway": "Ausência", "channelTasks": "Lembretes de tarefas", "notifyTaskPublic": "Lembrete de tarefa", "notifyTaskBody": "Para agora · {time}", "channelCheckin": "Ritmo do dia", "periodPrev": "Período anterior", "periodNext": "Próximo período", "newEvent": "Novo evento", "openOne": "1 aberta", "checkinManhaTitle1": "Sua manhã", "checkinManhaBody1": "Começa por {practice}?", "checkinManhaTitle2": "Bom dia", "checkinManhaBody2": "{practice} está esperando por você.", "checkinManhaTitle3": "Manhã no Ritmo", "checkinManhaBody3": "{n} práticas para a manhã. A primeira: {practice}.", "checkinTardeTitle1": "Sua tarde", "checkinTardeBody1": "Ainda dá tempo: {practice}.", "checkinTardeTitle2": "Pausa da tarde", "checkinTardeBody2": "Que tal {practice} agora?", "checkinTardeTitle3": "Tarde no Ritmo", "checkinTardeBody3": "{n} práticas abertas nesta tarde.", "checkinNoiteTitle1": "Fechando o dia", "checkinNoiteBody1": "Falta {practice} para completar hoje.", "checkinNoiteTitle2": "Antes de dormir", "checkinNoiteBody2": "{practice} ainda cabe no seu dia.", "checkinNoiteTitle3": "Sua noite", "checkinNoiteBody3": "{n} práticas para fechar o dia. Uma já conta.", "checkinStreakBody": "Falta {practice} para manter a sequência.", "completeTitle": "Dia completo", "completeBody": "Todas as práticas de hoje feitas.", "away1Body": "{practice} é uma boa forma de retomar.", "away2Title": "Recomeçar é parte do hábito", "away3Title": "Sua semana, quando quiser", "away3Body": "O eutimea guarda tudo como você deixou.", "away4Title": "Vamos dar um tempo nos avisos", "away4Body": "Paramos de lembrar por enquanto. Quando voltar, tudo estará aqui."}"#.utf8)) as? [String: String]) ?? [:]

    /// A Thursday afternoon at 15:10, so periods, "agora" and the week have something to show.
    private static let now: Date = LocalDay.today.at(hour: 15, minute: 10)

    static func fixture() throws -> Snapshot {
        let today = LocalDay(now)
        let start = today.weekStart(1)
        func item(_ key: String, _ title: String, _ moment: String?, _ done: Bool, remind: String? = nil, date: LocalDay? = nil, time: String? = nil) -> [String: Any] {
            var line: [String: Any] = ["key": key, "title": title, "done": done, "itemId": String(key.split(separator: "#").first ?? "")]
            if let moment { line["moment"] = moment }
            if let remind { line["remind"] = remind }
            if let date { line["date"] = date.iso }
            if let time { line["time"] = time }
            return line
        }
        let days: [[String: Any]] = (0..<14).map { offset in
            let day = start.adding(offset)
            let past = day < today
            let isToday = day == today
            var items = [
                item("leitura#\(day.iso)", "Ler 10 páginas", "manha", past || isToday),
                item("agua#\(day.iso)", "Beber água ao acordar", "manha", past || isToday),
                item("caminhada#\(day.iso)", "Caminhar 20 minutos", "tarde", past && offset % 3 != 0, remind: "17:30"),
                item("alongar#\(day.iso)", "Alongar", "noite", past && offset % 2 == 0),
                item("diario#\(day.iso)", "Escrever três linhas no diário", "noite", past && offset != 1),
            ]
            if day.weekday0 == 0 || day.weekday0 == 6 { items.removeLast(2) }
            if offset == 2 { items = [] }
            return ["date": day.iso, "items": items]
        }
        let workoutEntries: [[String: Any]] = [
            ["id": "e1", "name": "Agachamento livre", "sets": 4, "load": 40, "unit": "kg", "reps": "10", "restSec": 90,
             "setKeys": ["w1", "w2", "w3", "w4"], "setsDone": [true, true, false, false]],
            ["id": "e2", "name": "Remada curvada", "sets": 3, "load": 25, "unit": "kg", "reps": "12", "restSec": 60,
             "setKeys": ["w5", "w6", "w7"], "setsDone": [false, false, false]],
        ]
        let json: [String: Any] = [
            "version": 2, "account": "preview", "updatedAt": 0, "day": today.iso, "weekStart": 1, "locale": "pt",
            "weekdays": ["D", "S", "T", "Q", "Q", "S", "S"],
            "theme": ["light": ["cats": ["#FF7A6A58", "#FF5E7D6A", "#FF4F6D8A", "#FF8A6A3F", "#FF7B5C8C", "#FF4E7E7A", "#FF8A5A62"]],
                      "dark": ["cats": ["#FFC9B8A3", "#FFA8C4AF", "#FF9FB8D1", "#FFD8B98A", "#FFC2A6D1", "#FF9CCDC7", "#FFD4A6AE"]],
                      "mode": "system", "rhythmLabel": "serif"],
            "labels": labels,
            "rhythm": ["sourceId": "ritmo", "title": "", "cat": 1, "hideProgress": false, "inToday": true,
                       "streak": ["current": 6, "best": 12], "days": days],
            "tasks": ["date": today.iso, "cat": 3, "items": [
                item("t1", "Pagar a conta de luz", nil, false, remind: "16:00", date: today),
                item("t2", "Responder o e-mail da escola", nil, false),
                item("t3", "Comprar presente da Lia", nil, true, date: today),
            ], "upcoming": [
                item("t4", "Levar o carro à revisão", nil, false, remind: "09:00", date: today.adding(1)),
                item("t5", "Renovar o passaporte", nil, false, date: today.adding(4)),
            ]],
            "events": [
                ["key": "ev1", "title": "Consulta com a dentista", "date": today.iso, "start": "16:30", "end": "17:15", "allDay": false, "done": false, "tone": "foco", "birthday": false],
                ["key": "ev2", "title": "Aniversário da Bia", "date": today.iso, "allDay": true, "done": false, "birthday": true],
                ["key": "ev3", "title": "Jantar com a família", "date": today.adding(1).iso, "start": "19:30", "end": "21:00", "allDay": false, "done": false],
                ["key": "ev4", "title": "Reunião do condomínio", "date": today.adding(3).iso, "start": "20:00", "allDay": false, "done": false, "tone": "leve"],
                ["key": "ev5", "title": "Feira", "date": today.adding(6).iso, "start": "08:00", "end": "10:00", "allDay": false, "done": false],
            ],
            "workout": ["sourceId": "treino", "title": "Treino A/B", "cat": 2, "mode": "sequence", "date": today.iso, "lastDate": today.adding(-2).iso,
                        "sessions": [["key": "sA", "title": "Inferiores", "letter": "A", "done": false, "focus": "Pernas",
                                      "exercises": ["Agachamento", "Remada", "Prancha"], "entries": workoutEntries]]],
            "shopping": ["sourceId": "mercado", "title": "Mercado da semana", "cat": 4, "currency": "BRL", "items": [
                ["key": "m1", "title": "Arroz integral", "qty": 1, "price": 8.9, "done": true],
                ["key": "m2", "title": "Banana", "qty": 6, "price": 0.75, "done": false],
                ["key": "m3", "title": "Café", "qty": 2, "price": 18.5, "done": false],
                ["key": "m4", "title": "Iogurte natural", "qty": 4, "price": 3.2, "done": false],
                ["key": "m5", "title": "Pão de forma", "qty": 1, "price": 9.9, "done": false],
            ]],
            "picker": ["title": "Coisas boas", "items": [["id": "p1", "title": "Ligar para a avó"], ["id": "p2", "title": "Arrumar a mesa"]]],
            "notify": ["rhythm": true, "tasks": true, "summary": "08:00", "away": true],
        ]
        return try Snapshot.parse(json)
    }

    private struct Size {
        let name: String
        let family: WidgetFamily
        let size: CGSize
    }

    // iPhone 16 Pro sizes.
    private static let small = Size(name: "small", family: .systemSmall, size: CGSize(width: 170, height: 170))
    private static let medium = Size(name: "medium", family: .systemMedium, size: CGSize(width: 364, height: 170))
    private static let large = Size(name: "large", family: .systemLarge, size: CGSize(width: 364, height: 382))
    private static let lockRect = Size(name: "lock-rect", family: .accessoryRectangular, size: CGSize(width: 172, height: 76))
    private static let lockCircle = Size(name: "lock-circle", family: .accessoryCircular, size: CGSize(width: 76, height: 76))
    private static let lockInline = Size(name: "lock-inline", family: .accessoryInline, size: CGSize(width: 260, height: 26))

    @MainActor
    func testRenderEveryWidget() throws {
        let snapshot = try Self.fixture()
        let out = URL(fileURLWithPath: ProcessInfo.processInfo.environment["PREVIEW_DIR"] ?? NSTemporaryDirectory(), isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let all: [(String, [Size], (EutimeaEntry) -> AnyView)] = [
            ("rhythm", [Self.small, Self.medium, Self.large], { AnyView(RhythmWidgetView(entry: $0)) }),
            ("today", [Self.small, Self.medium, Self.large], { AnyView(TodayWidgetView(entry: $0)) }),
            ("week", [Self.small, Self.medium, Self.large], { AnyView(WeekWidgetView(entry: $0)) }),
            ("tasks", [Self.small, Self.medium, Self.large], { AnyView(TasksWidgetView(entry: $0)) }),
            ("calendar", [Self.small, Self.medium, Self.large], { AnyView(CalendarWidgetView(entry: $0)) }),
            ("agenda-week", [Self.medium, Self.large], { AnyView(AgendaWeekView(entry: $0)) }),
            ("workout", [Self.small, Self.medium, Self.large], { AnyView(WorkoutWidgetView(entry: $0)) }),
            ("workout-run", [Self.small, Self.medium], { AnyView(WorkoutRunView(entry: $0)) }),
            ("shopping", [Self.small, Self.medium, Self.large], { AnyView(ShoppingWidgetView(entry: $0)) }),
            ("now", [Self.small, Self.medium], { AnyView(NowWidgetView(entry: $0)) }),
            ("discreet", [Self.lockRect, Self.lockCircle, Self.lockInline], { AnyView(DiscreetView(entry: $0)) }),
            ("signed-out", [Self.small, Self.medium], { AnyView(RhythmWidgetView(entry: $0)) }),
        ]
        for scheme in [ColorScheme.light, .dark] {
            for (name, sizes, make) in all {
                let row = HStack(alignment: .top, spacing: 24) {
                    ForEach(Array(sizes.enumerated()), id: \.offset) { _, size in
                        let entry = EutimeaEntry(date: Self.now, snapshot: name == "signed-out" ? nil : snapshot, picks: WidgetPicks(), size: size.size)
                        let lock = size.family == .accessoryRectangular || size.family == .accessoryCircular || size.family == .accessoryInline
                        make(entry)
                            .environment(\.previewFamily, size.family)
                            .padding(lock ? 0 : 16)
                            .frame(width: size.size.width, height: size.size.height)
                            .background(lock ? Color.black.opacity(0.85) : Color(uiColor: .systemBackground))
                            .foregroundStyle(lock ? Color.white : Color.primary)
                            .clipShape(RoundedRectangle(cornerRadius: lock ? 12 : 22, style: .continuous))
                    }
                }
                .padding(24)
                .background(scheme == .dark ? Color(white: 0.12) : Color(white: 0.86))
                .environment(\.colorScheme, scheme)
                let renderer = ImageRenderer(content: row)
                renderer.scale = 2
                let data = try XCTUnwrap(renderer.uiImage?.pngData(), "\(name) did not render")
                try data.write(to: out.appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
            }
        }
    }

    /// The workout Live Activity: the Lock Screen card, then the island expanded, compact and minimal.
    @MainActor
    func testRenderLiveActivity() throws {
        let snapshot = try Self.fixture()
        let out = URL(fileURLWithPath: ProcessInfo.processInfo.environment["PREVIEW_DIR"] ?? NSTemporaryDirectory(), isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let run = try XCTUnwrap(WorkoutRun.of(snapshot, today: LocalDay(Self.now)), "the fixture has a workout in progress")
        let attributes = WorkoutActivityAttributes(run)
        let next = WorkoutActivityAttributes.ContentState(run, snapshot, previous: nil, now: Self.now)
        var resting = next
        // The real clock: the countdown is drawn against it.
        resting.restStart = Date()
        resting.restEnd = Date().addingTimeInterval(72)
        var finished = next
        finished.finished = true
        finished.setKey = nil
        let states = [next, resting, finished]

        for scheme in [ColorScheme.light, .dark] {
            let cards = VStack(alignment: .leading, spacing: 20) {
                ForEach(Array(states.enumerated()), id: \.offset) { _, state in
                    WorkoutLockView(attributes: attributes, state: state, stale: false)
                        .frame(width: 360, alignment: .leading)
                        .background(Color(uiColor: .systemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                }
            }
            .padding(24)
            .background(scheme == .dark ? Color(white: 0.12) : Color(white: 0.86))
            .environment(\.colorScheme, scheme)
            try write(cards, out.appendingPathComponent("live-lock-\(scheme == .dark ? "dark" : "light").png"))
        }

        let islands = VStack(alignment: .leading, spacing: 20) {
            ForEach(Array(states.enumerated()), id: \.offset) { _, state in
                let island = WorkoutIsland(attributes: attributes, state: state, stale: false)
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top) {
                        island.leading.frame(width: 76, alignment: .leading)
                        Spacer()
                        island.trailing.frame(width: 76, alignment: .trailing)
                    }
                    .frame(height: 34, alignment: .top)
                    island.center.frame(maxWidth: .infinity)
                    island.bottom
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
                .frame(width: 371)
                .background(RoundedRectangle(cornerRadius: 44, style: .continuous).fill(Color.black))
                HStack(spacing: 16) {
                    HStack(spacing: 0) {
                        island.compactLeading
                        Spacer()
                        island.compactTrailing
                    }
                    .padding(.horizontal, 12)
                    .frame(width: 250, height: 37)
                    .background(Capsule().fill(Color.black))
                    island.minimal
                        .frame(width: 37, height: 37)
                        .background(Circle().fill(Color.black))
                }
            }
        }
        .padding(24)
        .background(Color(white: 0.86))
        .environment(\.colorScheme, .dark)
        try write(islands, out.appendingPathComponent("live-island.png"))
    }

    @MainActor
    private func write<V: View>(_ view: V, _ url: URL) throws {
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        let data = try XCTUnwrap(renderer.uiImage?.pngData(), "\(url.lastPathComponent) did not render")
        try data.write(to: url)
    }
}
