// scripts/prototype-seed.mjs — conta sintética com dados prontos para olhar o protótipo da reforma.
//
// Só fala com o servidor LOCAL (npm run dev:all) e só cria a conta prototipo@example.test no D1
// local. Nunca toca produção. Rodar de novo cria outra conta (prototipo-2, -3…) para recomeçar do
// zero sem apagar nada.
//
//   npm run prototype:seed            → conta em português
//   npm run prototype:seed -- --locale=de

const base = process.env.PROTOTYPE_BASE ?? "http://localhost:5173";
const host = new URL(base).hostname;
if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("O seed só roda contra o servidor local.");
const locale = process.argv.find((arg) => arg.startsWith("--locale="))?.slice(9) ?? "pt";
if (!["pt", "en", "es", "de", "fr", "it"].includes(locale))
  throw new Error("Idioma inválido: use pt, en, es, de, fr ou it.");
const password = "senha-sintetica-123";
const timeZone = "America/Sao_Paulo";

const words = {
  pt: {
    rhythm: "Ritmo semanal",
    walk: "Caminhar",
    read: "Ler 10 páginas",
    meditate: "Meditar",
    tasks: "Tarefas",
    principal: "Principal",
    bill: "Pagar internet",
    donate: "Separar roupas para doação",
    documents: "Enviar documentos do curso",
    list: "Casa",
    trash: "Levar o lixo",
    plants: "Regar as plantas",
    shopping: "Mercado",
    rice: "Arroz",
    beans: "Feijão",
    coffee: "Café",
    calendar: "Calendário",
    dentist: "Dentista",
    workout: "Treino (saiu na reforma)",
    session: "Inferiores",
    study: "Estudos",
    exam: "Prova de estatística",
  },
  en: {
    rhythm: "Weekly rhythm",
    walk: "Walk",
    read: "Read 10 pages",
    meditate: "Meditate",
    tasks: "Tasks",
    principal: "Main",
    bill: "Pay internet bill",
    donate: "Sort clothes to donate",
    documents: "Send course documents",
    list: "Home",
    trash: "Take out the trash",
    plants: "Water the plants",
    shopping: "Groceries",
    rice: "Rice",
    beans: "Beans",
    coffee: "Coffee",
    calendar: "Calendar",
    dentist: "Dentist",
    workout: "Workout (retired)",
    session: "Lower body",
    study: "Studies",
    exam: "Statistics exam",
  },
  es: {
    rhythm: "Ritmo semanal",
    walk: "Caminar",
    read: "Leer 10 páginas",
    meditate: "Meditar",
    tasks: "Tareas",
    principal: "Principal",
    bill: "Pagar internet",
    donate: "Separar ropa para donar",
    documents: "Enviar documentos del curso",
    list: "Casa",
    trash: "Sacar la basura",
    plants: "Regar las plantas",
    shopping: "Compras",
    rice: "Arroz",
    beans: "Frijoles",
    coffee: "Café",
    calendar: "Calendario",
    dentist: "Dentista",
    workout: "Entrenamiento (retirado)",
    session: "Tren inferior",
    study: "Estudios",
    exam: "Examen de estadística",
  },
  de: {
    rhythm: "Wochenrhythmus",
    walk: "Spazieren gehen",
    read: "10 Seiten lesen",
    meditate: "Meditieren",
    tasks: "Aufgaben",
    principal: "Haupt",
    bill: "Internetrechnung bezahlen",
    donate: "Kleidung zum Spenden sortieren",
    documents: "Kursunterlagen senden",
    list: "Zuhause",
    trash: "Müll rausbringen",
    plants: "Pflanzen gießen",
    shopping: "Einkauf",
    rice: "Reis",
    beans: "Bohnen",
    coffee: "Kaffee",
    calendar: "Kalender",
    dentist: "Zahnarzt",
    workout: "Training (entfernt)",
    session: "Unterkörper",
    study: "Studium",
    exam: "Statistikprüfung",
  },
  fr: {
    rhythm: "Rythme hebdomadaire",
    walk: "Marcher",
    read: "Lire 10 pages",
    meditate: "Méditer",
    tasks: "Tâches",
    principal: "Principal",
    bill: "Payer internet",
    donate: "Trier les vêtements à donner",
    documents: "Envoyer le dossier du cours",
    list: "Maison",
    trash: "Sortir la poubelle",
    plants: "Arroser les plantes",
    shopping: "Courses",
    rice: "Riz",
    beans: "Haricots",
    coffee: "Café",
    calendar: "Calendrier",
    dentist: "Dentiste",
    workout: "Entraînement (retiré)",
    session: "Bas du corps",
    study: "Études",
    exam: "Examen de statistiques",
  },
  it: {
    rhythm: "Ritmo settimanale",
    walk: "Camminare",
    read: "Leggere 10 pagine",
    meditate: "Meditare",
    tasks: "Attività",
    principal: "Principale",
    bill: "Pagare internet",
    donate: "Preparare abiti da donare",
    documents: "Inviare documenti del corso",
    list: "Casa",
    trash: "Portare fuori la spazzatura",
    plants: "Annaffiare le piante",
    shopping: "Spesa",
    rice: "Riso",
    beans: "Fagioli",
    coffee: "Caffè",
    calendar: "Calendario",
    dentist: "Dentista",
    workout: "Allenamento (rimosso)",
    session: "Gambe",
    study: "Studio",
    exam: "Esame di statistica",
  },
}[locale];

let cookie = "";
async function api(method, path, body) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = response.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((value) => value.split(";")[0]).join("; ");
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

// O cadastro aceita 5 pedidos por minuto: com três contas o seed passa disso e espera a janela.
async function register(account) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await api("POST", "/auth/register", account);
      return;
    } catch (error) {
      if (attempt >= 6 || !String(error).includes("rate_limited")) throw error;
      console.log("Limite de cadastros por minuto: esperando 20 s…");
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  }
}

const isoIn = (offsetDays) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(Date.now() + offsetDays * 86_400_000));

try {
  await fetch(`${base}/api/auth/me`);
} catch {
  throw new Error(
    `O servidor local não respondeu em ${base}. Rode "npm run dev:all" em outro terminal e tente de novo.`,
  );
}

// Conta nova a cada execução: prototipo@, prototipo-2@, …
let email = "";
for (let n = 1; n < 100; n += 1) {
  const candidate = n === 1 ? "prototipo@example.test" : `prototipo-${n}@example.test`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ email: candidate, password }),
  });
  if (login.status === 401 || login.status === 404 || login.status === 400) {
    email = candidate;
    break;
  }
}
if (!email) throw new Error("Não achei um e-mail livre para a conta de protótipo.");
const account = { email, password, locale, time_zone: timeZone, display_name: "Protótipo" };
// No servidor local, repetir o cadastro com a mesma senha confirma o e-mail e abre a sessão.
await register(account);
await register(account);

// Ritmo semanal com três práticas.
const { source: rhythm } = await api("POST", "/sources", {
  type: "rhythm",
  title: words.rhythm,
  config: {},
  category_ids: [],
});
const everyDay = [0, 1, 2, 3, 4, 5, 6];
const walk = (
  await api("POST", `/sources/${rhythm.id}/items`, {
    title: words.walk,
    kind: "slot",
    payload: { dow: everyDay, moment: "manha" },
  })
).item;
await api("POST", `/sources/${rhythm.id}/items`, {
  title: words.meditate,
  kind: "slot",
  payload: { dow: everyDay, moment: "manha" },
});
await api("POST", `/sources/${rhythm.id}/items`, {
  title: words.read,
  kind: "slot",
  payload: { dow: [1, 2, 3, 4, 5], moment: "noite" },
});

// Caminhar marcada ontem: a sequência de 1 dia aparece no Hoje e no Progresso, com hoje em aberto.
// (O servidor não aceita fabricar dias mais antigos pela API: a marca vale no dia em que é feita.)
for (const offset of [-1]) {
  await api("POST", "/completion/toggle", { source_key: `${rhythm.id}|${isoIn(offset)}|${walk.id}`, done: true }).catch(
    () => {},
  );
}

// Tarefas: uma de hoje, uma sem data e uma atrasada (vai para "Ficou para trás").
const { source: tasks } = await api("POST", "/sources", {
  type: "tasks",
  title: words.tasks,
  config: { sections: [{ id: "principal", label: words.principal }] },
  category_ids: [],
});
for (const [title, date] of [
  [words.bill, isoIn(0)],
  [words.donate, null],
  [words.documents, isoIn(-1)],
]) {
  await api("POST", `/sources/${tasks.id}/items`, {
    title,
    kind: "task",
    payload: { state: "active", ...(date ? { date } : {}) },
  });
}

// Uma lista e as compras.
const { source: list } = await api("POST", "/sources", {
  type: "list",
  title: words.list,
  config: {},
  category_ids: [],
});
for (const title of [words.trash, words.plants])
  await api("POST", `/sources/${list.id}/items`, { title, kind: "task", payload: {} });
const { source: shopping } = await api("POST", "/sources/from-template", {
  template_id: "shopping-list",
  title: words.shopping,
});
for (const [title, preco, qtde] of [
  [words.rice, 8.9, 1],
  [words.beans, 7.5, 2],
  [words.coffee, 16.9, 1],
]) {
  await api("POST", `/sources/${shopping.id}/items`, { title, payload: { preco, qtde } });
}

// Um compromisso hoje no calendário.
const { source: calendar } = await api("POST", "/sources", {
  type: "calendar",
  title: words.calendar,
  config: {},
  category_ids: [],
});
await api("POST", "/agenda/events", {
  source_id: calendar.id,
  title: words.dentist,
  date: isoIn(0),
  start_time: "15:00",
  end_time: "15:45",
}).catch(() => {});

// Treino saiu na reforma: a fonte existe com conteúdo e NÃO deve aparecer em nenhuma tela.
const { source: workout } = await api("POST", "/sources", {
  type: "workout",
  title: words.workout,
  config: { mode: "fixed" },
  category_ids: [],
});
await api("POST", `/sources/${workout.id}/items`, {
  title: words.session,
  kind: "session",
  payload: { dow: everyDay, entries: [] },
});
// Estudos voltou: a prova de hoje aparece no cartão do Hoje.
const { source: study } = await api("POST", "/sources", {
  type: "planner",
  title: words.study,
  config: {},
  category_ids: [],
});
await api("POST", `/sources/${study.id}/items`, {
  title: words.exam,
  kind: "study",
  payload: { date: isoIn(0), exam: true },
});

// Dois amigos sintéticos, cada um com a própria conta e um hábito: Bia marcou ontem e hoje;
// Caio só ontem (dá para cutucar). Aparecem no cartão de amigos do Hoje, no
// placar da semana e no desafio em dupla do Progresso.
const mainCookie = cookie;
const { token } = await api("POST", "/friends/invite", {});
async function friend(name, slug, offsets) {
  cookie = "";
  const friendAccount = {
    email: email.replace("prototipo", `prototipo-${slug}`),
    password,
    locale,
    time_zone: timeZone,
    display_name: name,
  };
  await register(friendAccount);
  await register(friendAccount);
  const { source } = await api("POST", "/sources", {
    type: "rhythm",
    title: words.rhythm,
    config: {},
    category_ids: [],
  });
  const item = (
    await api("POST", `/sources/${source.id}/items`, { title: words.read, kind: "slot", payload: { dow: everyDay } })
  ).item;
  for (const offset of offsets) {
    await api("POST", "/completion/toggle", {
      source_key: `${source.id}|${isoIn(offset)}|${item.id}`,
      done: true,
    }).catch(() => {});
  }
  await api("POST", "/friends/accept", { token });
  // A leitura da própria sequência grava o retrato que os amigos veem.
  await api("GET", "/completion/account-streak");
}
await friend("Bia", "bia", [-1, 0]);
await friend("Caio", "caio", [-1]);
cookie = mainCookie;
await api("GET", "/completion/account-streak");

console.log(`
Conta de protótipo pronta (só no banco local).

  Endereço:  ${base}
  E-mail:    ${email}
  Senha:     ${password}
  Idioma:    ${locale}

Ela tem um Ritmo com 3 práticas (Caminhar marcada ontem, hoje em aberto), dois
amigos (Bia já contou o dia; Caio ainda não, dá para cutucar), tarefas, uma lista, compras e um
compromisso hoje, mais um Estudos com uma prova hoje. Também tem um Treino com conteúdo, que NÃO deve
aparecer em nenhuma tela. 
`);
