import { describe, expect, it } from "vitest";
import { applyMigrations, parseMigrationSql } from "./helpers/worker";

describe("parseMigrationSql", () => {
  it("preserves semicolons, apparent comments and escaped quotes in texts", () => {
    expect(
      parseMigrationSql("-- seed\r\nINSERT INTO theme VALUES ('var(--cat-1); it''s green'); SELECT 'END;'; -- fim"),
    ).toEqual(["INSERT INTO theme VALUES ('var(--cat-1); it''s green')", "SELECT 'END;'"]);
  });

  it("preserves identifiers delimited by double quotes, backticks and brackets", () => {
    expect(
      parseMigrationSql('SELECT "semi;--colon", "escaped"";name", `tick``;--name`, [semi;--name]; SELECT 2'),
    ).toEqual(['SELECT "semi;--colon", "escaped"";name", `tick``;--name`, [semi;--name]', "SELECT 2"]);
  });

  it("removes block comments without joining tokens or interpreting their delimiters", () => {
    expect(parseMigrationSql("CREATE/* '; BEGIN END; */TABLE t(id TEXT); /* resto ; */")).toEqual([
      "CREATE TABLE t(id TEXT)",
    ]);
    expect(parseMigrationSql("; -- nada\n/* nem aqui; */ ;")).toEqual([]);
  });

  it("keeps the whole trigger body with nested CASE and more than one write", () => {
    const trigger = `CREATE TRIGGER track AFTER UPDATE ON items BEGIN
      UPDATE clock SET version = version + 1;
      INSERT INTO versions VALUES (NEW.id, CASE WHEN NEW.active THEN CASE WHEN NEW.amount > 0 THEN 'END;' ELSE 'zero' END ELSE 'off' END);
      UPDATE items SET note = 'BEGIN; END; -- texto' WHERE id = NEW.id;
    END`;
    expect(parseMigrationSql(`${trigger}; SELECT 1;`)).toEqual([trigger, "SELECT 1"]);
  });

  it.each(["TRIGGER", "TEMP TRIGGER", "TEMPORARY TRIGGER"])(
    "recognizes CREATE %s regardless of case or comments",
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

  it("does not treat an END used in a body statement as the closing of the trigger", () => {
    const trigger =
      "CREATE TRIGGER track AFTER INSERT ON items BEGIN UPDATE items SET end = 1; SELECT end FROM items; END";
    expect(parseMigrationSql(`${trigger}; SELECT 2`)).toEqual([trigger, "SELECT 2"]);
  });

  it("keeps separating normal SQL transactions and accepts the last statement without a delimiter", () => {
    expect(parseMigrationSql("BEGIN; UPDATE items SET active = 1; COMMIT; SELECT 'CREATE TRIGGER'")).toEqual([
      "BEGIN",
      "UPDATE items SET active = 1",
      "COMMIT",
      "SELECT 'CREATE TRIGGER'",
    ]);
  });
});

describe("applyMigrations", () => {
  // Records only the SQL boundary, without starting Miniflare/workerd in this unit suite.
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

  it("applies only the exclusive/inclusive range of existing migrations", async () => {
    const { db, batches } = recorder();
    await applyMigrations(db, { after: 52, through: 53 });
    expect(batches).toEqual([["ALTER TABLE assistant_mutations ADD COLUMN input_hash TEXT"]]);
  });

  it("does not reapply the last migration when the range is empty", async () => {
    const { db, batches } = recorder();
    await applyMigrations(db, { after: 53, through: 53 });
    expect(batches).toEqual([]);
  });
});
