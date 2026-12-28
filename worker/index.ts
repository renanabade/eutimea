import { nativeAuthRoutes } from "./routes/nativeAuth";
// worker/index.ts — UM Worker: API em /api/*, resto delegado aos Static Assets (SPA).
// ARCHITECTURE.md §3: nada de _worker.js "advanced mode" do Pages.

import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { SECURITY_TXT } from "./securityTxt";
import { androidAssetLinks, appleAppSiteAssociation } from "./appLinks";
import { csrf } from "hono/csrf";
import type { AppBindings, Env } from "./env";
import { requireAuth } from "./middleware/auth";
import { requireVerifiedEmail } from "./middleware/requireVerifiedEmail";
import { rateLimit } from "./middleware/ratelimit";
import { authRoutes } from "./routes/auth";
import { authResetRoutes } from "./routes/authReset";
import { completionRoutes } from "./routes/completion";
import { todayPrioritiesRoutes } from "./routes/todayPriorities";
import { statisticsRoutes } from "./routes/statistics";
import { categoryRoutes } from "./routes/categories";
import { sourceRoutes } from "./routes/sources";
import { agendaRoutes } from "./routes/agenda";
import { agendaSyncRoutes } from "./routes/agendaSync";
import { writingSyncRoutes } from "./routes/writingSync";
import { organizationSyncRoutes } from "./routes/organizationSync";
import { scenarioRoutes } from "./routes/scenarios";
import { writingRoutes } from "./routes/writing";
import { suggestionRoutes } from "./routes/suggestions";
import { supportRoutes, publicSupportRoutes } from "./routes/support";
import { modRoutes } from "./routes/mod";
import { waitlistRoutes } from "./routes/waitlist";
import { requireMod } from "./middleware/requireMod";
import { keyRoutes } from "./routes/keys";
import { shareRoutes } from "./routes/share";
import { shareRequestRoutes } from "./routes/shareRequests";
import { friendRoutes, friendPreviewRoutes } from "./routes/friends";
import { encBackfillRoutes } from "./routes/encBackfill";
import { adminCryptoRoutes } from "./routes/adminCrypto";
import { ContentCryptoUnavailableError } from "./lib/contentCrypto";
import { serverTiming } from "./lib/serverTiming";
import { googleCalendarRoutes } from "./routes/googleCalendar";
import { billingRoutes, billingWebhookRoutes } from "./routes/billing";
import { inferPriceCountry, priceForCountry } from "../shared/pricing";
import { ipCountry } from "./lib/priceCountry";
import { nativePurchaseRoutes, nativePurchaseWebhookRoutes } from "./routes/nativePurchases";
import { reconcileNativePurchases } from "./lib/nativePurchases";
import { financeRoutes } from "./routes/finance";
import { taskRoutes } from "./routes/tasks";
import { listRoutes } from "./routes/list";
import { shoppingRoutes } from "./routes/shopping";
import { readingRoutes } from "./routes/reading";
import { rhythmRoutes } from "./routes/rhythm";
import { cycleRoutes } from "./routes/cycle";
import { workoutRoutes } from "./routes/workout";
import { academicRoutes } from "./routes/academic";
import { noteRoutes } from "./routes/note";
import { runPushReminders } from "./pushReminders";
import { pushRoutes } from "./routes/push";
import { notificationMuteRoutes } from "./routes/notificationMutes";
import { assistantRoutes } from "./routes/assistant";
import { metricRoutes } from "./routes/metrics";
import { runAllGoogleCalendarSyncs } from "./lib/googleCalendar";
import { runDueSubscriptions } from "./lib/calendarSubscriptions";
import { calendarSubscriptionRoutes } from "./routes/calendarSubscriptions";
import { legalFallback } from "./legalFallback";
import { calendarFeedPublicRoutes, calendarFeedRoutes } from "./routes/calendarFeeds";
import { founderAdminRoutes, founderPageRoutes, founderPublicRoutes } from "./founder/routes";
export { CryptoBackfillWorkflow } from "./workflows/cryptoBackfill";

const app = new Hono<AppBindings>();

// --- Segurança global (toda resposta, inclusive a SPA) --------------------------------
// secureHeaders já liga por padrão HSTS, X-Content-Type-Options: nosniff, X-Frame-Options,
// Referrer-Policy e remove X-Powered-By. Reforçamos frame contra clickjacking.
// CSP AGORA ENFORÇADA (não mais Report-Only): scripts só de 'self' + o HASH do anti-flash inline
// + Turnstile. O HASH TRAVA o <script> inline do index.html e vive em DOIS lugares — aqui e em
// public/_headers (as páginas do Worker usam este; os assets diretos do CF usam o de lá). Mudou um
// caractere no script, os dois têm que mudar juntos, senão o boot é bloqueado só numa metade do
// site — foi o que houve em 2026-08-30, com /login e /app abrindo sempre no claro. Sentinela que
// confere os dois: tests/api-cache.test.ts. Sem 'unsafe-inline' em script =
// XSS injetado não executa. styleSrc mantém 'unsafe-inline' (estilos de tema + Turnstile).
// Turnstile (captcha do /signup) precisa de challenges.cloudflare.com em script/frame/connect/img.
const ANTIFLASH_HASH = "'sha256-rIfXANXhVWocuL7aMI6YFdn7vn0OqdlUiO7O8Yaa8oQ='";
const TURNSTILE = "https://challenges.cloudflare.com";
const GOOGLE_IDENTITY = "https://accounts.google.com";
app.use(
  "*",
  secureHeaders({
    // O GIS usa popup + postMessage para devolver o ID token. `same-origin` separa os
    // contextos e pode deixar a janela branca depois da escolha da conta.
    crossOriginOpenerPolicy: "same-origin-allow-popups",
    xFrameOptions: "DENY",
    // O iframe do botão do Google precisa do Origin no Referer: com no-referrer o GIS responde 400
    // ("origin is not allowed"). Fora do site só a origem sai, nunca o caminho.
    referrerPolicy: "strict-origin-when-cross-origin",
    permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      scriptSrc: ["'self'", ANTIFLASH_HASH, TURNSTILE, GOOGLE_IDENTITY],
      // O GIS injeta a própria folha (accounts.google.com/gsi/style) para desenhar o botão.
      // Sem a origem aqui o CSP bloqueia esse <link> e o "entrar com Google" aparece sem o
      // estilo do Google — erro visível no console de produção desde que o botão existe.
      styleSrc: ["'self'", "'unsafe-inline'", GOOGLE_IDENTITY],
      imgSrc: ["'self'", "data:", TURNSTILE],
      connectSrc: ["'self'", TURNSTILE, GOOGLE_IDENTITY],
      fontSrc: ["'self'"],
      frameSrc: [TURNSTILE, GOOGLE_IDENTITY],
    },
  }),
);

// CSRF: barra POST/PATCH/DELETE de origem cruzada com content-type de formulário. A nossa
// API é JSON (que <form> cross-site não forja) + SameSite=Lax — isto é defesa em profundidade.
const csrfGuard = csrf();
// A volta do Sign in with Apple na web é um form_post de appleid.apple.com: a rota se garante pelo
// state em cookie, pelo nonce e pela assinatura da Apple no identity token (routes/auth.ts).
// O descadastro "one-click" (RFC 8058) chega do provedor de e-mail sem Origin; quem autentica é o
// token assinado no link (worker/founder/routes.ts).
const CSRF_EXEMPT = new Set(["/api/auth/apple/callback", "/api/public/unsubscribe"]);
app.use("*", (c, next) => (CSRF_EXEMPT.has(c.req.path) ? next() : csrfGuard(c, next)));

// Erro não tratado → log detalhado no servidor, resposta OPACA ao cliente (não vaza stack
// nem estrutura). HTTPException (validação, csrf) mantém seu próprio status/corpo.
//
// ContentCryptoUnavailableError (docs/ENCRYPTION.md, item A/B): a cifra é obrigatória (ou esta
// conta já tem conteúdo cifrado) e a chave não está disponível AGORA. Vira 503 com um erro
// ESTÁVEL — nunca 500 genérico, nunca 200 com campo vazio (o furo que esta rodada fecha). O
// cliente mostra "os dados não foram apagados", nunca deixa a pessoa achar que perdeu conteúdo.
app.onError((err, c) => {
  // Corpo JSON inválido: o validador do Hono lança 400 com texto puro; devolvemos JSON estável.
  if (err instanceof HTTPException && err.status === 400 && err.message === "Malformed JSON in request body") {
    return c.json({ error: "invalid_json" }, 400);
  }
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof ContentCryptoUnavailableError) {
    return c.json({ error: "encrypted_content_unavailable" }, 503);
  }
  console.error("unhandled_error", err);
  return c.json({ error: "internal" }, 500);
});

// --- API ------------------------------------------------------------------------------
const api = new Hono<AppBindings>();

// Server-Timing em toda resposta da API: db (com nº de consultas), decrypt e total (#47).
api.use("*", serverTiming());

// Dados da API dependem da sessao e mudam por mutacoes estreitas. Nenhuma resposta de /api pode
// ser reaproveitada pelo cache HTTP do navegador/CDN: o cliente ja tem o cache consciente do
// TanStack Query e o invalida por chave (CONTRACTS section 10).
api.use("*", async (c, next) => {
  await next();
  // O feed de calendário (#75) é lido por outros apps a cada hora e define o próprio cache privado.
  if (c.req.path.startsWith("/api/calendar-feed/") && c.res.status === 200) return;
  c.header("Cache-Control", "no-store");
});

// Health check — público, útil p/ smoke test do deploy.
api.get("/health", (c) => c.json({ ok: true, env: c.env.APP_ENV }));

// Link de assinatura de calendário (#75): público, o token é a credencial. Teto por IP contra
// varredura de tokens; os apps de calendário buscam no máximo de hora em hora.
api.use("/calendar-feed/*", rateLimit("calendar_feed", 60, 60_000));
api.route("/calendar-feed", calendarFeedPublicRoutes);

// Preço do Premium para quem ainda não tem conta (landing): o país vem do IP. Sem IP útil, o
// cliente desempata com o próprio fuso e idioma (`source: "default"`).
api.get("/pricing", (c) => {
  const country = inferPriceCountry({ ip: ipCountry((n) => c.req.header(n)) });
  const { monthly_price_id: _m, annual_price_id: _a, ...price } = priceForCountry(country);
  return c.json({ ...price, country: country ?? null, source: country ? "ip" : "default" });
});

// Stripe assina o corpo cru e não tem sessão. A rota se autoriza exclusivamente pela assinatura.
api.route("/billing", billingWebhookRoutes);
api.route("/native-purchases", nativePurchaseWebhookRoutes);

// Auth — público (register/login/me/logout fazem o próprio controle de sessão).
// Rate limit SÓ aqui: são os endpoints sem sessão onde força-bruta/enumeração compensa.
// Por-isolate = proteção parcial (ver middleware/ratelimit.ts); produção soma regra WAF.
api.use("/auth/login", rateLimit("login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/google", rateLimit("google_login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/apple", rateLimit("apple_login", 10, 60_000, "RL_LOGIN"));
api.use("/auth/apple/link", rateLimit("apple_link", 10, 60_000, "RL_LOGIN"));
api.use("/auth/verify/signup/resend", rateLimit("signup-resend", 3, 60_000, "RL_LOGIN"));
api.use("/auth/verify/signup/confirm", rateLimit("signup-confirm", 10, 60_000, "RL_LOGIN"));
api.use("/auth/register", rateLimit("register", 5, 60_000, "RL_REGISTER"));
api.use("/auth/unlock/resend", rateLimit("unlock-resend", 3, 60_000, "RL_LOGIN"));
api.use("/auth/unlock/confirm", rateLimit("unlock-confirm", 10, 60_000, "RL_LOGIN"));
// reset é mais apertado: request dispara e-mail (custa reputação/quota) e confirm é onde
// alguém tatearia tokens.
api.use("/auth/reset/request", rateLimit("reset_request_edge", 10, 60_000, "RL_LOGIN"));
api.use("/auth/reset/request", rateLimit("reset_request", 3, 300_000));
api.use("/auth/reset/confirm", rateLimit("reset_confirm", 5, 300_000));
// /keys (Fatia A do reset com recovery code): mesma família de risco do /confirm — sem sessão,
// tateável por token. Mesmo teto.
api.use("/auth/reset/keys", rateLimit("reset_keys", 5, 300_000));
// Reset por código (app): o pedido manda e-mail; keys/confirm têm o contador de palpites por e-mail
// no próprio banco, e este teto por IP segura quem varre vários e-mails.
api.use("/auth/reset/code/request", rateLimit("reset_code_request", 3, 60_000, "RL_LOGIN"));
api.use("/auth/reset/code/keys", rateLimit("reset_code_keys", 10, 60_000, "RL_LOGIN"));
api.use("/auth/reset/code/confirm", rateLimit("reset_code_confirm", 10, 60_000, "RL_LOGIN"));
// Gestão de conta / confirmação de e-mail (logado, mas sem sessão-injetada aqui — cada rota
// resolve à mão): troca de senha e envio de confirmação também custam, então limitados.
api.use("/auth/password", rateLimit("password_change", 5, 300_000));
api.use("/auth/verify/request", rateLimit("verify_request", 3, 300_000));
api.use("/auth/verify/confirm", rateLimit("verify_confirm", 10, 300_000));
// Exportar os dados é DIREITO (LGPD art. 18 / GDPR art. 20) e a Política promete "a qualquer
// momento": não fica atrás de e-mail confirmado nem de teto de requisição. Cheguei a pôr um
// rateLimit aqui e TIREI — o `rateLimit` chaveia por IP (worker/middleware/ratelimit.ts), e num
// endereço compartilhado (casa, escritório, café, operadora com CGNAT) uma pessoa exportando
// trancaria a outra pra fora de um direito. O abuso também não fecha: pro dump ser caro alguém
// precisa ter posto os dados lá antes, então a conta descartável não tem o que exportar. Se um dia
// precisar de teto aqui, ele tem que ser POR CONTA, não por IP — é outra mudança.
api.route("/auth/reset", authResetRoutes);
api.use("/auth/native/*", rateLimit("native-auth", 10, 60000, "RL_LOGIN"));
api.route("/auth/native", nativeAuthRoutes);
api.route("/auth", authRoutes);

// Tudo abaixo exige sessão; o middleware injeta c.var.userId (escopo em todo query).
api.use("/completion/*", requireAuth);
api.route("/completion", completionRoutes);
api.use("/today-priorities/*", requireAuth);
api.route("/today-priorities", todayPrioritiesRoutes);
api.use("/statistics/*", requireAuth);
api.route("/statistics", statisticsRoutes);

api.use("/categories/*", requireAuth);
api.route("/categories", categoryRoutes);

api.use("/sources/*", requireAuth);
api.route("/sources", sourceRoutes);

api.use("/list/*", requireAuth);
api.route("/list", listRoutes);

api.use("/shopping/*", requireAuth);
api.route("/shopping", shoppingRoutes);
api.use("/reading/*", requireAuth);
api.route("/reading", readingRoutes);
api.use("/rhythm/*", requireAuth);
api.route("/rhythm", rhythmRoutes);
api.use("/cycle/*", requireAuth);
api.route("/cycle", cycleRoutes);
api.use("/workout/*", requireAuth);
api.route("/workout", workoutRoutes);
api.use("/academic/*", requireAuth);
api.route("/academic", academicRoutes);
api.use("/note/*", requireAuth);
api.route("/note", noteRoutes);

api.use("/agenda/*", requireAuth);
api.route("/agenda/sync", agendaSyncRoutes);
api.use("/writing/*", requireAuth);
api.route("/writing/sync", writingSyncRoutes);
api.use("/organization/*", requireAuth);
api.route("/organization/sync", organizationSyncRoutes);
// TRAZER calendário de fora exige e-mail confirmado; LEVAR o seu, não. `ics/fetch` é o único
// lugar do produto onde o servidor sai buscando um endereço escolhido por quem pede — é o vetor
// que motiva o gate. `preview` entra junto porque o gate tem que estar na PORTA: se só o import
// fosse barrado, a pessoa escolheria o arquivo, esperaria, conferiria a lista e só então bateria
// na parede. `ics/export` fica FORA de propósito (era wildcard e pegava ele junto): tirar o
// próprio dado daqui nunca pede prova — não sai pra rede, não escreve, e conta descartável não
// tem evento pra exportar. A regra é essa: trazer coisa de fora pede confirmação, levar a sua não.
api.use("/agenda/ics/preview", requireVerifiedEmail);
api.use("/agenda/ics/fetch", requireVerifiedEmail);
api.use("/agenda/ics/import", requireVerifiedEmail);
// Buscar o link público de calendário é a única rota que faz o servidor sair para um endereço
// escolhido pelo usuário. O crivo de host já mora em shared/calendarLink.ts; o teto aqui é
// contra repetição — ninguém importa a agenda do iPhone seis vezes por minuto.
api.use("/agenda/ics/fetch", rateLimit("ics_fetch", 6, 60_000, "RL_ICS_FETCH"));
api.route("/agenda", agendaRoutes);

// O callback OAuth nativo volta pelo Browser, que não compartilha o cookie HttpOnly da WebView.
// Só o state nativo tipado atravessa sem sessão; a rota consome o state do D1 e vincula
// exclusivamente ao user_id já salvo no início autenticado. O callback web mantém requireAuth.
api.use("/google-calendar/*", (c, next) => {
  if (c.req.path === "/api/google-calendar/callback" && c.req.query("state")?.startsWith("native.")) return next();
  return requireAuth(c, next);
});
// Conectar e sincronizar falam com a API do Google em nome da conta. `/status` fica de fora: ele
// só relata, e a tela precisa dele pra saber o que dizer.
api.use("/google-calendar/connect", requireVerifiedEmail);
api.use("/google-calendar/sync", requireVerifiedEmail);
api.route("/google-calendar", googleCalendarRoutes);
// Assinar e atualizar buscam um link de fora em nome da conta: exigem e-mail confirmado, como a
// importação por link. A lista fica aberta para a tela mostrar o estado.
api.use("/calendar-subscriptions/*", requireAuth);
api.use("/calendar-subscriptions", requireAuth);
api.on("POST", ["/calendar-subscriptions", "/calendar-subscriptions/*"], requireVerifiedEmail);
api.on("POST", "/calendar-subscriptions", rateLimit("calendar_subscribe", 6, 60_000, "RL_ICS_FETCH"));
api.route("/calendar-subscriptions", calendarSubscriptionRoutes);
// Exportar por link é grátis e sem gate de e-mail: é levar o próprio dado para outro app.
api.use("/calendar-feeds/*", requireAuth);
api.use("/calendar-feeds", requireAuth);
api.route("/calendar-feeds", calendarFeedRoutes);

// Rotinas trocáveis (perfis de rotina) — CRUD + trocar a ativa (worker/routes/scenarios.ts).
api.use("/scenarios/*", requireAuth);
api.route("/scenarios", scenarioRoutes);

api.route("/writing", writingRoutes);

// Backfill CONSOLIDADO de cifra (docs/ENCRYPTION.md, worker/routes/encBackfill.ts): converte,
// numa chamada só, TODAS as tabelas de Classe C ainda em claro (enc=0) da conta autenticada.
api.use("/enc/*", requireAuth);
api.route("/enc", encBackfillRoutes);

// Ativação da cifra obrigatória (docs/ENCRYPTION.md, item A) — rota de OPERADOR, protegida por
// segredo próprio (CRYPTO_ADMIN_SECRET), NUNCA por sessão de conta (worker/routes/adminCrypto.ts).
// Rate limit: mesma família de risco de /auth/reset (sem sessão, tateável por força bruta).
api.use("/admin/crypto/*", rateLimit("admin_crypto", 10, 300_000));
api.route("/admin/crypto", adminCryptoRoutes);

// Lista de espera do app de celular (/app) — PÚBLICA, sem sessão (worker/routes/waitlist.ts).
// Teto FOLGADO de propósito: quem defende de robô aqui é o Turnstile, e este limite é só contra
// enxurrada. O `rateLimit` chaveia por IP, e a página nasceu pra receber gente vindo da rede
// social PELO CELULAR — atrás do CGNAT da operadora, um bairro inteiro compartilha um endereço.
// Um teto apertado (3, como o do reset de senha) trancaria pessoas de verdade num dia de pico
// justamente quando a lista mais importa. 20 em 5 minutos segura script sem pegar ninguém real.
api.use("/waitlist", rateLimit("waitlist", 20, 300_000));
// o complemento da confirmação ("qual celular?") é UPDATE puro, mas continua sendo
// escrita sem sessão: mesmo teto.
api.use("/waitlist/platform", rateLimit("waitlist_platform", 20, 300_000));
api.route("/waitlist", waitlistRoutes);

api.use("/suggestions/*", requireAuth);
api.route("/suggestions", suggestionRoutes);

api.use("/public/support/*", rateLimit("public_support", 10, 300_000));
api.route("/public/support", publicSupportRoutes);

// Lote Fundador 2027 (worker/founder): banner e descadastro são públicos; o disparo das ondas
// é rota de operador, protegida por FOUNDER_ADMIN_SECRET.
api.use("/public/unsubscribe", rateLimit("unsubscribe", 30, 300_000));
api.route("/public", founderPublicRoutes);
api.use("/admin/founder/*", rateLimit("admin_founder", 10, 300_000));
api.route("/admin/founder", founderAdminRoutes);

api.use("/support/*", requireAuth);
api.route("/support", supportRoutes);

// Ferramentas internas: sessão + papel mod, sem link na navegação comum.
api.use("/mod/*", requireAuth);
api.use("/mod/*", requireMod);
api.route("/mod", modRoutes);

// Chaves da cifra em repouso (worker/routes/keys.ts): envelopes que só o CLIENTE abre.
api.use("/keys/*", requireAuth);
api.use("/keys", requireAuth);

api.use("/billing/*", requireAuth);
// Assinar cria um CLIENTE e uma COBRANÇA reais na Stripe com o e-mail da conta. Sem confirmação,
// esse e-mail não é prova de nada: o recibo, a fatura e o aviso de renovação saem daqui e caem na
// caixa de outra pessoa — e o que volta é estorno e suporte, não venda. `/billing/status` fica de
// fora porque a tela precisa dele pra saber o que dizer (inclusive pra oferecer a confirmação).
api.use("/billing/checkout", requireVerifiedEmail);
api.use("/billing/portal", requireVerifiedEmail);
api.route("/billing", billingRoutes);
api.use("/native-purchases/*", requireAuth);
api.route("/native-purchases", nativePurchaseRoutes);
// Financeiro. requireAuth PRIMEIRO — cada grupo monta o seu, e sem ele `c.var.userId` chega
// indefinido: a rota nem chega a ser um vazamento (o bind estoura), mas o gate de feature nunca
// deve ser a ÚNICA porta. Autenticação e autorização são duas camadas, nesta ordem.
api.use("/finance/*", requireAuth);
// A checagem de plano mora DENTRO de cada rota (402 sem plano) e não aqui, de propósito: assim ela
// fala a mesma língua da tela (`premium_required` + a feature) e os dados nunca somem por falta dela.
api.route("/finance", financeRoutes);
api.use("/tasks/*", requireAuth);
api.route("/tasks", taskRoutes);
api.use("/assistant/*", requireAuth);
api.use("/assistant/chat", rateLimit("assistant", 12, 60_000, "RL_ASSISTANT"));
api.use("/assistant/chat/stream", rateLimit("assistant", 12, 60_000, "RL_ASSISTANT"));
api.use("/assistant/attachments/inspect", rateLimit("assistant_file_inspect", 6, 60_000, "RL_ASSISTANT"));
// Cada mensagem do Assistente gasta inferência de verdade, e os cinco usos sem cartão são
// exatamente o que uma conta descartável colhe de graça — é o vetor que este gate existe pra
// barrar. Só `/chat` fecha: status, onboarding e preferências continuam abertos, porque é com eles
// que a tela explica o que falta em vez de mostrar uma parede.
api.use("/assistant/chat", requireVerifiedEmail);
api.use("/assistant/chat/stream", requireVerifiedEmail);
api.route("/assistant", assistantRoutes);
api.use("/push/*", requireAuth);
api.route("/push", pushRoutes);
api.use("/notifications/*", requireAuth);
api.route("/notifications", notificationMuteRoutes);
api.use("/metrics/*", requireAuth);
api.route("/metrics", metricRoutes);
api.route("/keys", keyRoutes);

// Compartilhamento de fonte entre contas (worker/routes/share.ts). As rotas do lado do dono
// vivem sob /sources/:id/* (já cobertas pelo requireAuth de /sources/*); as do lado do
// convidado sob /invites/* (aceitar exige sessão — é o passo que fecha o growth loop).
// A prévia PÚBLICA do convite (/invite-preview/*) NÃO exige sessão (valida o token antes de
// oferecer cadastro na tela deslogada, achado #24), mas é rate-limited: é um endpoint sem
// sessão que tateia tokens compensaria.
api.use("/invite-preview/*", rateLimit("invite_preview", 30, 60_000));
api.use("/invites/*", requireAuth);
api.route("/", shareRoutes);
// Compartilhar com um amigo: o lado do dono fica sob /sources/:id/*, o de quem recebe exige sessão aqui.
api.use("/share-requests/*", requireAuth);
api.route("/", shareRequestRoutes);
// Amigos: a prévia do convite é pública (tela deslogada), com limite de taxa como a de listas.
api.use("/friend-preview/*", rateLimit("invite_preview", 30, 60_000));
api.route("/friend-preview", friendPreviewRoutes);
api.use("/friends/*", requireAuth);
api.route("/friends", friendRoutes);

app.route("/api", api);

// 404 só para chamadas de API; rotas não-/api caem nos assets (SPA fallback no wrangler.toml).
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

// --- Static Assets (SPA) --------------------------------------------------------------
// O fallback de SPA é DAQUI, não do wrangler.toml (lá está `not_found_handling = "none"`).
// Motivo: com o fallback automático, TODO caminho respondia 200 com o index.html — inclusive
// lixo como /pagina-que-nao-existe. Isso é "soft 404": o buscador recebe 200 em URL que não
// existe, gasta rastreamento e embaralha canonicalização. Aqui o caminho conhecido continua
// 200 e o desconhecido responde 404 DE VERDADE — com o mesmo HTML, então a pessoa ainda vê o
// app renderizar, só o status muda.

/** Caminhos exatos que o cliente sabe pintar — espelha src/app/AuthGate.tsx + src/app/router.tsx.
 *  Rota nova no cliente entra AQUI também, senão responde 404 (renderiza, mas some do índice). */
const CLIENT_PATHS = new Set([
  // públicas (AuthGate, antes do /me)
  "/",
  "/pt",
  "/en",
  "/es",
  "/privacy",
  "/terms",
  "/support",
  "/delete-account",
  "/changelog",
  "/app",
  "/reset-password",
  "/verify-email",
  "/login",
  "/signup",
  "/welcome",
  "/native-auth",
  // app logado (router.tsx)
  // /scott: link antigo da rotina de exemplo (removida); o router redireciona pro Hoje.
  "/areas",
  "/now",
  "/settings",
  "/calendar",
  "/tasks",
  "/history",
  "/writing",
  "/scott",
  "/mod",
  "/assistant",
  "/finance",
  "/reading",
  "/rhythm",
  "/statistics",
  "/onboarding",
  // aliases pt do router
  "/agenda",
  "/escrever",
  "/historico",
  // caminhos antigos que o router redireciona (reforma de 2026-11)
  "/calendar-feeds",
  "/lists",
  "/shopping",
]);

/** Rotas com parâmetro: /invite/:token, /friend/:token, /areas/:categoryId, /source/:sourceId. */
const CLIENT_PREFIXES = ["/invite/", "/friend/", "/areas/", "/source/"];

/** As ÚNICAS que devem entrar no índice — as mesmas do public/sitemap.xml. Todo o resto
 *  serve o mesmo HTML atrás de sessão: indexar seria publicar N duplicatas da landing. */
// /changelog entra: é a única com conteúdo NOVO recorrente — é por ela que o robô volta.
// /novidades fica de fora de propósito: é alias, e indexar as duas seria publicar duplicata.
// /app entra: é a resposta pública a uma pergunta que as pessoas fazem no buscador ("tem app do
// eutimea?"). Página própria, conteúdo próprio — não é duplicata de nada.
// /pt, /en e /es: a landing em cada idioma, com endereço próprio para o buscador de cada região.
const INDEXABLE = new Set([
  "/",
  "/pt",
  "/en",
  "/es",
  "/privacy",
  "/terms",
  "/support",
  "/delete-account",
  "/changelog",
  "/app",
]);

/** Landing por idioma: <html lang>, og:locale e os hreflang alternates (index.html) só valem nelas. */
const LANDING_LOCALES: Record<string, { lang: string; ogLocale: string }> = {
  "/pt": { lang: "pt", ogLocale: "pt_BR" },
  "/en": { lang: "en", ogLocale: "en_US" },
  "/es": { lang: "es", ogLocale: "es_ES" },
};

/** Título/descrição PRÓPRIOS das públicas que não são a landing.
 *
 *  O <head> do index.html é ESTÁTICO — o mesmo byte pra todo caminho. Sem isto, /privacy e
 *  /terms herdavam três coisas da home: o título da landing, a descrição do produto e,
 *  o pior, `<link rel="canonical" href="https://eutimea.com/">` — ou seja, as duas páginas
 *  que o sitemap manda indexar se declaravam DUPLICATA da home e sairiam do índice.
 *
 *  Texto em pt (idioma do documento) e descrevendo o que a página realmente tem — as seções
 *  existem em src/i18n/locales/pt/common.json, nas chaves `privacy.` e `terms.`. São constantes
 *  deste arquivo, nunca dado de usuário; se um dia vierem de fora, escapar antes de interpolar. */
const PAGE_META: Record<string, { title: string; description: string }> = {
  "/pt": {
    title: "eutimea — Escolha um hábito. Volte amanhã.",
    description:
      "Crie um hábito, acompanhe sua sequência e consulte o calendário que você já usa. Tarefas e compromissos entram no Hoje. Conta grátis, sem cartão.",
  },
  "/en": {
    title: "eutimea — Choose a habit. Come back tomorrow.",
    description:
      "Create a habit, keep your streak, and check the calendar you already use. Tasks and events show up in Today. Free account, no credit card.",
  },
  "/es": {
    title: "eutimea — Elige un hábito. Vuelve mañana.",
    description:
      "Crea un hábito, sigue tu racha y consulta el calendario que ya usas. Las tareas y los eventos aparecen en Hoy. Cuenta gratis, sin tarjeta.",
  },
  "/privacy": {
    title: "Política de Privacidade — eutimea",
    description:
      "O que a eutimea coleta, com quem seus dados podem ser compartilhados, como são guardados e quais são os seus direitos sobre eles.",
  },
  "/changelog": {
    title: "Novidades — eutimea",
    description: "O que mudou na eutimea, por data. Registro público das mudanças do app.",
  },
  "/app": {
    title: "App para celular — eutimea",
    description:
      "O app Android da eutimea está no Google Play. A versão web funciona no navegador do celular e do computador.",
  },
  "/terms": {
    title: "Termos de Uso — eutimea",
    description:
      "As condições de uso da eutimea: sua conta, seu conteúdo, uso aceitável, encerramento e limites de responsabilidade.",
  },
  // /login e /signup ficam fora do índice, mas com título e canonical próprios: sem isto se
  // declaravam duplicata da home (#89 D12).
  "/login": {
    title: "Entrar — eutimea",
    description: "Entre na sua conta da eutimea para ver o Hoje, o Ritmo semanal e as suas listas.",
  },
  "/signup": {
    title: "Criar conta — eutimea",
    description: "Crie uma conta grátis na eutimea e organize tarefas, hábitos e compromissos no Hoje.",
  },
  "/support": {
    title: "Suporte — eutimea",
    description:
      "Contato do suporte, conta, premium e cobrança, exclusão de dados e onde a eutimea funciona. Abre sem login.",
  },
  "/delete-account": {
    title: "Excluir conta — eutimea",
    description:
      "Como apagar a conta da eutimea e todos os dados dela: dentro do app, em Ajustes, ou por e-mail para o suporte. Abre sem login.",
  },
};

/** Reescreve os metadados do HTML estático para a página pedida.
 *
 *  Substituição de TEXTO, não HTMLRewriter, de propósito: o HTMLRewriter só existe no workerd,
 *  então o teste não conseguiria rodar isto em Node — e este é justo o tipo de coisa que falha
 *  em silêncio (regex que não casa = página sem título próprio, ninguém percebe). O
 *  tests/seo.test.ts roda contra o index.html DE VERDADE por causa disso. */
/** O index.html carrega uma abertura estática para a home ser compreensível sem JavaScript.
 * As demais rotas usam o mesmo casco da SPA, então removem esse trecho antes da resposta para
 * não fazer Privacidade, Termos ou telas internas parecerem duplicatas da landing aos crawlers. */
function stripHomepageFallback(html: string): string {
  return html.replace(
    /<div id="root">\s*<!-- static-home:start[\s\S]*?<!-- static-home:end -->\s*<\/div>/,
    '<div id="root"></div>',
  );
}

function applyPageMeta(html: string, path: string, meta: { title: string; description: string }): string {
  const canonical = `https://eutimea.com${path}`;
  const landing = LANDING_LOCALES[path];
  const localized = landing
    ? html
        .replace(/<html lang="[^"]*"/, `<html lang="${landing.lang}"`)
        .replace(/(<meta property="og:locale" content=")[^"]*(")/, `$1${landing.ogLocale}$2`)
    : stripHreflang(html);
  return localized
    .replace(/<title>[^<]*<\/title>/, `<title>${meta.title}</title>`)
    .replace(/(<meta name="description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${meta.title}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${meta.title}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${meta.description}$2`)
    .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${canonical}$2`)
    .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${canonical}$2`);
}

/** Os alternates por idioma descrevem a landing; em outra página diriam que ela é tradução da home. */
function stripHreflang(html: string): string {
  return html.replace(/\s*<link rel="alternate" hreflang="[^"]*" href="[^"]*" \/>/g, "");
}

/** Barra final não cria página nova: /privacy/ é /privacy (a raiz fica intacta). */
function normalizePath(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function isClientRoute(path: string): boolean {
  return CLIENT_PATHS.has(path) || CLIENT_PREFIXES.some((pre) => path.startsWith(pre) && path.length > pre.length);
}

/** Apelidos em português das públicas → 301 pro caminho canônico.
 *  Redirecionar em vez de RENDERIZAR nos dois endereços: sem PAGE_META próprio, o alias herdava
 *  o <title> e o canonical da HOME — ou seja, se declarava duplicata dela e sairia do índice
 *  levando junto a autoridade do endereço certo. (Os aliases do app logado — /agenda, /escrever,
 *  /historico — já redirecionam dentro do router; estes aqui são públicos, então é no servidor.) */
// #89: endereços em pt que as pessoas digitam ou que circulavam em links antigos.
const PUBLIC_ALIASES: Record<string, string> = {
  "/novidades": "/changelog",
  "/termos": "/terms",
  "/suporte": "/support",
  "/estatisticas": "/statistics",
  "/financeiro": "/finance",
  "/hoje": "/",
  "/ajustes": "/settings",
};

// RFC 9116 — servido pelo Worker, não por asset (ver worker/securityTxt.ts: pasta com ponto
// no nome faz a camada de assets responder 500). Antes do catch-all pra não virar casco de SPA.
// Páginas do Lote Fundador: HTML do Worker, fora da SPA (preço e Pix não entram nos apps nativos).
app.route("/", founderPageRoutes);

app.get("/.well-known/security.txt", (c) =>
  c.text(SECURITY_TXT, 200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "public, max-age=3600",
  }),
);

// Universal Links e App Links só para convites. Sem configuração respondem 404.
const appLinkHeaders = { "content-type": "application/json", "cache-control": "public, max-age=3600" };
app.get("/.well-known/apple-app-site-association", (c) => {
  const body = appleAppSiteAssociation(c.env);
  return body ? c.body(JSON.stringify(body), 200, appLinkHeaders) : c.notFound();
});
app.get("/.well-known/assetlinks.json", (c) => {
  const body = androidAssetLinks(c.env);
  return body ? c.body(JSON.stringify(body), 200, appLinkHeaders) : c.notFound();
});

app.all("*", async (c) => {
  const url = new URL(c.req.url);
  const path = normalizePath(url.pathname);

  const alias = PUBLIC_ALIASES[path];
  if (alias) return c.redirect(alias, 301);

  // 1) Arquivo real (JS, CSS, fonte, imagem, robots.txt, sitemap.xml): passa direto.
  //    A Response do ASSETS vem com headers IMUTÁVEIS; re-embrulhamos numa Response mutável
  //    para o secureHeaders conseguir aplicar CSP/HSTS/X-Frame também no HTML.
  const asset = await c.env.ASSETS.fetch(c.req.raw);
  if (asset.status !== 404) {
    const res = new Response(asset.body, asset);
    // "/" chega aqui como index.html: o documento leva CORP, os demais assets não (ver abaixo).
    if (res.headers.get("content-type")?.startsWith("text/html"))
      res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return res;
  }

  // 2) Não é arquivo: serve o casco da SPA e deixa o cliente rotear.
  const known = isClientRoute(path);
  const shell = await c.env.ASSETS.fetch(new Request(new URL("/index.html", url), { headers: c.req.raw.headers }));
  const status = known ? shell.status : 404;
  const meta = PAGE_META[path];

  // Sem metadados próprios: remove a abertura estática da home antes de servir outra rota.
  if (!meta) {
    const headers = new Headers(shell.headers);
    headers.delete("content-length");
    headers.delete("etag");
    const res = new Response(stripHreflang(stripHomepageFallback(await shell.text())), { status, headers });
    if (!INDEXABLE.has(path)) res.headers.set("X-Robots-Tag", "noindex");
    res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
    return res;
  }

  // Com metadados próprios: o corpo muda, então content-length e etag do index.html deixam de
  // valer — mantê-los entregaria resposta truncada / cache errado.
  const headers = new Headers(shell.headers);
  headers.delete("content-length");
  headers.delete("etag");
  const page = applyPageMeta(stripHomepageFallback(await shell.text()), path, meta);
  const legal = legalFallback(path);
  const res = new Response(legal ? page.replace('<div id="root"></div>', `<div id="root">${legal}</div>`) : page, {
    status,
    headers,
  });
  if (!INDEXABLE.has(path)) res.headers.set("X-Robots-Tag", "noindex");
  // Só no documento HTML (#89 E2): os assets e a API seguem sem CORP, porque o app nativo os
  // carrega de outra origem (capacitor://localhost, https://localhost).
  res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  return res;
});

// O Worker roda tarefas agendadas a cada 10 minutos (wrangler.toml · [triggers]): Google Calendar,
// assinaturas de calendário, compras nativas e web push. Lembretes por e-mail estão desligados.
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (event.cron === "*/10 * * * *") {
      ctx.waitUntil(runAllGoogleCalendarSyncs(env));
      ctx.waitUntil(
        runDueSubscriptions(env).catch((err) =>
          console.error("calendar_subscriptions_cron_failed", err instanceof Error ? err.name : "unknown"),
        ),
      );
      ctx.waitUntil(reconcileNativePurchases(env));
      ctx.waitUntil(runPushReminders(env).catch((err) => console.error("push_reminders_cron_failed", err)));
    }
  },
};
