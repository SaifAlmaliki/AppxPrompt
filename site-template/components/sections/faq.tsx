import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { SectionHeading } from "@/components/ui/section-heading";
import { type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel } from "./types";

export type FaqProps = {
  id?: string;
  title: string;
  items: { question: string; answer: string }[];
  headingLevel?: HeadingLevel;
};

/** Questions that open to their answers, the heading in a side rail from md up. One answer is open at a time. */
function Faq({
  id,
  title,
  items,
  headingLevel = 2,
  ...rest
}: FaqProps & StampProps) {
  return (
    <section
      {...stampProps(rest)}
      id={id}
      className="container grid gap-8 py-16 md:grid-cols-12 md:gap-8 md:py-24"
    >
      <SectionHeading
        title={title}
        level={headingLevel}
        className="md:col-span-4 md:self-start lg:sticky lg:top-10"
      />
      <Accordion
        type="single"
        collapsible
        className="min-w-0 border-border border-y md:col-span-8"
      >
        {items.map((item) => (
          <AccordionItem key={item.question} value={item.question}>
            <AccordionTrigger level={headingLevel === 2 ? 3 : 4}>
              {item.question}
            </AccordionTrigger>
            <AccordionContent>
              <p className="whitespace-pre-line">{item.answer}</p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  );
}

export { Faq };
