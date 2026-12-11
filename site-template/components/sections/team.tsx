import Image from "next/image";

import { SectionHeading } from "@/components/ui/section-heading";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel, SectionImage } from "./types";

export type TeamProps = {
  id?: string;
  eyebrow?: string;
  title: string;
  lede?: string;
  members: { name: string; role: string; bio?: string; image?: SectionImage }[];
  headingLevel?: HeadingLevel;
};

/**
 * The people. The first member (the owner or lead) gets a large portrait with their bio beside it; the rest follow in
 * a tighter grid of smaller portraits. A member without a photo is shown by name alone, never a stand-in.
 */
function Team({
  id,
  eyebrow,
  title,
  lede,
  members,
  headingLevel = 2,
  ...rest
}: TeamProps & StampProps) {
  const ItemHeading = headingLevel === 2 ? "h3" : "h4";
  return (
    <section
      {...stampProps(rest)}
      id={id}
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      <SectionHeading
        eyebrow={eyebrow}
        title={title}
        lede={lede}
        level={headingLevel}
      />
      <ul className="grid grid-cols-1 gap-x-6 gap-y-10 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
        {members.map((member, index) => {
          const lead = index === 0;
          return (
            <li
              key={`${member.name} ${member.role}`}
              className={cn(
                "flex min-w-0 flex-col gap-4",
                lead &&
                  "border-border border-b pb-10 sm:col-span-2 md:col-span-3 md:grid md:grid-cols-12 md:items-end md:gap-8 lg:col-span-4",
              )}
            >
              {member.image ? (
                <Image
                  src={member.image.src}
                  alt={member.image.alt}
                  width={member.image.width}
                  height={member.image.height}
                  sizes={
                    lead
                      ? "(min-width: 72rem) 27rem, (min-width: 48rem) 40vw, 100vw"
                      : "(min-width: 72rem) 16rem, (min-width: 64rem) 22vw, (min-width: 48rem) 30vw, (min-width: 40rem) 50vw, 100vw"
                  }
                  className={cn(
                    "aspect-3/4 h-auto w-full rounded-lg object-cover",
                    lead && "md:col-span-5",
                  )}
                />
              ) : null}
              <div
                className={cn(
                  "flex min-w-0 flex-col gap-1",
                  lead && "gap-3",
                  lead &&
                    (member.image
                      ? "md:col-span-7"
                      : "max-w-prose md:col-span-12"),
                )}
              >
                <ItemHeading
                  className={cn(
                    "min-w-0 leading-snug",
                    lead ? "font-display text-xl" : "text-lg",
                  )}
                >
                  {member.name}
                </ItemHeading>
                <p className="text-muted-foreground">{member.role}</p>
                {member.bio ? (
                  <p
                    className={cn(
                      "max-w-prose",
                      lead ? "pt-2 text-lg" : "text-muted-foreground text-sm",
                    )}
                  >
                    {member.bio}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export { Team };
