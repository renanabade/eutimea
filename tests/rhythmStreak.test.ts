// tests/rhythmStreak.test.ts — A SEQUÊNCIA DO RITMO, regra por regra.
//
// Este produto passou a vida inteira sem streak de propósito. A decisão de 2026-09-03 admite um —
// e a diferença entre "informação" e "cobrança" não está na copy, está nestas regras. Por isso
// cada uma tem caso próprio aqui, principalmente as três que impedem o app de culpar alguém:
//
//   • dia sem item programado é NEUTRO (atravessa, não quebra);
//   • HOJE em aberto não quebra;
//   • item novo NÃO cobra os dias em que ele não existia.
//
// Se qualquer uma dessas cair, o streak vira o que a casa recusa há um ano.

import { describe, expect, it } from "vitest";
import { computeRhythmStreak, rhythmDayProgress, type RhythmStreakSlot } from "@shared/rhythmStreak";
import { sourceKey } from "@shared/keys";
import { weekOccurrenceKey, fromIso, isoDate } from "@shared/occurrence";

const FONTE = "src-ritmo";

/** A chave que o motor gravaria se a pessoa marcasse `itemId` no dia `iso`. */
function marca(iso: string, itemId: string): string {
  const d = fromIso(iso);
  return sourceKey(FONTE, weekOccurrenceKey(d, d.getDay()), itemId);
}

/** Marca vários itens em vários dias de uma vez. */
function marcas(pares: Array<[string, string[]]>): Set<string> {
  const s = new Set<string>();
  for (const [iso, ids] of pares) for (const id of ids) s.add(marca(iso, id));
  return s;
}

function dias(base: string, n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = fromIso(base);
    d.setDate(d.getDate() - i);
    out.push(isoDate(d));
  }
  return out;
}

const todoDia = (id: string, since?: string): RhythmStreakSlot => ({ itemId: id, dow: undefined, since });

const calcular = (slots: RhythmStreakSlot[], doneKeys: Set<string>, today: string, windowDays = 30) =>
  computeRhythmStreak({ sourceId: FONTE, slots, doneKeys, today, windowDays });

describe("sequência do Ritmo · o que conta", () => {
  const HOJE = "2026-09-03"; // quinta-feira

  it("dia completo conta; a sequência é a corrida de dias completos até hoje", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const cinco = dias(HOJE, 5);
    const done = marcas(cinco.map((d) => [d, ["a", "b"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(5);
    expect(r.best).toBe(5);
    expect(r.today).toEqual({ programmed: 2, done: 2 });
  });

  it("dia PARCIAL não conta e quebra a sequência (a regra escolhida foi 'todos os itens')", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const [d1, d2, d3] = dias(HOJE, 3);
    const done = marcas([
      [d1!, ["a", "b"]],
      [d2!, ["a"]], // parcial: só metade
      [d3!, ["a", "b"]],
    ]);
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(1); // só hoje; o parcial de ontem cortou
    expect(r.best).toBe(1);
  });

  it("dia SEM item programado é neutro: atravessa a sequência sem quebrar", () => {
    // "a" só cai em quinta (4) e sexta (5). Sábado e domingo não têm nada programado.
    const slots: RhythmStreakSlot[] = [{ itemId: "a", dow: [4, 5] }];
    // sex 28/08, qui 03/09 — entre elas, dias sem nada programado
    const done = marcas([
      ["2026-08-27", ["a"]],
      ["2026-08-28", ["a"]],
      ["2026-09-03", ["a"]],
    ]);
    const r = calcular(slots, done, "2026-09-03");
    // 27/08 (qui), 28/08 (sex) e 03/09 (qui) contam; os dias no meio são neutros e não cortam.
    // 03/09 e 04/09... o que importa: a sequência não zerou no fim de semana.
    expect(r.current).toBeGreaterThanOrEqual(3);
  });

  it("semana inteira sem NADA programado não conta nem quebra", () => {
    const slots: RhythmStreakSlot[] = [{ itemId: "a", dow: [1] }]; // só segunda
    const r = calcular(slots, new Set(), "2026-09-03", 5); // janela de 5 dias, nenhuma segunda dentro
    expect(r.current).toBe(0);
    expect(r.best).toBe(0);
    expect(r.today).toEqual({ programmed: 0, done: 0 });
  });
});

describe("sequência do Ritmo · o que NÃO pode virar cobrança", () => {
  const HOJE = "2026-09-03";

  it("HOJE em aberto não quebra: a sequência de ontem continua valendo", () => {
    const slots = [todoDia("a")];
    const done = marcas(
      dias(HOJE, 4)
        .slice(0, 3)
        .map((d) => [d, ["a"]] as [string, string[]]),
    );
    const r = calcular(slots, done, HOJE);
    expect(r.current).toBe(3); // os 3 dias anteriores; hoje ainda não fechou
    expect(r.today).toEqual({ programmed: 1, done: 0 });
  });

  it("hoje fecha e a sequência ganha +1 — sem nada mais mudar", () => {
    const slots = [todoDia("a")];
    const quatro = dias(HOJE, 4);
    const r = calcular(slots, marcas(quatro.map((d) => [d, ["a"]] as [string, string[]])), HOJE);
    expect(r.current).toBe(4);
  });

  it("item NOVO não cobra os dias em que ele não existia", () => {
    // "antigo" existe há muito e foi feito todo dia; "novo" nasceu HOJE.
    const dez = dias(HOJE, 10);
    const slots = [todoDia("antigo"), todoDia("novo", HOJE)];
    const done = marcas([...dez.map((d) => [d, ["antigo"]] as [string, string[]]), [HOJE, ["novo"]]]);
    const r = calcular(slots, done, HOJE);
    expect(r.current, "adicionar um hábito hoje não pode matar a sequência").toBe(10);
  });

  it("sem o `since`, o mesmo item novo destruiria a sequência — é isto que a regra evita", () => {
    const dez = dias(HOJE, 10);
    const semSince = [todoDia("antigo"), todoDia("novo")]; // novo sem data de nascimento
    const done = marcas([...dez.map((d) => [d, ["antigo"]] as [string, string[]]), [HOJE, ["novo"]]]);
    expect(calcular(semSince, done, HOJE).current).toBe(1); // só hoje sobrevive
  });
});

describe("sequência do Ritmo · melhor sequência e janela", () => {
  const HOJE = "2026-09-03";

  it("a melhor sequência lembra um pico que já passou, mesmo com a atual zerada", () => {
    const slots = [todoDia("a")];
    const vinte = dias(HOJE, 20);
    // 6 dias completos lá atrás, uma falha, e depois nada
    const done = marcas(vinte.slice(0, 6).map((d) => [d, ["a"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE);
    expect(r.best).toBe(6);
    expect(r.current).toBe(0);
  });

  it("a janela limita a varredura — sequência mais velha que ela aparece truncada", () => {
    const slots = [todoDia("a")];
    const cem = dias(HOJE, 100);
    const done = marcas(cem.map((d) => [d, ["a"]] as [string, string[]]));
    expect(calcular(slots, done, HOJE, 7).current).toBe(7);
  });

  it("conta antiga com histórico: reconstrói o passado só das chaves, sem tabela nova", () => {
    const slots = [todoDia("a"), todoDia("b")];
    const trinta = dias(HOJE, 30);
    const done = marcas(trinta.map((d) => [d, ["a", "b"]] as [string, string[]]));
    const r = calcular(slots, done, HOJE, 30);
    expect(r.current).toBe(30);
    expect(r.best).toBe(30);
  });
});

describe("sequência do Ritmo · determinismo e fuso", () => {
  it("o mesmo input dá o mesmo resultado — o cálculo não olha o relógio", () => {
    const slots = [todoDia("a")];
    const done = marcas(dias("2026-09-03", 3).map((d) => [d, ["a"]] as [string, string[]]));
    const um = calcular(slots, done, "2026-09-03");
    const dois = calcular(slots, done, "2026-09-03");
    expect(um).toEqual(dois);
  });

  it("quem diz que dia é hoje é o CHAMADOR: virar o dia muda o resultado, e só isso", () => {
    const slots = [todoDia("a")];
    // marcado até 02/09. Em 02/09 a sequência conta o próprio dia; em 03/09 ela segue valendo
    // (hoje em aberto não quebra) e continua 2 — o dia novo ainda não fechou.
    const done = marcas([
      ["2026-09-01", ["a"]],
      ["2026-09-02", ["a"]],
    ]);
    expect(calcular(slots, done, "2026-09-02").current).toBe(2);
    expect(calcular(slots, done, "2026-09-03").current).toBe(2);
    // e no dia seguinte sem marcar nada, aí sim a sequência caiu
    expect(calcular(slots, done, "2026-09-04").current).toBe(0);
  });
});

describe("semana do Ritmo", () => {
  it("separa descanso, futuro, conclusão e progresso parcial sem chamar futuro de falha", () => {
    const slots: RhythmStreakSlot[] = [
      { itemId: "a", dow: [1] },
      { itemId: "b", dow: [1] },
    ];
    const done = marcas([["2026-09-14", ["a"]]]);
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-13", "2026-09-15").state).toBe("rest");
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-14", "2026-09-15")).toMatchObject({
      state: "partial",
      programmed: 2,
      done: 1,
    });
    expect(rhythmDayProgress(FONTE, slots, done, "2026-09-16", "2026-09-15").state).toBe("future");
  });
});
