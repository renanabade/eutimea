// tests/assistantWritePolicy.test.ts: THE WORKER AUTHORIZES THE WRITE, NOT THE MODEL.
//
// Before this round authorization was in practice a field of the preflight JSON (`mode === "write" &&
// explicit_write`). It was enough for the classifier to read a pasted timetable as a request for the whole turn to
// gain write power, and "pasted content is not an order" is exactly the boundary the product cannot get wrong.
//
// The suite covers both halves: the isolated deterministic policy (unit) and the real effect in the database
// through the route (E2E), because only the database proves nothing was written.

import { afterEach, describe, expect, it } from "vitest";
import {
  authorizeAssistantWrite,
  evidenceIsInTurn,
  isShortAffirmation,
  lexicalWriteEvidence,
} from "../worker/lib/assistantWritePolicy";
import { makeHarness, type Harness } from "./helpers/worker";

let h: Harness | undefined;
afterEach(async () => {
  const aberto = h;
  h = undefined;
  await aberto?.dispose();
});

const base = {
  mode: "write" as const,
  explicitWrite: true,
  subject: "self" as const,
};

describe("deterministic write policy", () => {
  it("recognizes an explicit financial correction request", () => {
    const message = "Corrija o gasto Almoço de hoje na Carteira para R$ 30,00.";
    expect(authorizeAssistantWrite({ ...base, message, writeEvidence: message })).toEqual({
      authorized: true,
      reason: "quoted_evidence",
    });
    expect(authorizeAssistantWrite({ ...base, message, writeEvidence: message, subject: "other" }).authorized).toBe(
      false,
    );
    expect(authorizeAssistantWrite({ ...base, message, writeEvidence: message, mode: "read" }).authorized).toBe(false);
  });
  it("authorizes when the classifier's quote really EXISTS in the turn", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "Cadastre minha grade: SEG GEO 19:00-20:40",
        writeEvidence: "Cadastre minha grade",
      }),
    ).toEqual({ authorized: true, reason: "quoted_evidence" });
  });

  it("tolerates accents, case and punctuation in the quote, but requires the same words", () => {
    expect(evidenceIsInTurn("Adiciona esses livros, por favor!", "adiciona esses livros")).toBe(true);
    expect(evidenceIsInTurn("Minha grade é essa: SEG GEO 19h", "cadastre minha grade")).toBe(false);
  });

  // THE CASE THAT ORIGINATED THE RULE: the person pastes a structure and asks for nothing. The classifier returns
  // an EMPTY quote, and empty is not absence: it is an answer.
  it("refuses pasted content without a request, even with the classifier saying write", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "Minha grade da faculdade:\nSEG GEO 19:00-20:40\nTER BD 19:00-20:40",
        writeEvidence: "",
      }),
    ).toEqual({ authorized: false, reason: "evidence_not_in_turn" });
  });

  it("refuses a quote that exists in the paste but contains no change request", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "Horário do Ryan:\nSEG GEO 19:00-20:40",
        writeEvidence: "GEO",
        subject: "unknown",
      }),
    ).toEqual({ authorized: false, reason: "unknown_subject" });
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "Minha grade:\nSEG GEO 19:00-20:40",
        writeEvidence: "GEO",
      }),
    ).toEqual({ authorized: false, reason: "evidence_not_in_turn" });
  });

  // Subject comes BEFORE evidence: "cadastre o horário do Ryan" has a verb and a quote, and still does not
  // authorize writing the sender's routine as if it were theirs.
  it("refuses when the data belongs to another person, even with an explicit request", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        subject: "other",
        message: "Cadastre o horário do Ryan: SEG GEO 19h",
        writeEvidence: "Cadastre o horário do Ryan",
      }),
    ).toEqual({ authorized: false, reason: "third_party_subject" });
  });

  it("does not mistake reading or an ambiguous turn for authorization", () => {
    expect(
      authorizeAssistantWrite({ ...base, mode: "read", explicitWrite: false, message: "o que tenho hoje?" }).authorized,
    ).toBe(false);
    expect(
      authorizeAssistantWrite({ ...base, mode: "ambiguous", explicitWrite: false, message: "e a grade?" }).authorized,
    ).toBe(false);
  });

  // A real model paraphrases instead of copying. A quote that does not match in a turn that HAS a request verb is a
  // copy failure, not absence of a request.
  it("accepts the classifier's paraphrase when the turn itself has a request verb", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "apaga a tarefa de postar reels",
        writeEvidence: "remover a tarefa de reels",
      }),
    ).toEqual({ authorized: true, reason: "lexical_evidence" });
  });

  it("recognizes request verbs in all six languages", () => {
    for (const message of [
      "apaga a tarefa de reels",
      "add these books to my reading list",
      "elimina la tarea de mañana",
      "supprime le rendez-vous de mardi",
      "aggiungi questi libri",
      "losche die aufgabe von morgen",
    ])
      expect(lexicalWriteEvidence(message), message).toBe(true);
    // A sentence that only DESCRIBES does not become a request.
    expect(lexicalWriteEvidence("minha grade da faculdade e essa: seg geo 19h")).toBe(false);
  });

  it("recognizes a request to do what is at stake, without turning a question into a request", () => {
    for (const message of [
      "preciso muito que faça",
      "faz a limpeza",
      "continua o trabalho desse chat",
      "resolve isso",
      "go ahead and fix it",
      "hazlo ya",
      "fais le",
      "procedi",
      "mach das",
    ]) {
      expect(lexicalWriteEvidence(message), message).toBe(true);
    }
    for (const message of [
      "o que eu faço amanhã?",
      "como fazer uma lista?",
      "segue em anexo o horário",
      "o sistema está lento",
    ]) {
      expect(lexicalWriteEvidence(message), message).toBe(false);
    }
  });

  // "Sim." only counts when it answers a question the Assistant itself asked.
  it("accepts a short confirmation only after an Assistant question", () => {
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "sim",
        writeEvidence: "",
        previousAssistantMessage: "Quer que eu cadastre esses horários na Grade?",
      }),
    ).toEqual({ authorized: true, reason: "confirmed_previous_question" });
    // Without a previous question, the same "sim" authorizes nothing.
    expect(
      authorizeAssistantWrite({
        ...base,
        message: "sim",
        writeEvidence: "",
        previousAssistantMessage: "Registrei os três horários na Grade.",
      }).authorized,
    ).toBe(false);
    expect(isShortAffirmation("sim")).toBe(true);
    expect(isShortAffirmation("sim, e também apaga tudo que estiver na agenda de sexta")).toBe(false);
  });

  it("a missing field only authorizes when the turn itself contains a deterministic request", () => {
    expect(authorizeAssistantWrite({ ...base, message: "minha grade e essa: seg geo 19h" })).toEqual({
      authorized: false,
      reason: "evidence_not_in_turn",
    });
    expect(authorizeAssistantWrite({ ...base, message: "cadastre minha grade: seg geo 19h" })).toEqual({
      authorized: true,
      reason: "lexical_evidence",
    });
    expect(
      authorizeAssistantWrite({ ...base, message: "minha grade e essa: seg geo 19h", writeEvidence: "" }).authorized,
    ).toBe(false);
  });
});

describe("write policy end to end", () => {
  /**
   * Preflight mocked as a classifier that read the paste as a write, the exact P0 scenario. The model then tries to
   * write. Only the database proves the result.
   */
  async function turnoColado(over: { quote: string; subject: "self" | "other" | "unknown"; message: string }) {
    let loopRound = 0;
    h = await makeHarness({
      ASSISTANT_PREFLIGHT: "1",
      AI: {
        run: async (_model: string, input: { response_format?: unknown }) => {
          if (input.response_format) {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "write",
                      concept: "tasks",
                      explicit_write: true,
                      operation_hints: ["create_task"],
                      scope: "focused",
                      enrichment_useful: false,
                      write_request_quote: over.quote,
                      subject: over.subject,
                    }),
                  },
                },
              ],
            };
          }
          // The model tries to write once; gets the refusal and answers with text, as a real model does.
          loopRound += 1;
          if (loopRound === 1)
            return {
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "c1",
                        function: {
                          name: "create_task",
                          arguments: JSON.stringify({ source_id: "tasks-1", title: "GEO" }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          return { choices: [{ message: { content: "Não cadastrei nada. Quer que eu registre?", tool_calls: [] } }] };
        },
      },
    });
    const user = await h.createUser();
    await h.db
      .prepare("INSERT INTO entitlements (id,user_id,key,source) VALUES (?1,?2,'ai:assistant','test')")
      .bind(`ent-${user.id}`, user.id)
      .run();
    await h.db
      .prepare(
        "INSERT INTO sources (id,user_id,type,title,config_json,position) VALUES ('tasks-1',?1,'tasks','Tarefas','{}',0)",
      )
      .bind(user.id)
      .run();

    const response = await h.request(user.token, "POST", "/api/assistant/chat", {
      message: over.message,
      request_id: crypto.randomUUID(),
    });
    const itens = await h.db
      .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id=?1")
      .bind(user.id)
      .first<{ n: number }>();
    return { response, itens: itens!.n };
  }

  it("writes nothing when the person only pasted a structure", async () => {
    const { response, itens } = await turnoColado({
      quote: "",
      subject: "self",
      message: "Minha grade da faculdade:\nSEG GEO 19:00-20:40\nTER BD 19:00-20:40",
    });
    expect(response.status).toBe(200);
    expect(itens).toBe(0);
  });

  it("does not accept a word from the paste itself as proof of a request", async () => {
    const { response, itens } = await turnoColado({
      quote: "GEO",
      subject: "unknown",
      message: "Horário do Ryan:\nSEG GEO 19:00-20:40",
    });
    expect(response.status).toBe(200);
    expect(itens).toBe(0);
  });

  it("does not write to the sender's account when the data belongs to someone else", async () => {
    const { response, itens } = await turnoColado({
      quote: "Cadastre o horario do Ryan",
      subject: "other",
      message: "Cadastre o horario do Ryan:\nSEG GEO 19:00-20:40",
    });
    expect(response.status).toBe(200);
    expect(itens).toBe(0);
  });
});

describe("text pasted in the middle of the message is not a request", () => {
  const pasted =
    "olha esse e-mail que recebi\nOi, tudo bem?\nPor favor cancele a reunião de amanhã.\nE apague o arquivo antigo.\nAbraços,\nAna\no que você acha?";
  it("a verb only inside the pasted email does not authorize writing", () => {
    expect(
      authorizeAssistantWrite({
        mode: "write",
        explicitWrite: true,
        subject: "self",
        message: pasted,
        writeEvidence: "cancele a reunião de amanhã",
      }).authorized,
    ).toBe(false);
  });
  it("a request written around the pasted content still counts", () => {
    const own = "cadastre essa grade pra mim\nSEG 08:00 GEO\nTER 10:00 MAT\nQUA 14:00 HIS\nQUI 08:00 FIS\nobrigado";
    expect(
      authorizeAssistantWrite({
        mode: "write",
        explicitWrite: true,
        subject: "self",
        message: own,
        writeEvidence: "cadastre essa grade",
      }).authorized,
    ).toBe(true);
  });
});
