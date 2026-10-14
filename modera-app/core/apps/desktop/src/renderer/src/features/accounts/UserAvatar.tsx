import { UserRound } from "@modera/ui/icons";
import type { UserAccount } from "@modera/contracts";
export function UserAvatar({ user }: { user: UserAccount | null }) {
  return (
    <span className="user-avatar">
      {user?.avatar ? (
        <img src={user.avatar} alt="" />
      ) : (
        <UserRound size={22} />
      )}
    </span>
  );
}
