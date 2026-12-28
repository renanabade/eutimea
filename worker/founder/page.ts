// worker/founder/page.ts — HTML das páginas do Lote Fundador, montado no Worker.
// Fora da SPA de propósito: preço, Pix e checkout não entram no bundle dos apps nativos.
// Texto da oferta é literal (aprovado). Todo valor interpolado passa por `esc`.

import qrcode from "qrcode-generator";
import type { FounderClosed } from "../../shared/founder";
import type { FounderPix } from "./brcode";

export type PageLang = "pt" | "en";

export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** QR em SVG desenhado a partir da matriz (um único path, sem script nem estilo embutido). */
export function qrSvg(payload: string, label: string): string {
  const qr = qrcode(0, "M");
  qr.addData(payload);
  qr.make();
  const size = qr.getModuleCount();
  const margin = 4;
  let d = "";
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) if (qr.isDark(row, col)) d += `M${col + margin},${row + margin}h1v1h-1z`;
  }
  const full = size + margin * 2;
  return `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const STYLE = `
@font-face{font-family:"Instrument Sans";font-style:normal;font-weight:400 700;font-display:swap;src:url("/fonts/instrument-sans-v4-wght-latin.woff2") format("woff2")}
@font-face{font-family:"Instrument Sans";font-style:normal;font-weight:400 700;font-display:swap;src:url("/fonts/instrument-sans-v4-wght-latin-ext.woff2") format("woff2");unicode-range:U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF}
@font-face{font-family:"Literata";font-style:normal;font-weight:400 700;font-display:swap;src:url("/fonts/literata-v40-wght-latin.woff2") format("woff2")}
:root{color-scheme:light dark;--bg:#F4F5F6;--card:#FFFFFF;--ink:#181B1F;--ink-2:#4A5058;--line:#DADDE1;--accent:#0F8F7E;--accent-ink:#FFFFFF;--accent-soft:#E3F3F0;--warn:#8A4A12;--warn-bg:#FBEBDD;--err:#A3261B;--err-bg:#FBE4E1}
@media (prefers-color-scheme:dark){:root{--bg:#131518;--card:#1B1E22;--ink:#ECEFF3;--ink-2:#A9B0B9;--line:#2E3338;--accent:#4FD1C1;--accent-ink:#0B1A18;--accent-soft:#16302D;--warn:#F2B98A;--warn-bg:#3A2616;--err:#F4A39A;--err-bg:#3A1A17}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:400 1rem/1.55 "Instrument Sans",system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.25rem 1rem 3rem}
.brand{display:inline-block;margin:0 0 1.5rem;font-weight:700;font-size:1.25rem;color:var(--ink);text-decoration:none;letter-spacing:-.02em}
h1{font-family:"Literata",Georgia,serif;font-size:clamp(1.6rem,6vw,2.3rem);line-height:1.15;margin:0 0 .6rem;letter-spacing:-.01em}
h2{font-size:1.15rem;line-height:1.3;margin:2rem 0 .75rem}
h3{font-size:1.05rem;line-height:1.3;margin:0 0 .5rem}
p{margin:0 0 .9rem}
.lead{font-size:1.12rem;color:var(--ink)}
.muted{color:var(--ink-2)}
ul,ol{margin:0 0 1rem;padding-left:1.25rem}
li{margin:.35rem 0}
a{color:var(--accent)}
.notice{padding:.7rem .9rem;border-radius:10px;background:var(--warn-bg);color:var(--warn);margin:0 0 1.25rem;font-weight:600}
.error{padding:.7rem .9rem;border-radius:10px;background:var(--err-bg);color:var(--err);margin:0 0 1rem}
.option{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.1rem;margin:0 0 1rem}
.option.featured{border:2px solid var(--accent);box-shadow:0 1px 0 var(--line)}
.tag{display:inline-block;margin:.35rem 0 0;padding:.2rem .55rem;border-radius:999px;background:var(--accent-soft);color:var(--ink);font-size:.85rem;font-weight:600}
.qr{display:block;width:min(15rem,100%);height:auto;margin:.5rem auto 1rem;border-radius:8px}
textarea,input{width:100%;font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:.65rem .75rem}
textarea{resize:none;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.82rem;line-height:1.4;word-break:break-all}
textarea:focus,input:focus{outline:2px solid var(--accent);outline-offset:1px}
label{display:block;font-weight:600;margin:.9rem 0 .35rem}
.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;margin:.9rem 0 0;padding:.7rem 1rem;border:0;border-radius:12px;background:var(--accent);color:var(--accent-ink);font-family:inherit;font-size:1rem;font-weight:600;line-height:1.25;text-align:center;text-decoration:none;cursor:pointer}
.btn:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
.btn.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}
.copy{margin-top:.5rem}
.form-intro{margin-top:1.1rem}
.alt{margin:1.25rem 0 0;padding:1rem 0 0;border-top:1px solid var(--line)}
.alt-title{font-weight:600;margin:0}
.alt-holder{margin:.75rem 0 0;color:var(--ink-2)}
#pix-key{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9rem}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.faq dt{font-weight:600;margin:1rem 0 .25rem}
.faq dd{margin:0;color:var(--ink-2)}
footer{margin-top:2.5rem;font-size:.9rem;color:var(--ink-2)}
`;

function layout(
  lang: PageLang,
  title: string,
  body: string,
  opts: { preview?: boolean; script?: boolean } = {},
): string {
  const preview = opts.preview
    ? `<p class="notice" role="status">${lang === "pt" ? "Prévia: esta página ainda não está no ar." : "Preview: this page isn't live yet."}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="${lang === "pt" ? "pt-BR" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon-v3.svg" type="image/svg+xml">
<style>${STYLE}</style>
</head>
<body>
<main>
<a class="brand" href="/">eutimea</a>
${preview}${body}
</main>
${opts.script ? '<script src="/fundador/copiar.js" defer></script>' : ""}
</body>
</html>`;
}

const TITLE: Record<PageLang, string> = {
  pt: "eutimea Vitalício — Lote Fundador 2027",
  en: "eutimea Lifetime — 2027 Founder Batch",
};

export interface OfferData {
  lang: PageLang;
  preview: boolean;
  supportEmail: string;
  pix: FounderPix | null;
  stripeUrl: string | null;
  formError?: string;
  values?: { account_email?: string; payer_info?: string };
}

function mail(email: string): string {
  return `<a href="mailto:${esc(email)}">${esc(email)}</a>`;
}

/** "a chave e-mail" quando a chave é um e-mail; senão "a chave Pix". */
function keyKind(key: string): string {
  return key.includes("@") ? "a chave e-mail" : "a chave Pix";
}

function pixForm(data: OfferData): string {
  const pix = data.pix;
  if (!pix) return "";
  const error = data.formError ? `<p class="error" role="alert">${esc(data.formError)}</p>` : "";
  return `<section class="option featured" aria-labelledby="opt-pix">
<h3 id="opt-pix">Opção 1 — Pix Direto <span class="tag">(Recomendado · Ativação mais rápida)</span></h3>
<p>Faça um Pix de R$ 79,00 para <strong>${esc(pix.holder)}</strong> usando o QR Code abaixo, ${keyKind(pix.key)} ${esc(pix.key)} ou o Pix Copia e Cola:</p>
${qrSvg(pix.payload, "QR Code do Pix de R$ 79,00")}
<label for="pix-code">Pix Copia e Cola</label>
<textarea id="pix-code" rows="6" readonly>${esc(pix.payload)}</textarea>
<button class="btn secondary copy" type="button" data-copy="pix-code" data-done="Copiado!" hidden>Copiar Pix Copia e Cola</button>
<div class="alt">
<p class="alt-title">Ou pague pela chave no app do seu banco:</p>
<label for="pix-key">Chave Pix${pix.key.includes("@") ? " (e-mail)" : ""}</label>
<input id="pix-key" type="text" readonly value="${esc(pix.key)}">
<button class="btn secondary copy" type="button" data-copy="pix-key" data-done="Chave copiada!" hidden>Copiar chave Pix</button>
<p class="alt-holder">Titular: <strong>${esc(pix.holder)}</strong> · Valor: R$&nbsp;79,00</p>
</div>
<form method="post" action="/fundador">
${error}
<p class="form-intro">Preencha os 2 campos abaixo para eu localizar e ativar sua conta:</p>
<label for="account_email">1. E-mail da sua conta no eutimea</label>
<input id="account_email" name="account_email" type="email" required maxlength="254" autocomplete="email" inputmode="email" value="${esc(data.values?.account_email ?? "")}">
<label for="payer_info">2. Nome de quem fez o Pix + horário aproximado</label>
<input id="payer_info" name="payer_info" type="text" required minlength="3" maxlength="200" autocomplete="off" value="${esc(data.values?.payer_info ?? "")}">
<div class="hp" aria-hidden="true"><label for="website">Site</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<button class="btn" type="submit">Confirmar Pix e solicitar ativação</button>
</form>
</section>`;
}

function cardOption(data: OfferData): string {
  if (!data.stripeUrl) return "";
  return `<section class="option" aria-labelledby="opt-card">
<h3 id="opt-card">Opção 2 — Cartão de Crédito (Stripe)</h3>
<p>Prefere pagar no cartão? Use o link seguro do Stripe (R$ 79,00 à vista) e informe o e-mail da sua conta no eutimea no checkout:</p>
<a class="btn" href="${esc(data.stripeUrl)}" rel="noopener">Pagar R$ 79 no Cartão</a>
</section>`;
}

export function offerPagePt(data: OfferData): string {
  const options = pixForm(data) + cardOption(data);
  const body = `<h1>${TITLE.pt}</h1>
<p class="lead">Pague uma vez, use o Premium para sempre. Menos que o valor de 1 ano de assinatura.</p>
<p>O eutimea acabou de passar por uma simplificação pesada para focar no que realmente mantém a rotina funcionando no dia a dia: hábitos, tarefas, calendário e consistência. Para fechar 2026 e financiar a evolução do app em 2027, abri um lote único de acesso vitalício — encerrando em 31/12 às 23h59 ou ao atingir 50 vagas.</p>
<h2>O que está incluso (R$ 79,00 — pagamento único):</h2>
<ul>
<li>Acesso vitalício ao plano Premium na Web, Android e iOS (com a mesma conta).</li>
<li>Estatísticas completas (histórico total, sem o limite de 7 dias).</li>
<li>Temas extras para personalizar o app.</li>
<li>Até 5 congelamentos de sequência.</li>
<li>Futuras melhorias do plano Premium incluídas sem mensalidade (eventuais módulos extras de IA cobrados por uso no futuro não estão incluídos).</li>
</ul>
<h2>Como garantir sua vaga (escolha 1 opção):</h2>
${options || '<p class="muted">O pagamento ainda não está disponível. Volte em breve.</p>'}
<h2>Prazo e Garantia:</h2>
<p>Ativação garantida em até 24h após a confirmação do pagamento (na prática, quase sempre em poucas horas).</p>
<p><strong>Garantia incondicional de 7 dias:</strong> testou e não curtiu? É só pedir reembolso em até 7 dias pelo e-mail ${mail(data.supportEmail)} que devolvo 100% do valor, sem burocracia.</p>
<h2>Perguntas rápidas:</h2>
<dl class="faq">
<dt>1. Já tenho conta no app (Android/iOS/Web). Funciona nela?</dt>
<dd>Sim. O acesso vitalício é ativado direto na sua conta eutimea e sincroniza automaticamente na Web, Android e iOS.</dd>
<dt>2. Eu já tenho assinatura ativa. Posso migrar?</dt>
<dd>Sim. Basta cancelar a renovação na loja (Google Play / App Store) ou no Stripe e garantir o Lote Fundador com o mesmo e-mail da conta.</dd>
<dt>3. E se eu comprar e mudar de ideia?</dt>
<dd>Você tem 7 dias corridos de garantia incondicional (CDC). Devolução integral no Pix ou estorno no cartão.</dd>
</dl>`;
  return layout("pt", TITLE.pt, body, { preview: data.preview, script: !!data.pix });
}

export function offerPageEn(data: OfferData): string {
  const checkout = data.stripeUrl
    ? `<p>Complete the one-time $19 checkout via Stripe and enter your eutimea account email at checkout.</p>
<a class="btn" href="${esc(data.stripeUrl)}" rel="noopener">Get Lifetime Access — $19</a>`
    : `<p class="muted">Checkout isn't available yet. Please check back soon.</p>`;
  const body = `<h1>${TITLE.en}</h1>
<p class="lead">Pay once, keep Premium forever. Less than half the annual plan ($44.99/yr).</p>
<p>eutimea just went through a major simplification to focus strictly on what actually keeps daily routines working: habits, tasks, calendar sync, and consistency. To close out 2026 and fund indie development in 2027, I’m opening a single Founder Lifetime batch — closing Dec 31 at 11:59 PM (BRT) or once 50 spots are filled.</p>
<h2>What’s included ($19.00 USD — one-time payment):</h2>
<ul>
<li>Lifetime access to the Premium plan across Web, iOS, and Android (same account).</li>
<li>Full statistics &amp; history (beyond the 7-day free window).</li>
<li>Extra themes to customize your workspace.</li>
<li>Up to 5 streak freezes.</li>
<li>All future improvements to the core Premium plan (optional pay-per-use AI add-ons, if ever introduced, are excluded).</li>
</ul>
<h2>How to claim your spot:</h2>
<section class="option featured">
${checkout}
</section>
<h2>Activation &amp; Guarantee:</h2>
<p>Activation guaranteed within 24 hours (usually much faster).</p>
<p><strong>7-day no-questions-asked refund:</strong> email ${mail(data.supportEmail)} within 7 days for a full refund.</p>
<h2>Quick FAQ:</h2>
<dl class="faq">
<dt>1. Does this work with my existing iOS/Android/Web account?</dt>
<dd>Yes. Lifetime Premium is applied directly to your eutimea account and syncs across all platforms.</dd>
<dt>2. Will I ever be charged again?</dt>
<dd>No. It is a single $19 payment for the Premium plan.</dd>
<dt>3. What if I don't have an account yet?</dt>
<dd>Create a free account at <a href="/signup">eutimea.com</a> first (takes 10 seconds), then use that same email at checkout.</dd>
</dl>`;
  return layout("en", TITLE.en, body, { preview: data.preview });
}

export function closedPage(
  lang: PageLang,
  reason: Exclude<FounderClosed, null>,
  supportEmail: string,
  preview: boolean,
): string {
  const text =
    lang === "pt"
      ? {
          head: "Lote encerrado",
          why:
            reason === "sold_out"
              ? "As 50 vagas do Lote Fundador 2027 foram preenchidas."
              : "O Lote Fundador 2027 terminou em 31/12 às 23h59.",
          help: `Já pagou e precisa de ajuda com a ativação? Escreva para ${mail(supportEmail)}.`,
          back: "Voltar ao eutimea",
        }
      : {
          head: "Batch closed",
          why:
            reason === "sold_out"
              ? "All 50 spots in the 2027 Founder Batch have been filled."
              : "The 2027 Founder Batch ended on Dec 31 at 11:59 PM (BRT).",
          help: `Already paid and need help with activation? Email ${mail(supportEmail)}.`,
          back: "Back to eutimea",
        };
  const body = `<h1>${TITLE[lang]}</h1>
<h2>${text.head}</h2>
<p>${text.why}</p>
<p>${text.help}</p>
<a class="btn secondary" href="/">${text.back}</a>`;
  return layout(lang, `${text.head} — ${TITLE[lang]}`, body, { preview });
}

export function notFoundPage(lang: PageLang): string {
  const t =
    lang === "pt"
      ? ["Página não encontrada", "Este endereço não existe.", "Voltar ao eutimea"]
      : ["Page not found", "This address doesn't exist.", "Back to eutimea"];
  return layout(
    lang,
    `${t[0]} — eutimea`,
    `<h1>${t[0]}</h1><p>${t[1]}</p><a class="btn secondary" href="/">${t[2]}</a>`,
  );
}

export function pixConfirmationPage(supportEmail: string): string {
  const body = `<h1>Pedido registrado</h1>
<p class="lead">Recebi seu pedido de ativação do eutimea Vitalício.</p>
<p>Assim que eu conferir o Pix, ativo o acesso na conta do e-mail informado. A ativação acontece em até 24h após a confirmação do pagamento.</p>
<p>Dúvidas: ${mail(supportEmail)}.</p>
<a class="btn secondary" href="/">Voltar ao eutimea</a>`;
  return layout("pt", `Pedido registrado — ${TITLE.pt}`, body);
}

export function pixUnavailablePage(supportEmail: string, preview: boolean): string {
  const body = preview
    ? `<h1>Prévia</h1><p>Na prévia o formulário não registra nada.</p><a class="btn secondary" href="/fundador">Voltar</a>`
    : `<h1>Não foi possível registrar</h1><p>O formulário não está aceitando pedidos agora. Se você já pagou, escreva para ${mail(supportEmail)} com o e-mail da sua conta e o nome de quem fez o Pix.</p><a class="btn secondary" href="/">Voltar ao eutimea</a>`;
  return layout("pt", TITLE.pt, body, { preview });
}

/** Botão copiar: servido como arquivo (a CSP do site bloqueia script inline). */
export const COPY_SCRIPT = `(function(){
  var buttons = document.querySelectorAll("[data-copy]");
  for (var i = 0; i < buttons.length; i++) (function(button){
    var field = document.getElementById(button.getAttribute("data-copy"));
    if (!field) return;
    var label = button.textContent;
    button.hidden = false;
    button.addEventListener("click", function(){
      var done = function(){ button.textContent = button.getAttribute("data-done") || label; setTimeout(function(){ button.textContent = label; }, 2500); };
      var fallback = function(){ field.focus(); field.select(); try { document.execCommand("copy"); done(); } catch (e) {} };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(field.value).then(done, fallback);
      else fallback();
    });
  })(buttons[i]);
})();
`;

// --- Descadastro ----------------------------------------------------------------------------

const UNSUB = {
  pt: {
    title: "Descadastrar dos e-mails do eutimea",
    ask: "Você não vai mais receber e-mails de novidades e ofertas do eutimea. E-mails da sua conta, como redefinição de senha, continuam chegando.",
    confirm: "Confirmar descadastro",
    doneTitle: "Descadastro feito",
    done: "Pronto. Você não vai mais receber e-mails de novidades do eutimea.",
    invalidTitle: "Link inválido",
    invalid:
      "Este link de descadastro não é válido. Se quiser parar de receber e-mails, responda a qualquer e-mail nosso.",
    back: "Voltar ao eutimea",
  },
  en: {
    title: "Unsubscribe from eutimea emails",
    ask: "You won't receive eutimea news and offers anymore. Account emails, like password resets, still arrive.",
    confirm: "Confirm unsubscribe",
    doneTitle: "You're unsubscribed",
    done: "Done. You won't receive eutimea news emails anymore.",
    invalidTitle: "Invalid link",
    invalid: "This unsubscribe link isn't valid. To stop receiving emails, reply to any of our emails.",
    back: "Back to eutimea",
  },
} as const;

export function unsubscribeAskPage(lang: PageLang, action: string): string {
  const t = UNSUB[lang];
  const body = `<h1>${t.title}</h1><p>${t.ask}</p>
<form method="post" action="${esc(action)}"><button class="btn" type="submit">${t.confirm}</button></form>`;
  return layout(lang, t.title, body);
}

export function unsubscribeDonePage(lang: PageLang): string {
  const t = UNSUB[lang];
  return layout(
    lang,
    t.doneTitle,
    `<h1>${t.doneTitle}</h1><p>${t.done}</p><a class="btn secondary" href="/">${t.back}</a>`,
  );
}

export function unsubscribeInvalidPage(lang: PageLang): string {
  const t = UNSUB[lang];
  return layout(lang, t.invalidTitle, `<h1>${t.invalidTitle}</h1><p>${t.invalid}</p>`);
}
