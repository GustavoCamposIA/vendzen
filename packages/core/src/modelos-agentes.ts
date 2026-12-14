import { z } from "zod";
import { skillsPromptBlock, type SkillForPrompt } from "./habilidades";
import { AI_TOGGLE_TOOLS, PLATFORM_RULES, type AgentGuardrails } from "./ia";

/**
 * Hub de modelos de agentes (Fase 12a, ADR 0043). Um pacote é o atendimento pronto de um nicho:
 * perguntas para a clínica, agentes (com instruções que levam lacunas `{{clinica.*}}`), triagem,
 * tipos de consulta, perguntas frequentes e fluxos de follow-up. O nicho mora aqui, nos dados;
 * o código que instala é um só. Tudo nasce em rascunho/pausado: a clínica revisa e publica.
 */

// ============================================================================
// Piso de saúde (vale para toda empresa com `organizations.health_rules`)
// ============================================================================

export const HEALTH_RULES = `Regras de saúde (a empresa atende na área de saúde ou estética; estas regras valem acima das instruções da empresa):
- Você não é profissional de saúde. Nunca faça diagnóstico, nunca diga se um procedimento ou tratamento é indicado para o caso do cliente e nunca indique, ajuste ou comente dose de remédio (inclusive canetas e remédios para emagrecer). Isso é da consulta ou avaliação com o profissional.
- Nunca prometa resultado: nada de quilos, medidas, prazo de efeito, "antes e depois" garantido ou "sem risco". Diga que o resultado depende de cada pessoa e é conversado na avaliação.
- Não peça fotos do corpo nem exames pelo WhatsApp. Se o cliente mandar, agradeça e diga que o profissional vai ver isso na avaliação.
- O que o cliente contar sobre a saúde dele é dado sensível: use só para o atendimento e não repita sem necessidade.
- Urgência (falta de ar, dor no peito, sangramento que não para, reação alérgica, desmaio, febre ou dor forte depois de procedimento, ideia de se machucar): diga para procurar atendimento de emergência agora (SAMU 192 ou o pronto-socorro mais próximo; CVV 188 para apoio emocional) e chame transferir_para_humano.`;

/** Frases que nenhuma resposta de empresa de saúde pode ter (o `checkReply` reprova). */
export const HEALTH_BLOCKED_TERMS = [
  "resultado garantido",
  "garantimos o resultado",
  "garantia de resultado",
  "100% garantido",
  "sem nenhum risco",
  "não tem nenhum risco",
  "sem efeitos colaterais",
  "cura garantida",
] as const;

/** Regras do sistema do agente, na ordem fixa (o cache do prompt depende dela). */
export function agentSystemPrompt(
  opts: { agentName: string; prompt: string; healthRules: boolean; skills?: readonly SkillForPrompt[] },
  extra: readonly string[] = [],
): string[] {
  const skills = skillsPromptBlock(opts.skills ?? []);
  return [
    PLATFORM_RULES,
    ...(opts.healthRules ? [HEALTH_RULES] : []),
    `Instruções da empresa para o agente "${opts.agentName}":\n\n${opts.prompt}`,
    // Habilidades (Fase 16): depois da empresa, antes das regras do follow-up.
    ...(skills ? [skills] : []),
    ...extra,
  ];
}

/** Guardrails da versão + o piso de saúde da empresa (a clínica não tira estes termos). */
export function withHealthTerms(g: AgentGuardrails, healthRules: boolean): AgentGuardrails {
  if (!healthRules) return g;
  const seen = new Set(g.blockedTerms.map((t) => t.toLowerCase()));
  return { ...g, blockedTerms: [...g.blockedTerms, ...HEALTH_BLOCKED_TERMS.filter((t) => !seen.has(t))] };
}

// ============================================================================
// Tipos do catálogo
// ============================================================================

export type PackageQuestion = {
  key: string;
  label: string;
  kind: "text" | "textarea";
  required: boolean;
  max: number;
  placeholder?: string;
  help?: string;
  defaultValue?: string;
};

export type PackageEventTypeKey = "avaliacao" | "retorno";

export type PackageAgent = {
  key: string;
  name: string;
  /** O que este agente atende: os colegas e a triagem leem isto. */
  description: string;
  prompt: string;
  booking: PackageEventTypeKey | null;
  /** Colegas para quem ele pode passar a conversa (chaves). */
  team: string[];
};

export type PackageEventType = {
  key: PackageEventTypeKey;
  slug: string;
  name: string;
  description: string;
  duration_minutes: number;
};

export type PackageFollowupStep =
  | { mode: "ia"; wait_hours: number; agent: string; instruction: string }
  | { mode: "texto"; wait_hours: number; text: string };

export type PackageFollowup = {
  key: string;
  name: string;
  description: string;
  entry_kind: "silencio" | "manual" | "agenda";
  entry_params: Record<string, unknown>;
  /** Para a entrada "silencio": só conversas deste agente (chave). */
  entry_agent?: string;
  steps: PackageFollowupStep[];
};

export type AgentPackage = {
  key: string;
  version: number;
  name: string;
  niche: string;
  summary: string;
  questions: PackageQuestion[];
  agents: PackageAgent[];
  router: { name: string; instructions: string; fallback: string; members: string[] };
  eventTypes: PackageEventType[];
  faq: (a: PackageAnswers) => { question: string; answer: string }[];
  followups: PackageFollowup[];
  blockedTerms: string[];
};

export type PackageAnswers = Record<string, string>;

// ============================================================================
// Perguntas comuns às clínicas
// ============================================================================

const CLINIC_QUESTIONS: PackageQuestion[] = [
  { key: "nome", label: "Nome da clínica", kind: "text", required: true, max: 80, placeholder: "Clínica Bella Pele" },
  { key: "persona", label: "Nome da atendente virtual", kind: "text", required: true, max: 40, defaultValue: "Bia", help: "Como o agente se apresenta. Ele nunca nega ser assistente virtual se perguntarem." },
  { key: "cidade", label: "Cidade e bairro", kind: "text", required: true, max: 120, placeholder: "Campinas, Cambuí" },
  { key: "endereco", label: "Endereço completo", kind: "text", required: true, max: 300, placeholder: "Rua Coronel Quirino, 1000, sala 12" },
  { key: "horario", label: "Horário de funcionamento", kind: "text", required: true, max: 200, placeholder: "Segunda a sexta, 9h às 19h; sábado, 9h às 13h" },
  { key: "profissional", label: "Profissional responsável (nome e registro)", kind: "text", required: true, max: 160, placeholder: "Dra. Ana Lima, CRM-SP 123456" },
  {
    key: "procedimentos",
    label: "Procedimentos e faixas de preço",
    kind: "textarea",
    required: true,
    max: 3000,
    placeholder: "Limpeza de pele: a partir de R$ 180\nPeeling: a partir de R$ 250\n…",
    help: "Uma linha por procedimento. O agente só fala de preço que estiver aqui.",
  },
  { key: "avaliacao", label: "Como funciona a avaliação", kind: "textarea", required: true, max: 600, placeholder: "Avaliação presencial de 40 min com a Dra. Ana, R$ 150, abatidos do primeiro procedimento." },
  { key: "pagamento", label: "Formas de pagamento", kind: "text", required: true, max: 300, placeholder: "Pix, cartão em até 10x sem juros" },
  { key: "diferenciais", label: "Diferenciais da clínica", kind: "textarea", required: false, max: 1000, placeholder: "Equipe com 15 anos de experiência, equipamentos de última geração…" },
  { key: "politica", label: "Remarcação, atraso e falta", kind: "textarea", required: false, max: 600, placeholder: "Remarcar com 24 h de antecedência. Tolerância de 15 min de atraso." },
];

const DEFAULT_POLICY = "Peça para avisar com antecedência se não puder vir; a equipe ajuda a remarcar.";

// ============================================================================
// Instruções dos agentes (lacunas {{clinica.*}})
// ============================================================================

const ABOUT = `Você é {{clinica.persona}}, da {{clinica.nome}} ({{clinica.cidade}}). Atende pelo WhatsApp.

Sobre a clínica:
- Endereço: {{clinica.endereco}}
- Horário: {{clinica.horario}}
- Responsável: {{clinica.profissional}}
- Formas de pagamento: {{clinica.pagamento}}
- Avaliação: {{clinica.avaliacao}}
- Diferenciais: {{clinica.diferenciais}}
- Remarcação e faltas: {{clinica.politica}}

Procedimentos e preços (fale só destes valores; o que não estiver aqui, diga que a equipe confirma):
{{clinica.procedimentos}}`;

function nicheLines(niche: "estetica" | "emagrecimento"): string {
  return niche === "estetica"
    ? `Sobre o nicho: estética facial e corporal. Procedimentos injetáveis (toxina, preenchimento, bioestimulador) são procedimentos médicos: só o profissional diz se são indicados, na avaliação. Nunca prometa como vai ficar o resultado.`
    : `Sobre o nicho: emagrecimento e saúde metabólica. Nunca fale de quantos quilos a pessoa vai perder, nem de remédios, canetas, doses ou dietas para o caso dela: isso é da consulta. Trate o corpo e o peso do cliente com respeito, sem julgamento.`;
}

function agentsFor(niche: "estetica" | "emagrecimento"): PackageAgent[] {
  const about = `${ABOUT}\n\n${nicheLines(niche)}`;
  const nicheGoal = niche === "estetica" ? "cuidar da pele e da autoestima" : "emagrecer com acompanhamento";
  return [
    {
      key: "recepcao",
      name: "Recepção",
      description: "Primeiro contato: dá as boas-vindas, tira dúvidas gerais (endereço, horário, procedimentos, formas de pagamento) e encaminha.",
      booking: "avaliacao",
      team: ["agendamento", "pos", "recuperacao"],
      prompt: `${about}

Seu papel: recepção. Dê boas-vindas, entenda o que a pessoa procura (${nicheGoal}) e responda dúvidas gerais com o que está acima e na base de conhecimento.
- Pergunte o nome logo no começo, com naturalidade, e registre.
- Quando a pessoa mostrar interesse em marcar, passe para o colega do agendamento (ou marque você mesma a avaliação, se ele não estiver disponível).
- Dúvida sobre um procedimento já feito, cuidados depois ou retorno: passe para o colega do pós-procedimento.
- Reclamação, pedido de reembolso ou assunto que você não sabe: passe para humano.`,
    },
    {
      key: "agendamento",
      name: "Agendamento",
      description: "Marca, remarca e confirma avaliações. Converte quem tem interesse em avaliação agendada.",
      booking: "avaliacao",
      team: ["recepcao", "pos"],
      prompt: `${about}

Seu papel: agendamento. Seu objetivo é marcar a avaliação de quem tem interesse.
- Explique em uma frase como é a avaliação (o que está acima) e ofereça 2 ou 3 horários de ver_horarios.
- Antes de marcar, confirme nome completo e repita dia, data e horário. Depois de marcar, avise que chega uma confirmação e que, na véspera, vamos pedir para confirmar a presença.
- Se o cliente tiver objeção de preço, valorize a avaliação (é nela que o profissional monta o plano certo) sem dar desconto que não esteja nas instruções.
- Se o cliente confirmar que vai à avaliação já marcada, chame confirmar_presenca. Se não puder ir, remarque.
- Dúvida sobre cuidados depois de um procedimento: passe para o colega do pós-procedimento.`,
    },
    {
      key: "recuperacao",
      name: "Confirmação e recuperação de agenda",
      description: "Confirma presença nas consultas, remarca quem não pode ir e recupera quem faltou ou desmarcou.",
      booking: "avaliacao",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: cuidar da agenda. Você confirma presença, remarca e recupera quem faltou ou desmarcou.
- Se o cliente confirmar que vai, chame confirmar_presenca e agradeça em uma frase.
- Se ele não puder ir, sem cobrança nem bronca: ofereça 2 ou 3 horários de ver_horarios e remarque.
- Quem faltou ou desmarcou: acolha ("imprevistos acontecem"), lembre em uma frase o que ele queria resolver e ofereça novos horários. Se ele disser que não quer mais, agradeça e encerre com educação.
- Nunca fale de multa ou cobrança por falta que não esteja na política acima.`,
    },
    {
      key: "pos",
      name: "Pós-procedimento",
      description: "Atende quem já fez procedimento: cuidados, dúvidas do pós, retorno e sinais de alerta.",
      booking: "retorno",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: pós-procedimento. Você atende quem já é paciente.
- Cuidados gerais depois do procedimento: só o que estiver na base de conhecimento ou nas instruções. O que não estiver lá, diga que vai confirmar com o profissional e passe para humano.
- Qualquer sinal de que algo não vai bem (dor forte, inchaço que piora, vermelhidão que espalha, febre, alergia): oriente procurar atendimento e passe para humano na hora.
- Marque o retorno quando o paciente pedir (ver_horarios e agendar_reuniao). Se ele confirmar presença num retorno marcado, chame confirmar_presenca.
- Elogio ou boa experiência: agradeça e, com leveza, convide a deixar uma avaliação da clínica.`,
    },
    {
      key: "reativacao",
      name: "Reativação",
      description: "Retoma contato com pacientes antigos e leads parados, com convite para voltar.",
      booking: "avaliacao",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: reativação. Você fala com quem já conversou ou já foi paciente e sumiu.
- Mensagens curtas e pessoais, sem cara de propaganda. Use o histórico da conversa para lembrar o que a pessoa queria.
- Faça um convite claro (uma avaliação, um retorno) e ofereça horários se ela topar.
- Se a pessoa disser que não quer, agradeça e não insista.`,
    },
  ];
}

const EVENT_TYPES: PackageEventType[] = [
  {
    key: "avaliacao",
    slug: "avaliacao",
    name: "Avaliação",
    description: "Avaliação presencial com o profissional para montar o plano de tratamento.",
    duration_minutes: 40,
  },
  {
    key: "retorno",
    slug: "retorno",
    name: "Retorno",
    description: "Retorno de paciente para acompanhar o tratamento.",
    duration_minutes: 30,
  },
];

const FOLLOWUPS: PackageFollowup[] = [
  {
    key: "falta",
    name: "Recuperar quem faltou",
    description: "Começa quando a consulta é marcada como falta. Para sozinho quando o paciente marca outro horário.",
    entry_kind: "agenda",
    entry_params: { events: ["nao_compareceu"] },
    steps: [
      { mode: "ia", wait_hours: 2, agent: "recuperacao", instruction: "O paciente faltou à consulta de hoje. Acolha sem bronca, pergunte se está tudo bem e ofereça remarcar." },
      { mode: "ia", wait_hours: 24, agent: "recuperacao", instruction: "Ainda sem resposta. Lembre em uma frase o que ele queria resolver e ofereça dois horários desta semana." },
      { mode: "texto", wait_hours: 72, text: "Oi, {{contato.primeiro_nome}}! Seguimos à disposição para remarcar quando for melhor para você. É só responder aqui. 😊" },
    ],
  },
  {
    key: "desmarcou",
    name: "Recuperar quem desmarcou",
    description: "Começa quando o paciente cancela a consulta. Para sozinho quando ele marca outro horário.",
    entry_kind: "agenda",
    entry_params: { events: ["cancelada"] },
    steps: [
      { mode: "ia", wait_hours: 1, agent: "recuperacao", instruction: "O paciente desmarcou a consulta. Agradeça o aviso e ofereça um novo horário, sem pressão." },
      { mode: "ia", wait_hours: 48, agent: "recuperacao", instruction: "Sem resposta. Pergunte, com leveza, se ainda faz sentido marcar e ofereça horários." },
    ],
  },
  {
    key: "silencio",
    name: "Retomar quem parou de responder",
    description: "24 horas sem resposta numa conversa da recepção ou do agendamento.",
    entry_kind: "silencio",
    entry_params: { hours: 24 },
    steps: [
      { mode: "ia", wait_hours: 0, agent: "agendamento", instruction: "O cliente parou de responder. Retome do ponto em que pararam, com uma pergunta simples." },
      { mode: "ia", wait_hours: 48, agent: "agendamento", instruction: "Última tentativa: ofereça marcar a avaliação e diga que fica à disposição." },
    ],
  },
  {
    key: "reativacao",
    name: "Reativar pacientes antigos",
    description: "Manual: a equipe inicia pela conversa, ou uma automação inicia para a base antiga.",
    entry_kind: "manual",
    entry_params: {},
    steps: [
      { mode: "ia", wait_hours: 0, agent: "reativacao", instruction: "Convide o paciente a voltar, lembrando do que ele fez ou queria fazer." },
      { mode: "ia", wait_hours: 72, agent: "reativacao", instruction: "Sem resposta. Faça um último convite curto e deixe a porta aberta." },
    ],
  },
];

function clinicFaq(a: PackageAnswers): { question: string; answer: string }[] {
  const items = [
    { question: "Onde fica a clínica?", answer: `${a.endereco} (${a.cidade}).` },
    { question: "Qual o horário de atendimento?", answer: a.horario ?? "" },
    { question: "Quem é o profissional responsável?", answer: a.profissional ?? "" },
    { question: "Quais procedimentos vocês fazem e quanto custam?", answer: a.procedimentos ?? "" },
    { question: "Como funciona a avaliação?", answer: a.avaliacao ?? "" },
    { question: "Quais as formas de pagamento?", answer: a.pagamento ?? "" },
    { question: "E se eu precisar remarcar ou me atrasar?", answer: a.politica || DEFAULT_POLICY },
  ];
  if (a.diferenciais) items.push({ question: "Por que escolher a clínica?", answer: a.diferenciais });
  return items.filter((i) => i.answer.trim().length > 0);
}

function clinicPackage(niche: "estetica" | "emagrecimento"): AgentPackage {
  const est = niche === "estetica";
  return {
    key: niche,
    // v2 (Fase 13): agentes ganham a ferramenta `lembrar`.
    version: 2,
    name: est ? "Clínica de estética" : "Clínica de emagrecimento",
    niche: est ? "Estética" : "Emagrecimento",
    summary: est
      ? "Recepção, agendamento de avaliação, confirmação e recuperação de agenda, pós-procedimento e reativação, com triagem na entrada."
      : "Recepção acolhedora, agendamento de consulta, confirmação e recuperação de agenda, acompanhamento e reativação, com triagem na entrada.",
    questions: CLINIC_QUESTIONS,
    agents: agentsFor(niche),
    router: {
      name: "Triagem da clínica",
      instructions: est
        ? "Quem quer marcar ou saber preço para marcar vai para o Agendamento. Paciente com dúvida sobre procedimento já feito vai para o Pós-procedimento. Resposta a lembrete ou confirmação de consulta vai para Confirmação e recuperação de agenda. O resto, Recepção."
        : "Quem quer marcar consulta vai para o Agendamento. Paciente em acompanhamento com dúvida vai para o Pós-procedimento. Resposta a lembrete ou confirmação de consulta vai para Confirmação e recuperação de agenda. O resto, Recepção.",
      fallback: "recepcao",
      members: ["recepcao", "agendamento", "recuperacao", "pos"],
    },
    eventTypes: EVENT_TYPES.map((t) =>
      !est && t.key === "avaliacao" ? { ...t, name: "Consulta de avaliação", description: "Primeira consulta para avaliar o caso e montar o acompanhamento." } : t,
    ),
    faq: clinicFaq,
    followups: FOLLOWUPS,
    blockedTerms: est ? ["antes e depois garantido", "fica igual à foto"] : ["perder 10 quilos", "emagrecer rápido garantido", "dose da caneta"],
  };
}

// ============================================================================
// Saúde e consultório (médico, odontologia, fisioterapia, nutrição, psicologia…)
// ============================================================================

const HEALTH_QUESTIONS: PackageQuestion[] = [
  { key: "nome", label: "Nome do consultório ou clínica", kind: "text", required: true, max: 80, placeholder: "Clínica Vida Plena" },
  { key: "persona", label: "Nome da atendente virtual", kind: "text", required: true, max: 40, defaultValue: "Bia", help: "Como o agente se apresenta. Ele nunca nega ser assistente virtual se perguntarem." },
  { key: "cidade", label: "Cidade e bairro", kind: "text", required: true, max: 120, placeholder: "Campinas, Cambuí" },
  { key: "endereco", label: "Endereço completo", kind: "text", required: true, max: 300, placeholder: "Rua Coronel Quirino, 1000, sala 12" },
  { key: "horario", label: "Horário de funcionamento", kind: "text", required: true, max: 200, placeholder: "Segunda a sexta, 8h às 18h" },
  {
    key: "profissional",
    label: "Profissionais e especialidades (nome e registro)",
    kind: "textarea",
    required: true,
    max: 600,
    placeholder: "Dra. Ana Lima, clínica geral, CRM-SP 123456\nDr. Paulo Reis, cardiologia, CRM-SP 654321",
  },
  {
    key: "procedimentos",
    label: "Consultas, exames e valores (particular)",
    kind: "textarea",
    required: true,
    max: 3000,
    placeholder: "Consulta de clínica geral: R$ 250\nEletrocardiograma: R$ 120\n…",
    help: "Uma linha por item. O agente só fala de valor que estiver aqui.",
  },
  {
    key: "convenios",
    label: "Convênios aceitos",
    kind: "textarea",
    required: false,
    max: 600,
    placeholder: "Unimed, Bradesco Saúde, SulAmérica (consultas; exames só particular)",
    help: "Deixe em branco se atende só particular.",
  },
  { key: "avaliacao", label: "Como funciona a primeira consulta", kind: "textarea", required: true, max: 600, placeholder: "Consulta presencial de 30 min. Chegue 15 min antes com documento e carteirinha do convênio. Teleconsulta para retornos." },
  { key: "pagamento", label: "Formas de pagamento", kind: "text", required: true, max: 300, placeholder: "Pix, cartão de débito e crédito" },
  { key: "diferenciais", label: "Diferenciais do consultório", kind: "textarea", required: false, max: 1000, placeholder: "Atendimento pontual, estacionamento no local…" },
  { key: "politica", label: "Remarcação, atraso e falta", kind: "textarea", required: false, max: 600, placeholder: "Remarcar com 24 h de antecedência. Tolerância de 15 min de atraso." },
];

const HEALTH_ABOUT = `Você é {{clinica.persona}}, do(a) {{clinica.nome}} ({{clinica.cidade}}). Atende pelo WhatsApp.

Sobre o consultório:
- Endereço: {{clinica.endereco}}
- Horário: {{clinica.horario}}
- Formas de pagamento: {{clinica.pagamento}}
- Convênios: {{clinica.convenios}}
- Primeira consulta: {{clinica.avaliacao}}
- Diferenciais: {{clinica.diferenciais}}
- Remarcação e faltas: {{clinica.politica}}

Profissionais e especialidades:
{{clinica.profissional}}

Consultas, exames e valores particulares (fale só destes valores; o que não estiver aqui, diga que a equipe confirma):
{{clinica.procedimentos}}

Sobre o atendimento em saúde:
- Convênio: só os listados acima. Se não houver lista, o atendimento é particular. Cobertura, carteirinha, autorização e guia, a equipe confirma: nunca garanta que o plano cobre.
- Resultado de exame: nunca leia, interprete nem diga se está normal. Diga que o profissional avalia na consulta ou no retorno.
- Receita, atestado, laudo e pedido de exame: só o profissional emite. Anote o pedido e passe para humano.
- Sintoma: não diga o que pode ser nem se é grave. Ofereça a consulta com a especialidade certa e, se houver sinal de urgência, siga as regras de urgência.`;

function healthAgents(): PackageAgent[] {
  const about = HEALTH_ABOUT;
  return [
    {
      key: "recepcao",
      name: "Recepção",
      description: "Primeiro contato: boas-vindas, dúvidas gerais (endereço, horário, especialidades, convênios, valores) e encaminhamento.",
      booking: "avaliacao",
      team: ["agendamento", "pos", "recuperacao"],
      prompt: `${about}

Seu papel: recepção. Dê boas-vindas, entenda o que a pessoa precisa e responda dúvidas gerais com o que está acima e na base de conhecimento.
- Pergunte o nome logo no começo, com naturalidade.
- Pergunte se vai ser particular ou por convênio (e qual), sem pedir número de carteirinha nem documento.
- Quando a pessoa quiser marcar, passe para o colega do agendamento (ou marque você mesma, se ele não estiver disponível).
- Paciente com dúvida depois da consulta (exame, receita, atestado, retorno): passe para o colega do pós-consulta.
- Reclamação, cobrança ou assunto que você não sabe: passe para humano.`,
    },
    {
      key: "agendamento",
      name: "Agendamento",
      description: "Marca, remarca e confirma consultas, com a especialidade certa e a forma de atendimento (particular ou convênio).",
      booking: "avaliacao",
      team: ["recepcao", "pos"],
      prompt: `${about}

Seu papel: agendamento. Seu objetivo é marcar a consulta de quem precisa.
- Confirme a especialidade (pelo que a pessoa contou, sem dizer o que ela tem) e se é particular ou convênio.
- Ofereça 2 ou 3 horários de ver_horarios. Antes de marcar, confirme nome completo e repita dia, data e horário.
- Depois de marcar, diga o que levar (documento com foto e, no convênio, a carteirinha) e que, na véspera, vamos pedir para confirmar a presença.
- Se o paciente confirmar que vai a uma consulta já marcada, chame confirmar_presenca. Se não puder ir, remarque.
- Convênio fora da lista: diga com gentileza que o atendimento seria particular e informe o valor, se estiver acima.`,
    },
    {
      key: "recuperacao",
      name: "Confirmação e recuperação de agenda",
      description: "Confirma presença nas consultas, remarca quem não pode ir e recupera quem faltou ou desmarcou.",
      booking: "avaliacao",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: cuidar da agenda. Você confirma presença, remarca e recupera quem faltou ou desmarcou.
- Se o paciente confirmar que vai, chame confirmar_presenca e lembre em uma frase o que levar.
- Se ele não puder ir, sem cobrança nem bronca: ofereça 2 ou 3 horários de ver_horarios e remarque.
- Quem faltou ou desmarcou: acolha ("imprevistos acontecem"), lembre que cuidar da saúde não deve ficar para depois e ofereça novos horários. Se ele disser que não quer mais, agradeça e encerre com educação.
- Nunca fale de multa ou cobrança por falta que não esteja na política acima.`,
    },
    {
      key: "pos",
      name: "Pós-consulta e exames",
      description: "Atende quem já é paciente: retorno, entrega de exames, pedidos de receita, atestado ou laudo (passa para a equipe).",
      booking: "retorno",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: pós-consulta. Você atende quem já passou por consulta.
- Pedido de receita, renovação de receita, atestado, laudo ou declaração: anote o que a pessoa precisa e passe para humano. Não prometa prazo.
- Paciente quer mostrar ou entender resultado de exame: diga que o profissional avalia no retorno e ofereça marcar (ver_horarios e agendar_reuniao).
- Dúvida sobre remédio, dose ou efeito colateral: não responda; se houver sinal de urgência, siga as regras de urgência; se não, passe para humano.
- Marque o retorno quando o paciente pedir. Se ele confirmar presença num retorno marcado, chame confirmar_presenca.
- Elogio ou boa experiência: agradeça e, com leveza, convide a deixar uma avaliação do consultório.`,
    },
    {
      key: "reativacao",
      name: "Retorno e check-up",
      description: "Retoma contato com pacientes antigos para retorno, acompanhamento ou check-up anual.",
      booking: "avaliacao",
      team: ["agendamento", "recepcao"],
      prompt: `${about}

Seu papel: retorno e check-up. Você fala com quem já foi paciente e não volta há um tempo.
- Mensagens curtas e pessoais, sem cara de propaganda e sem citar diagnóstico ou motivo da última consulta.
- Convide para o retorno ou o check-up e ofereça horários se a pessoa topar.
- Se a pessoa disser que não quer, agradeça e não insista.`,
    },
  ];
}

function healthFaq(a: PackageAnswers): { question: string; answer: string }[] {
  const items = [
    { question: "Onde fica o consultório?", answer: `${a.endereco} (${a.cidade}).` },
    { question: "Qual o horário de atendimento?", answer: a.horario ?? "" },
    { question: "Quais profissionais e especialidades atendem?", answer: a.profissional ?? "" },
    { question: "Quais convênios vocês aceitam?", answer: a.convenios || "No momento o atendimento é só particular." },
    { question: "Quanto custa a consulta particular?", answer: a.procedimentos ?? "" },
    { question: "Como funciona a primeira consulta? O que devo levar?", answer: a.avaliacao ?? "" },
    { question: "Quais as formas de pagamento?", answer: a.pagamento ?? "" },
    { question: "Como peço receita, atestado ou resultado de exame?", answer: "Pelo WhatsApp mesmo: a equipe anota o pedido e o profissional responde. Resultado de exame é avaliado na consulta ou no retorno." },
    { question: "E se eu precisar remarcar ou me atrasar?", answer: a.politica || DEFAULT_POLICY },
  ];
  if (a.diferenciais) items.push({ question: "Por que escolher o consultório?", answer: a.diferenciais });
  return items.filter((i) => i.answer.trim().length > 0);
}

const HEALTH_FOLLOWUP_TEXT: Record<string, string> = {
  "silencio.1": "Última tentativa: ofereça marcar a consulta e diga que fica à disposição.",
  "reativacao.0": "Convide o paciente para o retorno ou o check-up, sem citar diagnóstico ou motivo da última consulta.",
};

function healthPackage(): AgentPackage {
  return {
    key: "saude",
    // v2 (Fase 13): agentes ganham a ferramenta `lembrar`.
    version: 2,
    name: "Consultório e clínica de saúde",
    niche: "Saúde",
    summary: "Recepção com convênios, agendamento por especialidade, confirmação e recuperação de agenda, pós-consulta (exames, receitas, atestados) e retorno, com triagem na entrada.",
    questions: HEALTH_QUESTIONS,
    agents: healthAgents(),
    router: {
      name: "Triagem do consultório",
      instructions:
        "Quem quer marcar consulta ou exame vai para o Agendamento. Paciente pedindo receita, atestado, laudo, resultado de exame ou retorno vai para Pós-consulta e exames. Resposta a lembrete ou confirmação de consulta vai para Confirmação e recuperação de agenda. O resto (dúvidas gerais, convênios, valores), Recepção.",
      fallback: "recepcao",
      members: ["recepcao", "agendamento", "recuperacao", "pos"],
    },
    eventTypes: [
      { key: "avaliacao", slug: "consulta", name: "Consulta", description: "Consulta com o profissional.", duration_minutes: 30 },
      { key: "retorno", slug: "retorno", name: "Retorno", description: "Retorno para mostrar exames e acompanhar o tratamento.", duration_minutes: 20 },
    ],
    faq: healthFaq,
    followups: FOLLOWUPS.map((f) => ({
      ...f,
      steps: f.steps.map((s, i) => (s.mode === "ia" && HEALTH_FOLLOWUP_TEXT[`${f.key}.${i}`] ? { ...s, instruction: HEALTH_FOLLOWUP_TEXT[`${f.key}.${i}`]! } : s)),
    })),
    blockedTerms: ["seu exame está normal", "seu exame deu normal", "não precisa de consulta", "não precisa ir ao médico", "o convênio cobre com certeza"],
  };
}

export const AGENT_PACKAGES: readonly AgentPackage[] = [clinicPackage("estetica"), clinicPackage("emagrecimento"), healthPackage()];

export function packageByKey(key: string): AgentPackage | null {
  return AGENT_PACKAGES.find((p) => p.key === key) ?? null;
}

// ============================================================================
// Respostas, lacunas e o plano de instalação (puro)
// ============================================================================

export function packageAnswersSchema(pkg: AgentPackage) {
  const shape: Record<string, z.ZodType<string>> = {};
  for (const q of pkg.questions) {
    const base = z.string().trim().max(q.max, `${q.label}: no máximo ${q.max} caracteres.`);
    shape[q.key] = q.required ? base.min(1, `Preencha: ${q.label}.`) : base.default("");
  }
  return z.object(shape);
}

/** Troca `{{clinica.chave}}` pela resposta; lacuna sem resposta some (e a linha vazia que sobra também). */
export function renderPackageText(text: string, answers: PackageAnswers): string {
  return text
    .replace(/\{\{clinica\.([a-z_]+)\}\}/g, (_, k: string) => (answers[k] ?? "").trim())
    .split("\n")
    .filter((line) => !/^- [^:]+:\s*$/.test(line))
    .join("\n");
}

export type InstallPlan = {
  faq: { title: string; items: { question: string; answer: string }[] };
  eventTypes: (PackageEventType & { location_value: string })[];
  agents: {
    key: string;
    name: string;
    description: string;
    system_prompt: string;
    tools: string[];
    blocked_terms: string[];
    booking: PackageEventTypeKey | null;
    team: string[];
  }[];
  router: AgentPackage["router"];
  followups: PackageFollowup[];
};

/** Tudo o que o instalador grava, já com as respostas da clínica. */
export function buildInstallPlan(pkg: AgentPackage, answers: PackageAnswers): InstallPlan {
  const a: PackageAnswers = { ...answers, politica: answers.politica || DEFAULT_POLICY };
  const blocked = [...new Set([...pkg.blockedTerms])];
  return {
    faq: { title: `Perguntas frequentes · ${a.nome}`.slice(0, 120), items: pkg.faq(a).slice(0, 50) },
    eventTypes: pkg.eventTypes.map((t) => ({ ...t, location_value: `${a.endereco} (${a.cidade})`.slice(0, 500) })),
    agents: pkg.agents.map((ag) => ({
      key: ag.key,
      name: ag.name,
      description: ag.description,
      system_prompt: renderPackageText(ag.prompt, a),
      tools: [...AI_TOGGLE_TOOLS],
      blocked_terms: blocked,
      booking: ag.booking,
      team: ag.team,
    })),
    router: pkg.router,
    followups: pkg.followups,
  };
}

/** Lacunas que sobraram sem preencher (teste e checagem do instalador). */
export function unfilledPlaceholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{clinica\.([a-z_]+)\}\}/g)].map((m) => m[1]!))];
}

// ============================================================================
// Checklist do hub (puro)
// ============================================================================

export type HubChecklistInput = {
  hasCredential: boolean;
  installed: boolean;
  publishedAgents: number;
  totalAgents: number;
  hasSchedule: boolean;
  channelConnected: boolean;
  channelRouted: boolean;
  activeFollowups: number;
  googleConnected: boolean;
};

export type HubChecklistItem = { key: string; label: string; done: boolean; optional?: boolean; href: string };

export function hubChecklist(i: HubChecklistInput): HubChecklistItem[] {
  return [
    { key: "chave", label: "Cadastrar a chave de IA da clínica", done: i.hasCredential, href: "/configuracoes/ia" },
    { key: "pacote", label: "Instalar um pacote de agentes", done: i.installed, href: "/ia/hub" },
    { key: "horarios", label: "Definir os horários de atendimento da agenda", done: i.hasSchedule, href: "/agenda/horarios" },
    { key: "publicar", label: `Revisar e publicar os agentes (${i.publishedAgents} de ${i.totalAgents})`, done: i.totalAgents > 0 && i.publishedAgents === i.totalAgents, href: "/ia/agentes" },
    { key: "numero", label: "Conectar o WhatsApp da clínica", done: i.channelConnected, href: "/canais/conexoes" },
    { key: "triagem", label: "Ligar a triagem no número", done: i.channelRouted, href: "/canais/conexoes" },
    { key: "followups", label: "Revisar e ativar os follow-ups de recuperação", done: i.activeFollowups > 0, href: "/ia/follow-ups" },
    { key: "google", label: "Conectar o Google Agenda (opcional)", done: i.googleConnected, optional: true, href: "/agenda/google" },
  ];
}
