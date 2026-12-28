import { describe, expect, it } from "vitest";
import { applyMigrations, parseMigrationSql } from "./helpers/worker";

describe("parseMigrationSql", () => {
  it("preserva ponto e vírgula, comentário aparente e aspas escapadas nos textos", () => {
    expect(
      parseMigrationSql("-- seed\r\nINSERT INTO theme VALUES ('var(--cat-1); it''s green'); SELECT 'END;'; -- fim"),
    ).toEqual(["INSERT INTO theme VALUES ('var(--cat-1); it''s green')", "SELECT 'END;'"]);
  });

  it("preserva identificadores delimitados com aspas duplas, crases e colchetes", () => {
    expect(
      parseMigrationSql('SELECT "semi;--colon", "escaped"";name", `tick``;--name`, [semi;--name]; SELECT 2'),
    ).toEqual(['SELECT "semi;--colon", "escaped"";name", `tick``;--name`, [semi;--name]', "SELECT 2"]);
  });

  it("remove comentários de bloco sem juntar tokens ou interpretar seus delimitadores", () => {
    expect(parseMigrationSql("CREATE/* '; BEGIN END; */TABLE t(id TEXT); /* resto ; */")).toEqual([
      "CREATE TABLE t(id TEXT)",
    ]);
    expect(parseMigrationSql("; -- nada\n/* nem aqui; */ ;")).toEqual([]);
  });

  it("mantém o corpo inteiro do trigger com CASE aninhado e mais de uma escrita", () => {
    const trigger = `CREATE TRIGGER track AFTER UPDATE ON items BEGIN
      UPDATE clock SET version = version + 1;
      INSERT INTO versions VALUES (NEW.id, CASE WHEN NEW.active THEN CASE WHEN NEW.amount > 0 THEN 'END;' ELSE 'zero' END ELSE 'off' END);
      UPDATE items SET note = 'BEGIN; END; -- texto' WHERE id = NEW.id;
    END`;
    expect(parseMigrationSql(`${trigger}; SELECT 1;`)).toEqual([trigger, "SELECT 1"]);
  });

  it.each(["TRIGGER", "TEMP TRIGGER", "TEMPORARY TRIGGER"])(
    "reconhece CREATE %s sem depender de caixa ou comentários",
    (kind) => {
      const trigger = `create /* comentário */ ${kind.toLowerCase()} if not exists "track;END" after insert on items
      when CASE WHEN NEW.id > 0 THEN 1 ELSE 0 END
      begin
        insert into versions values (NEW.id);
        -- END; falso
      end`;
      const parsed = parseMigrationSql(`${trigger}; ${trigger};`);
      expect(parsed).toHaveLength(2);
      for (const statement of parsed) {
        expect(statement.replace(/\s+/g, " ")).toBe(
          `create ${kind.toLowerCase()} if not exists "track;END" after insert on items when CASE WHEN NEW.id > 0 THEN 1 ELSE 0 END begin insert into versions values (NEW.id); end`,
        );
      }
    },
  );

  it("não trata END usado numa instrução do corpo como fechamento do trigger", () => {
    const trigger =
      "CREATE TRIGGER track AFTER INSERT ON items BEGIN UPDATE items SET end = 1; SELECT end FROM items; END";
    expect(parseMigrationSql(`${trigger}; SELECT 2`)).toEqual([trigger, "SELECT 2"]);
  });

  it("continua separando transações SQL normais e aceita o último statement sem delimitador", () => {
    expect(parseMigrationSql("BEGIN; UPDATE items SET active = 1; COMMIT; SELECT 'CREATE TRIGGER'")).toEqual([
      "BEGIN",
      "UPDATE items SET active = 1",
      "COMMIT",
      "SELECT 'CREATE TRIGGER'",
    ]);
  });
});

describe("applyMigrations", () => {
  // Registra somente a fronteira SQL, sem iniciar Miniflare/workerd nesta suite unitária.
  function recorder() {
    const batches: string[][] = [];
    const db = {
      prepare: (sql: string) => ({ sql }),
      batch: async (statements: { sql: string }[]) => {
        batches.push(statements.map(({ sql }) => sql));
        return [];
      },
    } as unknown as D1Database;
    return { db, batches };
  }

  it("aplica somente o intervalo exclusivo/inclusivo de migrations existentes", async () => {
    const { db, batches } = recorder();
    await applyMigrations(db, { after: 52, through: 53 });
    expect(batches).toEqual([["ALTER TABLE assistant_mutations ADD COLUMN input_hash TEXT"]]);
  });

  it("não reaplica a última migration quando o intervalo está vazio", async () => {
    const { db, batches } = recorder();
    await applyMigrations(db, { after: 53, through: 53 });
    expect(batches).toEqual([]);
  });
});
