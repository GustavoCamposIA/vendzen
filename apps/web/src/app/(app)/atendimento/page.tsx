import { MessagesSquareIcon } from "lucide-react";
import { InboxLayout, parseInboxSearch, type InboxSearch } from "@/components/inbox/inbox-layout";
import { requireOrg } from "@/server/session";

export const metadata = { title: "Atendimento" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<InboxSearch> }) {
  const { ctx } = await requireOrg("inbox.read");
  const filters = parseInboxSearch(await searchParams);
  return (
    <InboxLayout ctx={ctx} filters={filters}>
      <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm">
        <MessagesSquareIcon className="size-8" aria-hidden />
        <h1 className="text-foreground text-base font-medium">Atendimento</h1>
        <p>Escolha uma conversa na lista. Mensagens novas aparecem sozinhas.</p>
      </div>
    </InboxLayout>
  );
}
