// scripts/prototype-seed.mjs: synthetic account with ready data for looking at the redesign prototype.
//
// It only talks to the LOCAL server (npm run dev:all) and only creates the account prototipo@example.test in
// local D1. It never touches production. Running it again creates another account (prototipo-2, -3…) to start
// from scratch without deleting anything.
//
//   npm run prototype:seed → account in Portuguese
//   npm run prototype:seed -- --locale=de

const base = process.env.PROTOTYPE_BASE ?? "http://localhost:5173";
const host = new URL(base).hostname;
if (!["localhost", "127.0.0.1"].includes(host)) throw new Error("The seed only runs against the local server.");
const locale = process.argv.find((arg) => arg.startsWith("--locale="))?.slice(9) ?? "pt";
if (!["pt", "en", "es", "de", "fr", "it"].includes(locale))
  throw new Error("Invalid language: use pt, en, es, de, fr or it.");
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

// Sign-up accepts 5 requests per minute: with three accounts the seed exceeds that and waits out the window.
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
    `The local server did not answer at ${base}. Run "npm run dev:all" in another terminal and try again.`,
  );
}

// New account on each run: prototipo@, prototipo-2@, …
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
if (!email) throw new Error("No free email found for the prototype account.");
const account = { email, password, locale, time_zone: timeZone, display_name: "Protótipo" };
// On the local server, repeating sign-up with the same password confirms the email and opens the session.
await register(account);
await register(account);

// Weekly Rhythm with three practices.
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

// Walking checked yesterday: the 1-day streak shows on Today and Progress, with today still open.
// (The server does not allow fabricating older days through the API: the check counts on the day it is made.)
for (const offset of [-1]) {
  await api("POST", "/completion/toggle", { source_key: `${rhythm.id}|${isoIn(offset)}|${walk.id}`, done: true }).catch(
    () => {},
  );
}

// Tasks: one for today, one without a date and one overdue (goes to "Ficou para trás").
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

// One list and the shopping items.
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

// One appointment today on the calendar.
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

// Workout left in the redesign: the source exists with content and must NOT appear on any screen.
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
// Studies is back: today's exam appears on the Today card.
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

// Two synthetic friends, each with their own account and one habit: Bia checked yesterday and today;
// Caio only yesterday (can be nudged). They appear on the Today friends card, on the
// weekly leaderboard and in the Progress duo challenge.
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
  // Reading your own streak writes the snapshot that friends see.
  await api("GET", "/completion/account-streak");
}
await friend("Bia", "bia", [-1, 0]);
await friend("Caio", "caio", [-1]);
cookie = mainCookie;
await api("GET", "/completion/account-streak");

console.log(`
Prototype account ready (local database only).

  Address:   ${base}
  Email:     ${email}
  Password:  ${password}
  Language:  ${locale}

It has a Rhythm with 3 practices (walking checked yesterday, open today), two friends (Bia
has already counted the day; Caio has not), tasks, a list, shopping and an event today, plus
Studies with an exam today. It also has a Workout with content, which must NOT appear on any
screen. 
`);
