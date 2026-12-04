import { AppFrame } from "@/components/app-shell/app-frame";
import { requireOrg } from "@/server/session";

/** Shell do app: exige login + organização + MFA conforme política. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireOrg();
  return <AppFrame session={session}>{children}</AppFrame>;
}
