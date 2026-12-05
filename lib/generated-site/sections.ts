// What a generated site can build pages from: the site template's UI kit (components/ui) and its section library
// (components/sections). Each entry tells the model where a component lives, what it's for and what it takes.

export type SiteLibraryEntry = {
  name: string
  file: string
  purpose: string
  /** A short, hand-written summary of the props. */
  props: string
  /** The file is a client component ("use client"). */
  client?: boolean
}

const ui = (file: string) => `components/ui/${file}.tsx`

const SHEET_SIDES = 'side?: "start" | "end" (logical, so "start" is the right edge in Arabic; default "end")'

export const UI_KIT: SiteLibraryEntry[] = [
  {
    name: "Button",
    file: ui("button"),
    purpose: "The one button: actions, and links styled as buttons through asChild. Defaults to type=\"button\".",
    props: 'variant?: "default" | "outline" | "ghost" | "link" | "destructive"; size?: "default" | "lg" | "icon"; asChild?: boolean',
  },
  {
    name: "Input",
    file: ui("input"),
    purpose: "A single-line text field, 44 px tall. Email, phone, URL, password and number read left to right; other text follows what's typed.",
    props: "the <input> props; dir defaults to \"ltr\" for fixed Latin types and \"auto\" otherwise",
  },
  {
    name: "Textarea",
    file: ui("textarea"),
    purpose: "A multi-line text field for messages and notes, resizable vertically.",
    props: 'the <textarea> props; rows defaults to 4, dir to "auto"',
  },
  {
    name: "Label",
    file: ui("label"),
    purpose: "A form label. Inside Field it's added for you; use it alone next to a Checkbox.",
    props: "the <label> props; htmlFor names the control",
  },
  {
    name: "Field",
    file: ui("field"),
    purpose: "A labelled form control with an optional hint and error, wired up with aria-describedby, aria-invalid and required.",
    props:
      "id: string; label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; children: (control) => ReactNode, e.g. {(control) => <Input {...control} />}",
  },
  {
    name: "NativeSelect",
    file: ui("native-select"),
    purpose: "A styled native <select>, for choosing one option from a short list on any device.",
    props: "the <select> props; pass <option> children",
  },
  {
    name: "Checkbox",
    file: ui("checkbox"),
    purpose: "A checkbox with a 44 px hit area, for consent and yes/no choices. Pair it with a Label.",
    props: "id?: string; checked?: boolean; defaultChecked?: boolean; onCheckedChange?: (checked) => void; name?: string; required?: boolean; disabled?: boolean",
    client: true,
  },
  {
    name: "Badge",
    file: ui("badge"),
    purpose: "A small static tag: a price note, a category, \"New\". Not interactive.",
    props: 'variant?: "default" | "secondary" | "outline" | "accent"; the <span> props (never wrap a link or button in it)',
  },
  {
    name: "Card",
    file: ui("card"),
    purpose: "A bordered surface for one item: a service, a plan, a testimonial. Compose it from the Card parts.",
    props: "the <div> props",
  },
  { name: "CardHeader", file: ui("card"), purpose: "The top of a Card, holding its title and description.", props: "the <div> props" },
  {
    name: "CardTitle",
    file: ui("card"),
    purpose: "A Card's heading, an <h3> by default so it nests under a section's <h2>.",
    props: "level?: 2 | 3 | 4; the heading props",
  },
  { name: "CardDescription", file: ui("card"), purpose: "A Card's supporting line in the muted colour.", props: "the <p> props" },
  { name: "CardContent", file: ui("card"), purpose: "The body of a Card, with the Card's side padding.", props: "the <div> props" },
  { name: "CardFooter", file: ui("card"), purpose: "The bottom row of a Card, usually its actions.", props: "the <div> props" },
  {
    name: "Accordion",
    file: ui("accordion"),
    purpose: "Questions that open to answers, for FAQs. Holds AccordionItems.",
    props: 'type: "single" | "multiple"; collapsible?: boolean (with "single"); defaultValue?: string | string[]',
    client: true,
  },
  { name: "AccordionItem", file: ui("accordion"), purpose: "One question and its answer in an Accordion.", props: "value: string", client: true },
  {
    name: "AccordionTrigger",
    file: ui("accordion"),
    purpose: "The question: a button inside a heading (<h3> by default), with a chevron that turns when open.",
    props: "level?: 2 | 3 | 4 (default 3; one below the section's heading); children: ReactNode",
    client: true,
  },
  { name: "AccordionContent", file: ui("accordion"), purpose: "The answer shown when its item is open.", props: "children: ReactNode", client: true },
  {
    name: "Dialog",
    file: ui("dialog"),
    purpose: "A modal window for a short task or detail, with a trapped focus and Escape to close. Holds a DialogTrigger and a DialogContent.",
    props: "open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void",
    client: true,
  },
  { name: "DialogTrigger", file: ui("dialog"), purpose: "What opens the Dialog.", props: "asChild?: boolean (wrap a Button)", client: true },
  { name: "DialogClose", file: ui("dialog"), purpose: "Closes the Dialog, e.g. a Cancel button.", props: "asChild?: boolean", client: true },
  {
    name: "DialogContent",
    file: ui("dialog"),
    purpose: "The centred modal panel, with an overlay and a close button.",
    props: "closeLabel: string (the close button's name, in the site's language); children: ReactNode",
    client: true,
  },
  { name: "DialogHeader", file: ui("dialog"), purpose: "The top of a DialogContent: its title and description.", props: "the <div> props", client: true },
  { name: "DialogFooter", file: ui("dialog"), purpose: "The Dialog's actions, stacked on phones and in a row from md: up.", props: "the <div> props", client: true },
  { name: "DialogTitle", file: ui("dialog"), purpose: "The Dialog's heading and accessible name. Required.", props: "children: ReactNode", client: true },
  { name: "DialogDescription", file: ui("dialog"), purpose: "The Dialog's supporting text and accessible description.", props: "children: ReactNode", client: true },
  {
    name: "Sheet",
    file: ui("sheet"),
    purpose: "A panel that slides in from the side, e.g. the mobile menu. Holds a SheetTrigger and a SheetContent.",
    props: "open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void",
    client: true,
  },
  { name: "SheetTrigger", file: ui("sheet"), purpose: "What opens the Sheet.", props: "asChild?: boolean (wrap a Button)", client: true },
  { name: "SheetClose", file: ui("sheet"), purpose: "Closes the Sheet, e.g. around each menu link.", props: "asChild?: boolean", client: true },
  {
    name: "SheetContent",
    file: ui("sheet"),
    purpose: "The sliding panel, with an overlay and a close button.",
    props: `${SHEET_SIDES}; closeLabel: string (the close button's name, in the site's language); children: ReactNode`,
    client: true,
  },
  { name: "SheetHeader", file: ui("sheet"), purpose: "The top of a SheetContent: its title and description.", props: "the <div> props", client: true },
  { name: "SheetFooter", file: ui("sheet"), purpose: "The bottom of a SheetContent, pushed to the end.", props: "the <div> props", client: true },
  { name: "SheetTitle", file: ui("sheet"), purpose: "The Sheet's heading and accessible name. Required.", props: "children: ReactNode", client: true },
  { name: "SheetDescription", file: ui("sheet"), purpose: "The Sheet's supporting text.", props: "children: ReactNode", client: true },
  {
    name: "Separator",
    file: ui("separator"),
    purpose: "A thin rule between groups. Decorative unless it really divides content.",
    props: 'orientation?: "horizontal" | "vertical"; decorative?: boolean (default true)',
  },
  {
    name: "Skeleton",
    file: ui("skeleton"),
    purpose: "A pulsing placeholder block for loading states; size it with className.",
    props: "className: string",
  },
  {
    name: "Calendar",
    file: ui("calendar"),
    purpose: "A month grid for picking a date or a range, with 44 px days and arrow-key navigation.",
    props:
      'dir: "ltr" | "rtl"; mode?: "single" | "range" | "multiple"; selected?; onSelect?; disabled?: Matcher | Matcher[]; locale? (ar from "react-day-picker/locale" for Arabic); the other DayPicker props',
    client: true,
  },
  {
    name: "SectionHeading",
    file: ui("section-heading"),
    purpose: "A section's eyebrow, title (in the title size) and lede.",
    props: 'eyebrow?: ReactNode; title: ReactNode; lede?: ReactNode; level?: 1 | 2 | 3 (default 2); align?: "start" | "center"',
  },
  {
    name: "ImagePlaceholder",
    file: ui("image-placeholder"),
    purpose: "A quiet, token-coloured block that stands in for a missing photo. Hidden from assistive tech.",
    props: 'ratio: "16/9" | "4/3" | "1/1" | "3/4"; label?: string',
  },
  {
    name: "SkipLink",
    file: ui("skip-link"),
    purpose: "The \"skip to content\" link, shown only when focused. The root layout already renders it.",
    props: "href: string; children: ReactNode",
  },
  {
    name: "ThemeProvider",
    file: ui("theme-provider"),
    purpose: "next-themes' provider for sites with a light and a dark theme. The root layout already renders it.",
    props: 'attribute="class"; defaultTheme: "light" | "dark"; enableSystem?: boolean; disableTransitionOnChange?: boolean',
    client: true,
  },
  {
    name: "ThemeToggle",
    file: ui("theme-toggle"),
    purpose: "A 44 px icon button that switches light and dark, announced as a pressed toggle. Only for sites with both themes.",
    props: "label: string (e.g. \"Dark mode\", in the site's language)",
    client: true,
  },
]

const section = (file: string) => `components/sections/${file}.tsx`

/**
 * The sections pages are built from. Each `props` is the component's `<Name>Props` type as written in its file, with
 * whitespace collapsed. They share `NavLink = { label: string; href: string }`, `SectionImage = { src: string; alt:
 * string; width: number; height: number }` and `HeadingLevel = 2 | 3` from components/sections/types.ts.
 */
export const SECTION_LIBRARY: SiteLibraryEntry[] = [
  {
    name: "SiteHeader",
    file: section("site-header"),
    purpose:
      'The site\'s header; the layouts already render it. "bar" puts the links beside the name (calm, practical sites), "centered" is a two-tier masthead with the name in the middle (editorial and luxury), "split" floats the links in a tinted track between the name and the actions (playful, friendly brands). Below md (lg for "split") the links move into a menu. The desktop navigation shows at most 7 links ("bar", "centered") or 5 ("split"), HEADER_NAV_LIMITS in the same file; with more, the menu button stays at every width and the menu lists them all, so keep header links few.',
    props:
      '{ siteName: string; links: NavLink[]; cta?: NavLink; signIn?: NavLink; variant?: "bar" | "centered" | "split"; themeToggle?: boolean; labels: { menu: string; closeMenu: string; primaryNav: string; theme: string } }',
  },
  {
    name: "SiteFooter",
    file: section("site-footer"),
    purpose:
      'The site\'s footer; the layouts already render it. "columns" sets the name and tagline beside a column of links (fuller sites); "minimal" keeps it to one quiet line (portfolios, luxury, bold brands). Either shows a contact block (address, phone, email, hours) only when contact is passed, which the generated layouts don\'t do yet.',
    props:
      '{ siteName: string; tagline?: string; links: NavLink[]; contact?: { address?: string; phone?: string; email?: string; hours?: string[] }; variant?: "columns" | "minimal"; labels: { footerNav: string } }',
  },
  {
    name: "HeroSplit",
    file: section("hero-split"),
    purpose:
      "Two-column opening with a tall photo on an accent block; for service businesses with a strong image of the place or the people. Set imageSide to vary it across pages.",
    props:
      '{ eyebrow?: string; title: string; lede: string; primary: NavLink; secondary?: NavLink; image?: SectionImage; imageSide?: "start" | "end" }',
  },
  {
    name: "HeroEditorial",
    file: section("hero-editorial"),
    purpose:
      "A magazine-style opening: a heavy rule, the eyebrow in a side rail, a large headline, then a wide captioned photo; for studios, restaurants, journals and anyone with a story to tell.",
    props:
      "{ eyebrow?: string; title: string; lede: string; primary?: NavLink; image?: SectionImage; caption?: string }",
  },
  {
    name: "HeroStatement",
    file: section("hero-statement"),
    purpose:
      "Type alone, centred from md up, with an optional row of plain facts (hours, location, who it's for; never statistics); for sites without a good photo, or a confident one-line promise.",
    props:
      "{ eyebrow?: string; title: string; lede?: string; primary?: NavLink; secondary?: NavLink; details?: { label: string; value: string }[] }",
  },
  {
    name: "HeroMedia",
    file: section("hero-media"),
    purpose:
      "A wide photo with the copy on a solid panel cut into its corner; for places that sell on how they look (venues, hotels, gyms, salons). Needs a landscape photo.",
    props: "{ title: string; lede: string; primary: NavLink; image?: SectionImage }",
  },
  {
    name: "CtaBand",
    file: section("cta-band"),
    purpose:
      'A closing call to action between sections or before the footer. "solid" is a full-width band in the primary colour (one per page), "split" a bordered panel with the actions on a tinted side, "quiet" a ruled line of type with an underlined link (editorial and luxury). headingLevel 3 nests it under a section\'s h2.',
    props:
      '{ title: string; text?: string; primary: NavLink; secondary?: NavLink; variant?: "solid" | "split" | "quiet"; headingLevel?: HeadingLevel }',
  },
]
