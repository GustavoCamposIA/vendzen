/** Cor do selo da situação da reunião (Fase 8a). */
export function bookingStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "agendada") return "default";
  if (status === "cancelada" || status === "nao_compareceu") return "destructive";
  return "secondary";
}
