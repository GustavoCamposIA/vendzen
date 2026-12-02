import { describe, expect, it } from "vitest";
import {
  createLeadSchema,
  decodeText,
  formatPhone,
  guessMapping,
  importMappingSchema,
  isValidCnpj,
  isValidCpf,
  mapRow,
  nextOccurrence,
  normalizePhone,
  parseCsv,
  parseDateOnly,
  rankBetween,
  rankForTop,
  validateCustomFields,
  isAppError,
} from "./index";
import { blindIndex, decryptPii, derivePiiKeys, encryptPii, generatePiiMasterKey } from "./pii";

describe("telefone", () => {
  it.each([
    ["(11) 98765-4321", "+5511987654321"],
    ["11987654321", "+5511987654321"],
    ["5511987654321", "+5511987654321"],
    ["+55 11 98765-4321", "+5511987654321"],
    ["1133334444", "+551133334444"],
    ["+1 415 555 2671", "+14155552671"],
  ])("%s → %s", (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it("rejeita lixo", () => {
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("123")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });

  it("formata brasileiro no padrão nacional", () => {
    expect(formatPhone("+5511987654321")).toBe("(11) 98765-4321");
  });
});

describe("documentos e datas", () => {
  it("valida CPF e CNPJ pelos dígitos verificadores", () => {
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("529.982.247-26")).toBe(false);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(isValidCnpj("11.222.333/0001-81")).toBe(true);
    expect(isValidCnpj("11.222.333/0001-82")).toBe(false);
  });

  it("lê datas brasileiras e ISO e recusa datas impossíveis", () => {
    expect(parseDateOnly("31/12/1990")).toBe("1990-12-31");
    expect(parseDateOnly("1990-12-31")).toBe("1990-12-31");
    expect(parseDateOnly("31/02/1990")).toBeNull();
    expect(parseDateOnly("ontem")).toBeNull();
  });
});

describe("PII (ADR 0010)", () => {
  const keys = derivePiiKeys(generatePiiMasterKey());

  it("cifra e decifra; cada cifragem é diferente", () => {
    const a = encryptPii(keys, "52998224725");
    const b = encryptPii(keys, "52998224725");
    expect(a).not.toBe(b);
    expect(a.startsWith("v1.")).toBe(true);
    expect(decryptPii(keys, a)).toBe("52998224725");
  });

  it("detecta adulteração", () => {
    const parts = encryptPii(keys, "52998224725").split(".");
    parts[3] = Buffer.from("x").toString("base64url");
    expect(() => decryptPii(keys, parts.join("."))).toThrow();
  });

  it("blind index é determinístico, separado por tipo e por chave", () => {
    expect(blindIndex(keys, "cpf", "52998224725")).toBe(blindIndex(keys, "cpf", "52998224725"));
    expect(blindIndex(keys, "cpf", "52998224725")).not.toBe(blindIndex(keys, "rg", "52998224725"));
    const other = derivePiiKeys(generatePiiMasterKey());
    expect(blindIndex(other, "cpf", "52998224725")).not.toBe(blindIndex(keys, "cpf", "52998224725"));
  });

  it("exige chave de 32 bytes", () => {
    expect(() => derivePiiKeys(Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
    expect(() => derivePiiKeys(undefined)).toThrow();
  });
});

describe("rank do kanban", () => {
  it("gera chaves ordenadas byte a byte", () => {
    const a = rankForTop(null);
    const top = rankForTop(a);
    const mid = rankBetween(top, a);
    expect([a, mid, top].sort()).toEqual([top, mid, a]);
  });

  it("não lança com vizinhos empatados", () => {
    expect(() => rankBetween("a0", "a0")).not.toThrow();
    expect(rankBetween("a0", "a0") > "a0").toBe(true);
  });
});

describe("recorrência", () => {
  it("semanal mantém a hora e avança 7 dias", () => {
    const due = new Date("2026-12-07T13:00:00Z");
    expect(nextOccurrence("FREQ=WEEKLY", due)?.toISOString()).toBe("2026-12-14T13:00:00.000Z");
  });

  it("concluída com atraso pula para a próxima depois de agora", () => {
    const due = new Date("2026-12-01T13:00:00Z");
    const now = new Date("2026-12-10T09:00:00Z");
    expect(nextOccurrence("FREQ=DAILY", due, now)?.toISOString()).toBe("2026-12-10T13:00:00.000Z");
  });

  it("regra inválida → null", () => {
    expect(nextOccurrence("FREQ=SECONDLY", new Date())).toBeNull();
  });
});

describe("campos personalizados", () => {
  const defs = [
    { key: "convenio", label: "Convênio", type: "select" as const, options: ["Amil", "Particular"], required: true },
    { key: "renda", label: "Renda", type: "number" as const, options: [], required: false },
    { key: "retorno", label: "Retorno", type: "date" as const, options: [], required: false },
  ];

  it("normaliza tipos e descarta chaves desconhecidas", () => {
    expect(validateCustomFields(defs, { convenio: "amil", renda: "2.500,50", retorno: "10/01/2027", hack: 1 })).toEqual({
      convenio: "Amil",
      renda: 2500.5,
      retorno: "2027-01-10",
    });
  });

  it("aponta obrigatório e opção inválida com o rótulo do campo", () => {
    try {
      validateCustomFields(defs, { renda: "x" });
      expect.unreachable();
    } catch (e) {
      expect(isAppError(e)).toBe(true);
      const details = (e as { details: Array<{ message: string }> }).details.map((d) => d.message);
      expect(details).toEqual(["Convênio: obrigatório", "Renda: número inválido"]);
    }
  });

  it("atualização parcial preserva o que não veio", () => {
    expect(validateCustomFields(defs, { renda: 10 }, { partial: true, current: { convenio: "Amil" } })).toEqual({
      convenio: "Amil",
      renda: 10,
    });
  });
});

describe("importação", () => {
  it("lê CSV com ponto e vírgula e Latin-1", () => {
    const bytes = new Uint8Array([...Buffer.from("Nome;Telefone\nJo", "latin1"), 0xe3, ...Buffer.from("o;11987654321\n", "latin1")]);
    const table = parseCsv(decodeText(bytes));
    expect(table).toEqual({ headers: ["Nome", "Telefone"], rows: [["João", "11987654321"]] });
  });

  it("sugere o mapeamento pelos cabeçalhos", () => {
    expect(guessMapping(["Nome completo", "Celular", "WhatsApp", "E-mail", "Convênio", "Obs"], [{ key: "convenio", label: "Convênio" }])).toEqual([
      "name",
      "phone",
      "extra_phone",
      "email",
      "custom:convenio",
      "ignore",
    ]);
  });

  it("valida o mapeamento", () => {
    expect(importMappingSchema.safeParse(["name", "phone"]).success).toBe(true);
    expect(importMappingSchema.safeParse(["phone"]).success).toBe(false);
    expect(importMappingSchema.safeParse(["name", "phone", "phone"]).success).toBe(false);
  });

  it("linha com campo opcional inválido entra com aviso; sem contato válido é recusada", () => {
    const ok = mapRow(["Ana", "11987654321", "31/02/1990"], ["name", "phone", "birth_date"]);
    expect(ok).toMatchObject({ name: "Ana", phone: "+5511987654321", birth_date: null, warnings: ["data inválida (31/02/1990)"] });
    expect(() => mapRow(["Ana", "abc"], ["name", "phone"])).toThrow(/sem telefone nem e-mail/);
  });
});

describe("schemas do CRM", () => {
  it("lead precisa de contato existente ou novo", () => {
    const base = { pipeline_id: "00000000-0000-4000-b000-00000000000a", title: "X" };
    expect(createLeadSchema.safeParse(base).success).toBe(false);
    expect(createLeadSchema.safeParse({ ...base, contact: { name: "Ana", phone: "11987654321" } }).success).toBe(true);
  });
});
