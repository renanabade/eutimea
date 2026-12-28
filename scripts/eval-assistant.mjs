// Uses the same authenticated endpoints and durable execution path as the UI.
// Only synthetic data belongs in these evaluations. This does not use a fake model.
const base = process.env.EUTIMEA_EVAL_URL ?? "http://localhost:8787";
const cookie = process.env.EUTIMEA_EVAL_COOKIE;
if (!cookie) {
  console.error("Set EUTIMEA_EVAL_COOKIE for a synthetic test account.");
  process.exit(1);
}
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) {
  console.error("Use the local database with worker:dev:ai.");
  process.exit(1);
}
async function request(path, body) {
  const response = await fetch(base + "/api/assistant" + path, {
    method: body ? "POST" : "GET",
    headers: { cookie, origin: base, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}
const cases = [
  [
    "studies",
    "Organize um projeto sintético de estudos para um vestibular em 2028. Tenho 3 horas de segunda a sábado, quero leitura, revisões D+1, D+7 e D+30 e registro de simulados. Pesquise em fontes oficiais as informações que precisarem de atualização. Preserve cada fase no histórico.",
  ],
  [
    "travel",
    "Organize uma viagem sintética de cinco dias a Lisboa em outubro de 2027. Ainda não comprei passagens. Organize pesquisa, pendências, orçamento e documentos, sem criar compromissos com horários inventados.",
  ],
  [
    "work",
    "Organize o lançamento sintético de um projeto de trabalho em três fases nos próximos dois meses. Preciso acompanhar pendências, decisões e leituras, preservando o histórico de fases concluídas.",
  ],
  [
    "home",
    "Organize um projeto sintético de reforma doméstica: pesquisar fornecedores, comparar orçamento e planejar compras. Tenho os sábados disponíveis. Não contrate nem compartilhe dados externamente.",
  ],
];
const requestedCases = new Set(
  (process.env.EUTIMEA_EVAL_CASES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const selectedCases = requestedCases.size ? cases.filter(([name]) => requestedCases.has(name)) : cases;
if (!selectedCases.length) {
  console.error("EUTIMEA_EVAL_CASES did not match a known case.");
  process.exit(1);
}
let failures = 0;
for (const [name, message] of selectedCases) {
  const started = Date.now();
  const { conversation } = await request("/conversations", {});
  let { run } = await request("/runs", {
    conversation_id: conversation.id,
    request_id: crypto.randomUUID(),
    message,
    authorization: "organize",
    locale: "pt-BR",
    viewer_tz: "America/Sao_Paulo",
  });
  while (["running", "queued"].includes(run.status) && Date.now() - started < 600000) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    ({ run } = await request("/runs/" + run.id));
  }
  const result = {
    case: name,
    status: run.status,
    steps: run.steps.length,
    remaining: run.steps.filter((x) => x.status !== "done").length,
    effects: run.effects.length,
    readPages: run.evidence.filter((x) => x.kind === "page").length,
    elapsedMs: Date.now() - started,
    pauseReason: run.pause_reason,
  };
  console.log(JSON.stringify(result));
  if (run.status !== "completed" || !run.effects.length || run.pending.length) failures++;
  if (run.pause_reason?.startsWith("budget_")) break;
}
// Structural checks alone do not establish planning quality. Review organization and facts
// in the synthetic account before rollout; no private prompts or responses are printed here.
process.exitCode = failures ? 1 : 0;
