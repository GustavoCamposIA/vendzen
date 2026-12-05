"use client";

import { useActionState, useEffect } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { initialActionState, type ActionState } from "@/lib/action-state";
import { removeMemberAction, setMemberStatusAction, updateMemberRoleAction } from "../../actions";

function useResultToast(state: ActionState) {
  useEffect(() => {
    if (state.ok && state.message) toast.success(state.message);
    if (!state.ok && state.error) toast.error(state.error);
  }, [state]);
}

type Props = {
  memberId: string;
  role: string;
  status: "active" | "disabled";
  isSelf: boolean;
  canManage: boolean;
  roles: Array<{ value: string; label: string }>;
};

export function MemberActions({ memberId, role, status, isSelf, canManage, roles }: Props) {
  const [roleState, roleAction] = useActionState(updateMemberRoleAction, initialActionState);
  const [statusState, statusAction] = useActionState(setMemberStatusAction, initialActionState);
  const [removeState, removeAction] = useActionState(removeMemberAction, initialActionState);
  useResultToast(roleState);
  useResultToast(statusState);
  useResultToast(removeState);

  if (!canManage && !isSelf) return null;

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canManage ? (
        <>
          <form action={roleAction} className="flex items-center gap-1">
            <input type="hidden" name="member_id" value={memberId} />
            <label className="sr-only" htmlFor={`role-${memberId}`}>
              Papel
            </label>
            <select
              id={`role-${memberId}`}
              name="role"
              defaultValue={role}
              className="border-input bg-card shadow-field h-8 rounded-md border px-2 text-sm"
              onChange={(e) => e.currentTarget.form?.requestSubmit()}
            >
              {roles.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </form>
          <form action={statusAction}>
            <input type="hidden" name="member_id" value={memberId} />
            <input type="hidden" name="status" value={status === "active" ? "disabled" : "active"} />
            <Button size="sm" variant="outline" type="submit">
              {status === "active" ? "Desativar" : "Reativar"}
            </Button>
          </form>
        </>
      ) : null}
      <form
        action={removeAction}
        onSubmit={(e) => {
          if (!confirm(isSelf ? "Sair desta organização?" : "Remover esta pessoa da organização?")) e.preventDefault();
        }}
      >
        <input type="hidden" name="member_id" value={memberId} />
        <Button size="sm" variant="destructive" type="submit">
          {isSelf ? "Sair" : "Remover"}
        </Button>
      </form>
    </div>
  );
}
