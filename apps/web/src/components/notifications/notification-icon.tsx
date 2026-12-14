import { AlertTriangleIcon, BotIcon, CalendarIcon, CheckSquareIcon, FileTextIcon, MessageSquareIcon, RepeatIcon, WorkflowIcon, ZapOffIcon } from "lucide-react";
import type { NotificationKind } from "@vendzen/core";

const ICONS: Record<NotificationKind, typeof MessageSquareIcon> = {
  conversa: MessageSquareIcon,
  ia_passou: BotIcon,
  followup: RepeatIcon,
  tarefa: CheckSquareIcon,
  reuniao: CalendarIcon,
  alerta_ia: AlertTriangleIcon,
  automacao_pausada: ZapOffIcon,
  automacao: WorkflowIcon,
  proposta: FileTextIcon,
};

/** Ícone de cada tipo de aviso (decorativo: o texto do aviso diz o que é). */
export function NotificationKindIcon({ kind, className }: { kind: NotificationKind; className?: string }) {
  const Icon = ICONS[kind] ?? MessageSquareIcon;
  return <Icon aria-hidden className={className} />;
}
