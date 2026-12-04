import type { OfficeState } from "@vendzen/core";

/**
 * Pixel art do escritório (Fase 7, ADR 0030), desenhada no código: nada de imagens de terceiros.
 * A sala tem 64×48 pixels lógicos; o <canvas> é ampliado pelo CSS com `image-rendering: pixelated`.
 * Cores da marca vêm do tema (variáveis CSS); pele, cabelo e madeira são fixas.
 */

export const ROOM_W = 64;
export const ROOM_H = 48;

export type Theme = {
  primary: string;
  highlight: string;
  accent: string;
  muted: string;
  background: string;
  bubble: string;
  destructive: string;
  border: string;
};

export type Look = { hair: number; shirt: number; skin: number; plant: number };

const HAIR = ["#2b1d14", "#5a3a22", "#c58c3a", "#1f1f2e", "#8a3b2e", "#9aa0a6"];
const SKIN: [string, string][] = [
  ["#f2c9a0", "#d9a87c"],
  ["#d9a074", "#b97f55"],
  ["#a8714a", "#8a5a38"],
  ["#6e4a32", "#583a27"],
];
/** A primeira camisa usa a cor da marca. */
const SHIRTS = ["", "#3b6fb6", "#b5487a", "#d98a2b", "#5b5bb5", "#2f8f83"];
const WOOD = "#a8743f";
const WOOD_DARK = "#7a5128";
const INK = "#1d2a26";
const PANTS = "#2d3440";
const SHOES = "#1a1a1a";
const WHITE = "#f7faf8";
const GLASS = "#bfe3f2";
const METAL = "#8f9aa3";

// Bonequinho sentado (12×14) atrás da mesa: só o tronco aparece. Letras = cores, "." = vazio.
// H cabelo · S pele · s sombra da pele · E olho · M boca · T camisa · t sombra da camisa
const SEATED_TYPING_A = [
  "...HHHHHH...",
  "..HHHHHHHH..",
  "..HHSSSSHH..",
  "..HSSSSSSH..",
  "..SSESSESS..",
  "..sSSSSSSs..",
  "...SSMMSS...",
  "....ssss....",
  "..TTTTTTTT..",
  ".TTTTTTTTTT.",
  ".TTttTTttTT.",
  ".TT.TTTT.TT.",
  ".SS.TTTT.SS.",
  "....TTTT....",
];
const SEATED_TYPING_B = [...SEATED_TYPING_A.slice(0, 11), ".SS.TTTT.TT.", "....TTTT.SS.", "....TTTT...."];
const SEATED_ARMS_CROSSED = [
  ...SEATED_TYPING_A.slice(0, 6),
  "...SSSSSS...",
  "....ssss....",
  "..TTTTTTTT..",
  ".TTTTTTTTTT.",
  ".TSSSSSSSST.",
  ".TTtSSSStTT.",
  ".TT.TTTT.TT.",
  "....TTTT....",
];
const SEATED_WORRIED = SEATED_TYPING_A.map((row, i) => (i === 6 ? "...SMSSMS..." : row));

// Em pé (10×20): pausa para o café, ou levando a pasta para a equipe.
const STANDING = [
  "..HHHHHH..",
  ".HHHHHHHH.",
  ".HHSSSSHH.",
  ".HSSSSSSH.",
  ".SSESSESS.",
  ".sSSSSSSs.",
  "..SSMMSS..",
  "...ssss...",
  ".TTTTTTTT.",
  "TTTTTTTTTT",
  "TTtTTTTtTT",
  "TT.TTTT.TT",
  "SS.TTTT.SS",
  "..PPPPPP..",
  "..PPPPPP..",
  "..PP..PP..",
  "..PP..PP..",
  "..PP..PP..",
  ".KKK..KKK.",
  "..........",
];
const STANDING_STEP = [...STANDING.slice(0, 15), "...PPPP...", "...PPPP...", "...PPPP...", "...KKKK...", ".........."];

type Ctx = CanvasRenderingContext2D;

const rect = (c: Ctx, color: string, x: number, y: number, w: number, h: number) => {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
};

function sprite(c: Ctx, rows: string[], x: number, y: number, look: Look, theme: Theme) {
  const [skin, skinShadow] = SKIN[look.skin] ?? SKIN[0]!;
  const shirt = SHIRTS[look.shirt] || theme.primary;
  const colors: Record<string, string> = {
    H: HAIR[look.hair] ?? HAIR[0]!,
    S: skin,
    s: skinShadow,
    E: INK,
    M: "#9c4a3c",
    T: shirt,
    t: shade(shirt),
    P: PANTS,
    K: SHOES,
  };
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      const color = colors[row[i]!];
      if (color) rect(c, color, x + i, y + j, 1, 1);
    }
  });
}

/** Escurece uma cor #rrggbb (sombra da camisa). Outras notações passam como estão. */
function shade(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1]!, 16);
  const f = (v: number) => Math.max(0, Math.round(v * 0.72));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

function room(c: Ctx, theme: Theme, look: Look, frame: number) {
  // Parede e rodapé.
  rect(c, theme.accent, 0, 0, ROOM_W, 18);
  rect(c, theme.primary, 0, 17, ROOM_W, 1);
  // Piso quadriculado.
  for (let y = 18; y < ROOM_H; y += 6) {
    for (let x = 0; x < ROOM_W; x += 6) rect(c, ((x + y) / 6) % 2 === 0 ? theme.muted : theme.background, x, y, 6, 6);
  }
  // Janela com nuvem que passa devagar.
  rect(c, theme.primary, 3, 3, 15, 11);
  rect(c, GLASS, 4, 4, 13, 9);
  const cloud = 4 + ((frame >> 2) % 16);
  if (cloud < 15) {
    rect(c, WHITE, cloud, 6, 3, 1);
    rect(c, WHITE, cloud - 1, 7, 5, 1);
  }
  rect(c, theme.primary, 10, 4, 1, 9);
  // Quadro na parede.
  rect(c, theme.border, 41, 3, 19, 11);
  rect(c, WHITE, 42, 4, 17, 9);
  rect(c, theme.primary, 44, 9, 2, 3);
  rect(c, theme.primary, 47, 7, 2, 5);
  rect(c, theme.highlight, 50, 5, 2, 7);
  rect(c, theme.primary, 53, 8, 2, 4);
  // Planta (três formatos).
  rect(c, WOOD_DARK, 4, 33, 6, 5);
  rect(c, WOOD, 5, 32, 4, 1);
  const leaf = theme.primary;
  if (look.plant === 0) {
    rect(c, leaf, 5, 25, 4, 7);
    rect(c, leaf, 3, 27, 2, 3);
    rect(c, leaf, 9, 26, 2, 3);
  } else if (look.plant === 1) {
    rect(c, leaf, 6, 22, 2, 10);
    rect(c, leaf, 4, 26, 2, 2);
    rect(c, leaf, 8, 24, 2, 2);
  } else {
    rect(c, leaf, 4, 28, 6, 4);
    rect(c, theme.highlight, 6, 27, 2, 1);
  }
  // Máquina de café.
  rect(c, METAL, 52, 19, 8, 13);
  rect(c, INK, 53, 21, 6, 3);
  rect(c, theme.highlight, 54, 22, 1, 1);
  rect(c, WHITE, 55, 27, 2, 2);
  rect(c, WOOD_DARK, 51, 32, 10, 6);
}

function chair(c: Ctx) {
  rect(c, "#3c4650", 25, 13, 14, 10);
  rect(c, "#2c343c", 25, 13, 14, 1);
}

function desk(c: Ctx) {
  rect(c, WOOD, 16, 22, 28, 4);
  rect(c, WOOD_DARK, 16, 26, 28, 1);
  rect(c, WOOD_DARK, 17, 27, 2, 9);
  rect(c, WOOD_DARK, 41, 27, 2, 9);
}

/** Notebook visto por trás, com o brilho da tela pela borda. */
function laptop(c: Ctx, glow: string | null) {
  rect(c, "#4b5560", 28, 17, 9, 6);
  rect(c, glow ?? "#3a424a", 28, 16, 9, 1);
  if (glow) rect(c, glow, 32, 19, 1, 1);
  rect(c, "#2c343c", 27, 22, 11, 1);
}

function bubble(c: Ctx, x: number, y: number, body: (bx: number, by: number) => void) {
  rect(c, WHITE, x, y, 11, 6);
  rect(c, WHITE, x + 2, y + 6, 2, 1);
  rect(c, WHITE, x + 2, y + 7, 1, 1);
  body(x, y);
}

function sign(c: Ctx, color: string) {
  rect(c, color, 20, 28, 10, 5);
  rect(c, WHITE, 22, 30, 6, 1);
}

function darken(c: Ctx, alpha: number) {
  c.fillStyle = `rgba(8, 16, 14, ${alpha})`;
  c.fillRect(0, 0, ROOM_W, ROOM_H);
}

/** Desenha a sala inteira num quadro da animação. `frame` cresce ~6 vezes por segundo. */
export function drawRoom(c: Ctx, state: OfficeState, look: Look, theme: Theme, frame: number) {
  c.clearRect(0, 0, ROOM_W, ROOM_H);
  room(c, theme, look, frame);
  const even = frame % 2 === 0;

  switch (state) {
    case "thinking": {
      chair(c);
      sprite(c, frame % 2 === 0 ? SEATED_TYPING_A : SEATED_TYPING_B, 26, 9, look, theme);
      desk(c);
      laptop(c, theme.highlight);
      bubble(c, 39, 2, (bx, by) => {
        const dots = (frame % 4) + 1;
        for (let k = 0; k < Math.min(dots, 3); k++) rect(c, INK, bx + 2 + k * 3, by + 3, 1, 1);
      });
      return;
    }
    case "attending": {
      chair(c);
      sprite(c, frame % 4 < 2 ? SEATED_TYPING_A : SEATED_TYPING_B, 26, 9, look, theme);
      desk(c);
      laptop(c, theme.bubble);
      // Papéis na mesa.
      rect(c, WHITE, 38, 21, 5, 1);
      rect(c, WHITE, 39, 20, 4, 1);
      return;
    }
    case "handoff": {
      chair(c);
      desk(c);
      laptop(c, theme.bubble);
      // Leva a pasta até a porta (borda da sala) e volta.
      const x = 30 + ((frame * 2) % 26);
      sprite(c, even ? STANDING : STANDING_STEP, x, 22, look, theme);
      rect(c, theme.highlight, x + 6, 33, 5, 4);
      rect(c, WOOD_DARK, x + 6, 33, 5, 1);
      return;
    }
    case "error": {
      chair(c);
      sprite(c, SEATED_WORRIED, 26, 9, look, theme);
      desk(c);
      laptop(c, even ? theme.destructive : "#3a424a");
      bubble(c, 39, 2, (bx, by) => {
        rect(c, theme.destructive, bx + 5, by + 1, 1, 2);
        rect(c, theme.destructive, bx + 5, by + 4, 1, 1);
      });
      return;
    }
    case "budget": {
      chair(c);
      sprite(c, SEATED_ARMS_CROSSED, 26, 9, look, theme);
      desk(c);
      laptop(c, null);
      sign(c, theme.destructive);
      return;
    }
    case "no_key": {
      chair(c);
      sprite(c, SEATED_ARMS_CROSSED, 26, 9, look, theme);
      desk(c);
      laptop(c, null);
      darken(c, 0.55);
      // Só a placa acende.
      sign(c, theme.destructive);
      return;
    }
    case "paused": {
      chair(c);
      desk(c);
      laptop(c, null);
      darken(c, 0.55);
      return;
    }
    case "draft": {
      // Agente novo: a mesa está pronta e as caixas ainda não foram abertas.
      chair(c);
      desk(c);
      rect(c, "#c79a5b", 22, 33, 9, 6);
      rect(c, "#a87d43", 22, 35, 9, 1);
      rect(c, "#c79a5b", 33, 35, 7, 4);
      return;
    }
    case "idle": {
      chair(c);
      desk(c);
      laptop(c, null);
      // Tomando café ao lado da máquina, bebericando de vez em quando.
      sprite(c, STANDING, 44, 18, look, theme);
      const sip = frame % 8 < 2;
      if (sip) rect(c, WHITE, 50, 24, 2, 2);
      else rect(c, WHITE, 52, 29, 2, 2);
      return;
    }
  }
}

/** Lê as cores do tema no navegador (canvas não entende variáveis CSS). */
export function readTheme(el: Element): Theme {
  const s = getComputedStyle(el);
  const v = (name: string, fallback: string) => s.getPropertyValue(name).trim() || fallback;
  return {
    primary: v("--primary", "#0b4f3f"),
    highlight: v("--highlight", "#b9f27c"),
    accent: v("--accent", "#dcefe3"),
    muted: v("--muted", "#e6f0ea"),
    background: v("--background", "#edf5ef"),
    bubble: v("--bubble-out", "#e3f7d4"),
    destructive: v("--destructive", "#c0352b"),
    border: v("--border", "#d3e3d9"),
  };
}
