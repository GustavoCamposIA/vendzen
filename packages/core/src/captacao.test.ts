import { describe, expect, it } from "vitest";
import {
  captureFormHtml,
  extractCapture,
  flattenPayload,
  getByPath,
  isSpamSubmission,
  parseFormBody,
  stripFormMeta,
  webhookSourceCreateSchema,
} from "./captacao";

describe("parseFormBody", () => {
  it("lê campos simples, acentos e chaves repetidas", () => {
    expect(parseFormBody("nome=Jos%C3%A9+da+Silva&tags=a&tags=b")).toEqual({ nome: "José da Silva", tags: ["a", "b"] });
  });
  it("transforma colchetes em objetos (Elementor)", () => {
    expect(parseFormBody("fields%5Bname%5D%5Bvalue%5D=Ana&fields%5Bemail%5D%5Bvalue%5D=ana%40x.com")).toEqual({
      fields: { name: { value: "Ana" }, email: { value: "ana@x.com" } },
    });
  });
});

describe("caminhos", () => {
  const body = { leads: [{ name: "Rui", tags: ["x"] }], a: { b: 1 } };
  it("getByPath entende índices", () => {
    expect(getByPath(body, "leads[0].name")).toBe("Rui");
    expect(getByPath(body, "leads[1].name")).toBeUndefined();
    expect(getByPath(body, "a.b")).toBe(1);
  });
  it("flattenPayload lista as folhas com caminho", () => {
    expect(flattenPayload(body)).toEqual([
      { path: "leads[0].name", value: "Rui" },
      { path: "leads[0].tags[0]", value: "x" },
      { path: "a.b", value: "1" },
    ]);
  });
});

describe("extractCapture", () => {
  it("acha os campos pela heurística (nomes comuns em pt e en)", () => {
    const lead = extractCapture({
      nome: "Maria Souza",
      celular: "(11) 98765-4321",
      "E-mail": "MARIA@EXEMPLO.COM",
      mensagem: "Quero orçamento",
      utm_source: "google",
      tags: "site, promo ,site",
    });
    expect(lead).toMatchObject({
      name: "Maria Souza",
      phone: "(11) 98765-4321",
      email: "maria@exemplo.com",
      note: "Quero orçamento",
      tags: ["site", "promo"],
      utm: { utm_source: "google" },
    });
  });

  it("o mapeamento da fonte vence a heurística e preenche campos personalizados", () => {
    const lead = extractCapture(
      { data: { contato: { fone: "+55 21 99999-0000" } }, nome: "Errado", cliente: { nome_real: "Certo" }, plano: "Ouro" },
      { name: "cliente.nome_real", phone: "data.contato.fone", "custom.plano": "plano" },
    );
    expect(lead.name).toBe("Certo");
    expect(lead.phone).toBe("+55 21 99999-0000");
    expect(lead.custom).toEqual({ plano: "Ouro" });
  });

  it("Elementor: o nome do campo vem antes de .value", () => {
    const lead = extractCapture({ fields: { name: { value: "Ana" }, telefone: { raw_value: "11999990000" } } }, {}, "elementor");
    expect(lead.name).toBe("Ana");
    expect(lead.phone).toBe("11999990000");
  });

  it("Typeform: e-mail e telefone pelo tipo, nome pelo título do campo", () => {
    const lead = extractCapture(
      {
        form_response: {
          definition: { fields: [{ id: "f1", title: "Qual o seu nome?" }] },
          answers: [
            { type: "text", text: "Bruno", field: { id: "f1", ref: "abc" } },
            { type: "email", email: "bruno@x.com", field: { id: "f2" } },
            { type: "phone_number", phone_number: "+5511988887777", field: { id: "f3" } },
          ],
        },
      },
      {},
      "typeform",
    );
    expect(lead).toMatchObject({ name: "Bruno", email: "bruno@x.com", phone: "+5511988887777" });
  });

  it("RD Station: caminhos do modelo", () => {
    const lead = extractCapture({ leads: [{ name: "Carla", email: "c@x.com", mobile_phone: "11 91234-5678", company: "ACME" }] }, {}, "rdstation");
    expect(lead).toMatchObject({ name: "Carla", email: "c@x.com", phone: "11 91234-5678", company: "ACME" });
  });

  it("junta first_name e last_name", () => {
    expect(extractCapture({ first_name: "Ana", last_name: "Lima" }).name).toBe("Ana Lima");
  });

  it("sem nada reconhecível, tudo nulo", () => {
    expect(extractCapture({ foo: "bar" })).toMatchObject({ name: null, phone: null, email: null, tags: [] });
  });
});

describe("anti-spam do formulário", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  it("campo isca preenchido = robô", () => {
    expect(isSpamSubmission({ _hp: "http://spam" }, now)).toMatch(/isca/);
  });
  it("enviado rápido demais = robô; tempo normal passa", () => {
    expect(isSpamSubmission({ _t: String(now.getTime() - 500) }, now)).toMatch(/rápido/);
    expect(isSpamSubmission({ _t: String(now.getTime() - 10_000) }, now)).toBeNull();
    expect(isSpamSubmission({ nome: "x" }, now)).toBeNull();
  });
  it("stripFormMeta tira os campos internos", () => {
    expect(stripFormMeta({ _hp: "", _t: "1", nome: "A" })).toEqual({ nome: "A" });
  });
});

describe("formulário pronto", () => {
  it("aponta para a URL, escapa o consentimento e traz isca e tempo", () => {
    const html = captureFormHtml("https://app.test/api/capture/cap_x", 'Aceito <receber> "contato"');
    expect(html).toContain('action="https://app.test/api/capture/cap_x"');
    expect(html).toContain("Aceito &lt;receber&gt; &quot;contato&quot;");
    expect(html).toContain('name="_hp"');
    expect(html).toContain('name="_t"');
    expect(captureFormHtml("https://x", "")).not.toContain("consentimento");
  });
});

describe("webhookSourceCreateSchema", () => {
  const base = { name: "Site", pipeline_id: "00000000-0000-4000-a000-000000000001", stage_id: "00000000-0000-4000-a000-000000000002" };
  it("aplica os padrões", () => {
    expect(webhookSourceCreateSchema.parse(base)).toMatchObject({ kind: "webhook", template: "generico", lead_mode: "reaproveitar_aberto", owner_mode: "nenhum" });
  });
  it("dono fixo exige responsável; rodízio exige pessoas", () => {
    expect(webhookSourceCreateSchema.safeParse({ ...base, owner_mode: "fixo" }).success).toBe(false);
    expect(webhookSourceCreateSchema.safeParse({ ...base, owner_mode: "rodizio" }).success).toBe(false);
  });
  it("recusa destino de mapeamento desconhecido e descarta caminhos vazios", () => {
    expect(webhookSourceCreateSchema.safeParse({ ...base, mapping: { senha: "x" } }).success).toBe(false);
    expect(webhookSourceCreateSchema.parse({ ...base, mapping: { name: "a", phone: "" } }).mapping).toEqual({ name: "a" });
  });
});
