import { Button } from "@/components/ui/button";
import { switchOrganizationAction } from "../actions";

export function SwitchOrgButton({ orgId, label = "Abrir" }: { orgId: string; label?: string }) {
  return (
    <form action={switchOrganizationAction}>
      <input type="hidden" name="org_id" value={orgId} />
      <Button size="sm" variant="outline" type="submit">
        {label}
      </Button>
    </form>
  );
}
