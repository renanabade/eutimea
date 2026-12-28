// worker/env.ts — bindings do Worker (ver wrangler.toml) e o contexto por requisição.

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ENV: string;
  // Workers AI é um binding de plataforma, sem chave externa. Opcional no harness/dev para que
  // a rota falhe fechada quando não estiver configurada.
  AI?: Ai;
  ASSISTANT_V2?: string;
  ASSISTANT_V2_USERS?: string;
  ASSISTANT_BUDGET_ENFORCED?: string;
  ASSISTANT_DAILY_NEURONS?: string;
  ASSISTANT_USER_DAILY_NEURONS?: string;
  ASSISTANT_FREE_TRIAL_USES?: string;
  ASSISTANT_FREE_USER_DAILY_NEURONS?: string;
  /** Web push do lembrete diário (#73): chave pública VAPID (base64url, ponto não comprimido). */
  VAPID_PUBLIC_KEY?: string;
  /** Segredo: a chave privada VAPID em JWK. Sem as duas, o web não oferece o lembrete. */
  VAPID_PRIVATE_JWK?: string;
  ASSISTANT_MONTHLY_SEARCHES?: string;
  /** "1" offers web search to the Assistant; off by default. */
  ASSISTANT_WEB_SEARCH?: string;
  ASSISTANT_MONTHLY_STEPS?: string;
  /** "1" = one-sentence acknowledgement in seconds before planning. */
  ASSISTANT_QUICK_ACK?: string;
  /** "glm" volta o Assistente ao perfil de modelos anterior; ausente usa DeepSeek. */
  ASSISTANT_MODELS?: string;
  ASSISTANT_FILES?: R2Bucket;
  ASSISTANT_WORKFLOW?: Workflow<{ userId: string; runId: string; generation: number }>;
  ASSISTANT_COORDINATOR?: DurableObjectNamespace;
  ASSISTANT_ACCOUNT_BUDGET?: DurableObjectNamespace;
  ASSISTANT_AI_REMOTE?: string;
  ASSISTANT_REMOTE_BUDGET?: Fetcher;
  // Stripe fica somente no Worker. Price ID não é segredo; as duas chaves são Workers Secrets.
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_ASSISTANT_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_GBP_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_GBP_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_EUR_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_EUR_ANNUAL_PRICE_ID?: string;
  STRIPE_ASSISTANT_USD_MONTHLY_PRICE_ID?: string;
  STRIPE_ASSISTANT_USD_ANNUAL_PRICE_ID?: string;
  // RevenueCat: chaves públicas para o SDK nativo, chave secreta só no Worker e segredo do webhook.
  REVENUECAT_IOS_PUBLIC_KEY?: string;
  REVENUECAT_ANDROID_PUBLIC_KEY?: string;
  /** "off" esconde a compra no iOS. Ausente segue as chaves. O Android ignora. */
  REVENUECAT_IOS_PURCHASES?: string;
  REVENUECAT_SECRET_KEY?: string;
  /** E-mails das contas internas (testadores de licença do Play), separados por vírgula. Só elas
   *  liberam Premium com compra de teste do Google Play em produção. */
  PLAY_TEST_PURCHASERS?: string;
  /** Domínios da equipe (com subdomínios), separados por vírgula: contas internas nas métricas. */
  INTERNAL_EMAIL_DOMAINS?: string;
  /** E-mail da conta com papel de moderador; também recebe os avisos internos. Ausente = sem área interna. */
  MOD_EMAIL?: string;
  REVENUECAT_WEBHOOK_AUTH?: string;
  REVENUECAT_IOS_MONTHLY_PRODUCT_ID?: string;
  REVENUECAT_IOS_ANNUAL_PRODUCT_ID?: string;
  REVENUECAT_ANDROID_MONTHLY_PRODUCT_ID?: string;
  REVENUECAT_ANDROID_ANNUAL_PRODUCT_ID?: string;
  // Pesquisa geral opcional do Assistente. A consulta é sempre generalizada no Worker.
  BRAVE_SEARCH_API_KEY?: string;
  // Trace passo-a-passo (decisão do modelo → tool → args → resultado) nos logs do Worker,
  // nunca o conteúdo da pessoa. Ausente em produção; "1" liga em dev/staging para depurar.
  ASSISTANT_DEBUG_TRACE?: string;
  // Test/dev escape hatch only: production and staging always run the semantic preflight.
  ASSISTANT_PREFLIGHT?: string;
  // Compatibilidade com deploys anteriores: usado somente como fallback do ciclo mensal.
  STRIPE_ASSISTANT_PRICE_ID?: string;
  // Opcionais: ausentes em dev local (ver .dev.vars.example) → os fluxos degradam de
  // propósito (e-mail vira console.log; captcha é pulado) em vez de quebrar.
  EMAIL?: SendEmail; // Cloudflare Email Service; ausente no dev local para simular o envio
  EMAIL_FROM_ADDRESS?: string; // endereço no domínio habilitado no Email Sending
  APP_URL?: string; // base pública p/ links de e-mail; ausente → http://localhost:8787
  TURNSTILE_SECRET_KEY?: string; // segredo do Turnstile — cadastro + login sob risco
  GOOGLE_CLIENT_ID?: string; // audience aceita nos ID tokens do Google Identity Services
  GOOGLE_CLIENT_IDS?: string; // audiences extras do login com Google (ex.: client iOS), separadas por vírgula
  GOOGLE_CLIENT_SECRET?: string; // OAuth code exchange do Calendar
  GOOGLE_TOKEN_KEK?: string; // base64 de 32 bytes; cifra refresh tokens do Calendar
  CALENDAR_LINK_KEK?: string; // secret (nunca var): base64 de 32 bytes; cifra os links de calendário assinados (#75)
  // Sign in with Apple. O app iOS dispensa configuração (a audience é o bundle id); a web precisa
  // do Services ID. Time, chave e .p8 só servem para trocar o código e revogar o acesso quando a
  // conta é apagada; sem eles o login funciona e nada fica guardado.
  APPLE_SERVICES_ID?: string;
  APPLE_TEAM_ID?: string;
  /** SHA-256 do certificado de assinatura do Play, separados por vírgula (#87). Não é segredo. */
  ANDROID_APP_SIGNING_SHA256?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string; // conteúdo do AuthKey_<id>.p8 (PEM)
  // Rate limit de BORDA (ver wrangler.toml). Ausente no dev local → o middleware cai no Map em memória.
  RL_LOGIN?: RateLimit;
  RL_REGISTER?: RateLimit;
  // A única rota em que o SERVIDOR sai buscando um endereço escolhido por quem pediu
  // (/agenda/ics/fetch). Sem binding, o teto contava por isolate — e é justo aqui que contar de
  // verdade importa: cada chamada é uma ida à rede em nosso nome.
  RL_ICS_FETCH?: RateLimit;
  RL_ASSISTANT?: RateLimit;
  // Cifra de CONTEÚDO no servidor (docs/ENCRYPTION.md, regime 'server'): KEK raiz em base64 de
  // 32 bytes. Embrulha a DEK por (user_id, scope) — nunca cifra conteúdo direto. Em produção entra
  // por `wrangler secret put CONTENT_KEK` (nunca no wrangler.toml, nunca no D1). AUSENTE no dev
  // local sem segredo → a cifra fica DESLIGADA e tudo continua em claro (worker/lib/contentCrypto.ts),
  // mesmo padrão dos outros opcionais acima (e-mail vira console.log, captcha é pulado).
  CONTENT_KEK?: string;
  // PÚBLICA do par de resgate (migrations/0045_kek_rescue.sql), SPKI em base64, RSA-OAEP 3072.
  // NÃO é segredo e por isso mora em [vars] no wrangler.toml, versionada de propósito: dá pra ver
  // lendo o repositório qual chave de resgate está em vigor, e trocá-la vira um commit visível.
  // Serve só pra FECHAR o envelope — a privada correspondente nunca encosta na Cloudflare
  // (scripts/gerar-chave-resgate.mjs). Ausente = DEK nova nasce sem segundo embrulho; a cifra
  // continua funcionando igual, só sem rede de segurança.
  CONTENT_KEK_RESCUE_PUB?: string;
  // Impressão digital (16 hex do SHA-256 da pública acima) gravada junto de cada embrulho de
  // resgate. Sem ela, trocar a chave de resgate deixaria linhas fechadas por chaves diferentes sem
  // como saber qual privada abre qual — e "tenta as duas" não é procedimento de resgate.
  CONTENT_KEK_RESCUE_FP?: string;
  // Protege a ativação da cifra obrigatória (POST /api/admin/crypto/activate, worker/routes/
  // adminCrypto.ts) — segredo de OPERADOR, não de usuário: não passa por sessão/cookie, só por um
  // header comparado em tempo constante (worker/lib/safeEqual.ts). Ausente = a rota nunca autoriza
  // nada (fail-closed), mesmo padrão dos outros segredos opcionais acima.
  CRYPTO_ADMIN_SECRET?: string;
  // Workflow de backfill da cifra (docs/ENCRYPTION.md, item D) — dispara só via
  // `wrangler workflows trigger`, sem rota HTTP pública (worker/workflows/cryptoBackfill.ts).
  BACKFILL_WORKFLOW?: Workflow<unknown>;
  // Lote Fundador 2027 (worker/founder). Todos por `wrangler secret put`, nunca em [vars].
  /** "1" liga; "preview" mostra as páginas com aviso e sem banner; o resto desliga. */
  FOUNDER_BATCH_ACTIVE?: string;
  FOUNDER_PIX_KEY?: string;
  /** BR Code pronto; só vale se o CRC conferir e o valor for 79.00. */
  FOUNDER_PIX_BRCODE?: string;
  FOUNDER_PIX_NAME?: string;
  FOUNDER_PIX_CITY?: string;
  /** Payment Links (https://buy.stripe.com/...). */
  FOUNDER_STRIPE_BRL_URL?: string;
  FOUNDER_STRIPE_USD_URL?: string;
  FOUNDER_SUPPORT_EMAIL?: string;
  /** Protege POST /api/admin/founder/wave. Ausente = a rota não existe. */
  FOUNDER_ADMIN_SECRET?: string;
  /** Assina os links de descadastro. Ausente = descadastro recusa e nenhum envio sai. */
  MARKETING_UNSUB_SECRET?: string;
}

/** Binding de Rate Limiting da Cloudflare (edge-backed): conta na borda inteira, não por isolate. */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Variáveis derivadas por requisição, injetadas pelo middleware de auth. */
export interface Vars {
  // userId é garantido pelas rotas atrás de requireAuth (CONTRACTS §9: escopo em todo query).
  userId: string;
}

export type AppBindings = { Bindings: Env; Variables: Vars };
