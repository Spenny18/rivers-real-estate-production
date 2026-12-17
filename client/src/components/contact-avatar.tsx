// A contact's round avatar: their email profile picture when they have one
// (looked up by /api/admin/contact-photo, see server/contact-photo.ts), and
// their initials otherwise. The initials show while the picture loads and
// stay if there is none, so nothing flashes or breaks.

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export function contactPhotoUrl(email: string | null | undefined): string | undefined {
  const e = (email ?? "").trim().toLowerCase();
  return e.includes("@") ? `/api/admin/contact-photo?email=${encodeURIComponent(e)}` : undefined;
}

export function ContactAvatar({
  email,
  initials,
  className,
  fallbackClassName,
}: {
  email: string | null | undefined;
  initials: string;
  /** Size and outer styling, e.g. "h-9 w-9". */
  className?: string;
  /** Styling for the initials circle, e.g. "bg-secondary text-[11px] font-medium". */
  fallbackClassName?: string;
}) {
  const src = contactPhotoUrl(email);
  return (
    <Avatar className={cn("after:hidden", className)} aria-hidden>
      {src && <AvatarImage src={src} alt="" className="object-cover" />}
      <AvatarFallback className={fallbackClassName}>{initials}</AvatarFallback>
    </Avatar>
  );
}
