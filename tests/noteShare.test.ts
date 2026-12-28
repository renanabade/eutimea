// tests/noteShare.test.ts — CONTRATO §9 do compartilhamento de PÁGINA/PASTA do Caderno (#6).
//
// O Caderno (note_pages) guarda o dado mais íntimo do app — diário pessoal. D1 não tem
// row-level security: o escopo é do código (noteAccess). Estes testes provam o contrato falando
// HTTP de verdade com o Worker sobre um D1 efêmero: quem não tem acesso recebe NOT FOUND (a página
// alheia nunca vaza conteúdo nem confirma que existe); o membro enxerga o GALHO compartilhado e
// edita CONTEÚDO, mas não reestrutura a árvore do dono; e compartilhar uma PASTA leva junto a
// subárvore, enquanto compartilhar uma PÁGINA não abre as irmãs.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { makeHarness, type Harness, type TestUser } from "./helpers/worker";

let h: Harness;
beforeAll(async () => {
  h = await makeHarness();
});
afterAll(async () => {
  await h.dispose();
});

// --- helpers de fluxo ----------------------------------------------------------------
async function mkNode(
  owner: TestUser,
  kind: "folder" | "page",
  title: string,
  parent_id: string | null = null,
  body = "",
) {
  const r = await h.request(owner.token, "POST", "/api/writing", { kind, title, parent_id, body });
  expect(r.status, `criar ${kind} "${title}"`).toBe(201);
  return r.json.page.id as string;
}
async function invite(ownerToken: string, nodeId: string) {
  return h.request(ownerToken, "POST", `/api/writing/${nodeId}/invite`);
}
async function accept(token: string, inviteToken: string) {
  return h.request(token, "POST", `/api/invites/${inviteToken}/accept`);
}
async function tree(token: string) {
  const r = await h.request(token, "GET", "/api/writing");
  expect(r.status).toBe(200);
  return r.json.pages as any[];
}
const find = (pages: any[], id: string) => pages.find((p) => p.id === id);

/** Dono + pasta compartilhada (com 1 página dentro) + 1 membro já dentro. */
async function sharedFolderFixture() {
  const owner = await h.createUser("Dona");
  const member = await h.createUser("Convidado");
  const folder = await mkNode(owner, "folder", "Nossa casa");
  const page = await mkNode(owner, "page", "Compras da semana", folder, "leite, pão");
  const inv = await invite(owner.token, folder);
  expect(inv.status).toBe(201);
  const joined = await accept(member.token, inv.json.token);
  expect(joined.status).toBe(201);
  return { owner, member, folder, page, token: inv.json.token as string };
}

// =====================================================================================
describe("§9 · estranho nunca vê nem toca o galho compartilhado de outro", () => {
  it("pasta+página de A somem pra um estranho C (not_found, sem vazar)", async () => {
    const { folder, page } = await sharedFolderFixture();
    const c = await h.createUser("Estranho");

    // não aparecem na árvore dele
    const t = await tree(c.token);
    expect(find(t, folder)).toBeUndefined();
    expect(find(t, page)).toBeUndefined();
    // não lê membros, não edita, não apaga, não convida
    expect((await h.request(c.token, "GET", `/api/writing/${folder}/members`)).status).toBe(404);
    expect((await h.request(c.token, "PATCH", `/api/writing/${page}`, { body: "hack" })).status).toBe(404);
    expect((await h.request(c.token, "DELETE", `/api/writing/${page}`)).status).toBe(404);
    expect((await h.request(c.token, "POST", `/api/writing/${folder}/invite`)).status).toBe(404);
  });

  it("Caderno NÃO compartilhado é invisível entre contas", async () => {
    const a = await h.createUser("A");
    const b = await h.createUser("B");
    const secret = await mkNode(a, "page", "Diário", null, "medo secreto");

    expect(find(await tree(b.token), secret)).toBeUndefined();
    expect((await h.request(b.token, "PATCH", `/api/writing/${secret}`, { body: "x" })).status).toBe(404);
    expect((await h.request(b.token, "DELETE", `/api/writing/${secret}`)).status).toBe(404);
    // A segue vendo a sua, sem shared_role
    const mine = find(await tree(a.token), secret);
    expect(mine).toBeDefined();
    expect(mine.shared_role).toBeUndefined();
  });

  it("a MINHA página com convidados volta marcada (shared_role='owner') — a coluna precisa saber", async () => {
    const { owner, folder, page } = await sharedFolderFixture();
    const t = await tree(owner.token);
    // a raiz que EU dividi ganha a marca; o que está DENTRO dela não (a marca é do galho, não da
    // subárvore — senão a coluna encheria de sinal repetido)
    expect(find(t, folder).shared_role).toBe("owner");
    expect(find(t, page).shared_role).toBeUndefined();
    // e ela continua sendo minha de verdade: nada de shared_root (isso é galho de OUTRA conta)
    expect(find(t, folder).shared_root).toBeUndefined();
  });
});

// =====================================================================================
describe("membro · enxerga o galho e edita CONTEÚDO, não a ESTRUTURA do dono", () => {
  it("vê a pasta compartilhada (shared_root) e a página dentro, e edita o corpo", async () => {
    const { owner, member, folder, page } = await sharedFolderFixture();
    const t = await tree(member.token);

    const f = find(t, folder);
    expect(f).toBeDefined();
    expect(f.shared_role).toBe("member");
    expect(f.shared_root).toBe(true); // é a raiz do galho → "Compartilhado comigo"
    const p = find(t, page);
    expect(p).toBeDefined();
    expect(p.shared_role).toBe("member");
    expect(p.shared_root).toBeUndefined(); // descendente, não é raiz

    // edita o CONTEÚDO da página do galho
    const edit = await h.request(member.token, "PATCH", `/api/writing/${page}`, { body: "leite, pão, ovos" });
    expect(edit.status).toBe(200);
    // o dono vê a edição
    const ownerSees = find(await tree(owner.token), page);
    expect(ownerSees?.body).toBe("leite, pão, ovos");
  });

  it("membro NÃO move, NÃO reordena, NÃO apaga o nó do dono (403), e NÃO apaga a raiz", async () => {
    const { member, folder, page } = await sharedFolderFixture();
    // mover o nó do dono → proibido
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { parent_id: null })).status).toBe(403);
    // reordenar → proibido
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { position: 5 })).status).toBe(403);
    // apagar a página do dono → proibido
    expect((await h.request(member.token, "DELETE", `/api/writing/${page}`)).status).toBe(403);
    // apagar a pasta-raiz compartilhada → proibido (o membro "sai", não destrói)
    expect((await h.request(member.token, "DELETE", `/api/writing/${folder}`)).status).toBe(403);
  });

  it("membro CRIA página dentro do galho — ela nasce no espaço do DONO e os dois a veem", async () => {
    const { owner, member, folder } = await sharedFolderFixture();

    // acrescentar um item à rotina que os dois dividem é uso comum, não gestão de estrutura
    const nova = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: folder,
      title: "Feira",
      body: "tomate, alface",
    });
    expect(nova.status).toBe(201);
    expect(nova.json.page.shared_role).toBe("member"); // já volta marcada como do galho

    const id = nova.json.page.id as string;
    // o DONO vê a página na árvore dele, com o conteúdo que o convidado escreveu
    const doDono = find(await tree(owner.token), id);
    expect(doDono).toBeDefined();
    expect(doDono.title).toBe("Feira");
    expect(doDono.body).toBe("tomate, alface");
    // e o convidado continua vendo como galho compartilhado (não virou página solta dele)
    const doMembro = find(await tree(member.token), id);
    expect(doMembro.shared_role).toBe("member");
    expect(doMembro.parent_id).toBe(folder);
  });

  it("membro APAGA o que ele mesmo criou (0042) — mas não depois que ela ganha filha", async () => {
    const { owner, member, folder } = await sharedFolderFixture();

    const nova = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: folder,
      title: "Feira",
    });
    const id = nova.json.page.id as string;
    expect(nova.json.page.shared_mine).toBe(true); // já volta autorizando a lixeira na tela

    // o DONO pendura uma página DENTRO da que o convidado criou → apagar cascatearia texto dele
    const dentro = await mkNode(owner, "page", "Lista do mês", id, "arroz");
    expect((await h.request(member.token, "DELETE", `/api/writing/${id}`)).status).toBe(403);
    // o dono tira a dele; agora o convidado desfaz a própria criação
    expect((await h.request(owner.token, "DELETE", `/api/writing/${dentro}`)).status).toBe(200);
    expect((await h.request(member.token, "DELETE", `/api/writing/${id}`)).status).toBe(200);
    expect(find(await tree(owner.token), id)).toBeUndefined(); // sumiu também pro dono
  });

  it("membro NÃO cria fora do galho: pai de outra conta sem acesso → 422", async () => {
    const { member } = await sharedFolderFixture();
    // uma página do dono que NÃO está no galho compartilhado
    const outro = await h.createUser("Estranha");
    const alheia = await h.request(outro.token, "POST", "/api/writing", { kind: "page", title: "Cofre" });
    expect(alheia.status).toBe(201);

    const tentativa = await h.request(member.token, "POST", "/api/writing", {
      kind: "page",
      parent_id: alheia.json.page.id,
      title: "invasão",
    });
    expect(tentativa.status).toBe(422);
    expect(tentativa.json).toEqual({ error: "invalid_parent" });
  });

  it("membro NÃO gere convites/membros (só o dono)", async () => {
    const { member, folder } = await sharedFolderFixture();
    expect((await h.request(member.token, "POST", `/api/writing/${folder}/invite`)).status).toBe(404);
    expect((await h.request(member.token, "GET", `/api/writing/${folder}/invite`)).status).toBe(404);
    // mas VÊ os membros (tem acesso ao galho)
    const mem = await h.request(member.token, "GET", `/api/writing/${folder}/members`);
    expect(mem.status).toBe(200);
    expect(mem.json.members.length).toBe(2);
    expect(mem.json.members.every((m: any) => !("email" in m))).toBe(true); // nunca e-mail
  });
});

// =====================================================================================
describe("granularidade do compartilhamento · pasta leva a subárvore; página não abre irmãs", () => {
  it("compartilhar uma PÁGINA não expõe as irmãs nem a pasta-mãe", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amigo");
    const folder = await mkNode(owner, "folder", "Projetos");
    const shared = await mkNode(owner, "page", "Aberta", folder, "ok");
    const sibling = await mkNode(owner, "page", "Privada", folder, "segredo");

    const inv = await invite(owner.token, shared);
    await accept(member.token, inv.json.token);

    const t = await tree(member.token);
    expect(find(t, shared)).toBeDefined(); // vê a página compartilhada
    expect(find(t, folder)).toBeUndefined(); // NÃO vê a pasta-mãe
    expect(find(t, sibling)).toBeUndefined(); // NÃO vê a irmã
    // e não alcança a irmã diretamente
    expect((await h.request(member.token, "PATCH", `/api/writing/${sibling}`, { body: "x" })).status).toBe(404);
  });

  it("compartilhar uma PASTA leva junto uma subpágina criada DEPOIS do convite", async () => {
    const { owner, member, folder } = await sharedFolderFixture();
    const late = await mkNode(owner, "page", "Adicionada depois", folder, "nova");
    const t = await tree(member.token);
    expect(find(t, late)).toBeDefined(); // o galho é dinâmico (subtree recursivo)
    expect(find(t, late).shared_role).toBe("member");
  });
});

// =====================================================================================
describe("convite · idempotente, unificado com /convite, e o membro pode SAIR", () => {
  it("aceitar 2× não duplica; o dono aceitando o próprio é no-op; alvo = /writing", async () => {
    const owner = await h.createUser("Dono");
    const member = await h.createUser("Amigo");
    const folder = await mkNode(owner, "folder", "Casa");
    const inv = await invite(owner.token, folder);

    const first = await accept(member.token, inv.json.token);
    expect(first.status).toBe(201);
    expect(first.json.joined).toBe(true);
    expect(first.json.target).toBe("/writing");
    const again = await accept(member.token, inv.json.token);
    expect(again.json.joined).toBe(false); // idempotente
    const ownerAccept = await accept(owner.token, inv.json.token);
    expect(ownerAccept.json.joined).toBe(false); // dono não vira membro de si

    // prévia unificada (/invites/:token) resolve o convite de Caderno com target
    const prev = await h.request(member.token, "GET", `/api/invites/${inv.json.token}`);
    expect(prev.status).toBe(200);
    expect(prev.json.invite.target).toBe("/writing");
    expect(prev.json.invite.already).toBe(true);
  });

  it("membro que SAI perde o acesso na hora (not_found depois)", async () => {
    const { member, folder, page } = await sharedFolderFixture();
    // sai (remove a própria membership)
    const leave = await h.request(member.token, "DELETE", `/api/writing/${folder}/members/${member.id}`);
    expect(leave.status).toBe(200);
    // agora o galho sumiu e ele não alcança mais a página
    expect(find(await tree(member.token), folder)).toBeUndefined();
    expect((await h.request(member.token, "PATCH", `/api/writing/${page}`, { body: "x" })).status).toBe(404);
  });

  it("token forjado/expirado → invite_invalid, sem vazar", async () => {
    const stranger = await h.createUser("X");
    const prev = await h.request(stranger.token, "GET", "/api/invites/naoexisteforjado");
    expect(prev.status).toBe(404);
    expect(prev.json.error).toBe("invite_invalid");
    const acc = await accept(stranger.token, "naoexisteforjado");
    expect(acc.status).toBe(404);
  });
});
