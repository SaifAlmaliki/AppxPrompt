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
      "id: string; label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; announce?: boolean (default true: the error is an alert; false when the form moves focus to its first error instead); children: (control) => ReactNode, e.g. {(control) => <Input {...control} />}",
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
    name: "CalendarDayButton",
    file: ui("calendar"),
    purpose:
      "The Calendar's own day button. Only for wrapping it through components={{ DayButton }} to add an attribute, e.g. aria-describedby pointing at a date error; define the wrapper once, outside render, so the days aren't remounted.",
    props: "DayButtonProps from react-day-picker (day, modifiers and the <button> props)",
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

/** Every file in the template's components/ui. */
export const SITE_UI_KIT_FILES: readonly string[] = [...new Set(UI_KIT.map((entry) => entry.file))]

const section = (file: string) => `components/sections/${file}.tsx`

/**
 * The sections pages are built from. Each `props` is the component's `<Name>Props` type as written in its file, with
 * whitespace collapsed. They share `NavLink = { label: string; href: string }`, `SectionImage = { src: string; alt:
 * string; width: number; height: number }` and `HeadingLevel = 2 | 3` from components/sections/types.ts; `LucideIcon` is
 * lucide-react's icon type. A section with a headingLevel sets its items' headings one level below it.
 */
export const SECTION_LIBRARY: SiteLibraryEntry[] = [
  {
    name: "SiteHeader",
    file: section("site-header"),
    purpose:
      'The site\'s header; the layouts already render it. "bar" puts the links beside the name (calm, practical sites), "centered" is a two-tier masthead with the name in the middle (editorial and luxury), "split" floats the links in a tinted track between the name and the actions (playful, friendly brands). Below md for "centered", lg for "split", and lg for "bar" (xl when it has more than 5 links) the links move into a menu. The desktop navigation shows at most 7 links ("bar", "centered") or 5 ("split"), HEADER_NAV_LIMITS in the same file; with more, the menu button stays at every width and the menu lists them all, so keep header links few.',
    props:
      '{ siteName: string; links: NavLink[]; cta?: NavLink; signIn?: NavLink; variant?: "bar" | "centered" | "split"; themeToggle?: boolean; labels: { menu: string; closeMenu: string; primaryNav: string; theme: string } }',
  },
  {
    name: "SiteFooter",
    file: section("site-footer"),
    purpose:
      'The site\'s footer; the layouts already render it. "columns" sets the name and tagline beside a column of links (fuller sites); "minimal" keeps it to one quiet line (portfolios, luxury, bold brands). Either shows a contact block (address, phone, email, hours) only when contact is passed, which the generated layouts do whenever the plan has contact details.',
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
  {
    name: "FeatureGrid",
    file: section("feature-grid"),
    purpose:
      'What a business offers or why to choose it, as a list. "list" (the default) puts the heading in a side rail beside ruled rows (longer explanations, calm and editorial sites); "cards" leads with one full-width card and sets the rest two to a row (3–5 short items, one clearly the headline); "numbered" counts items off as 01, 02… in two columns (steps, a process, reasons in order). Use a different variant each time it appears on a site. icon is a lucide-react component, e.g. icon: CalendarIcon, and is decorative.',
    props:
      '{ id?: string; eyebrow?: string; title: string; lede?: string; items: { title: string; text: string; icon?: LucideIcon }[]; variant?: "cards" | "list" | "numbered"; headingLevel?: HeadingLevel }',
  },
  {
    name: "ServiceList",
    file: section("service-list"),
    purpose:
      "A price list or menu of services: one ruled row each with the name, a line on what it is, and its length and price at the end. Give a service an href when it has its own page and the whole row links there. Prefer it to cards for anything people compare by price or time (treatments, classes, sessions, dishes).",
    props:
      "{ id?: string; eyebrow?: string; title: string; lede?: string; services: { name: string; description: string; price?: string; duration?: string; href?: string }[]; headingLevel?: HeadingLevel }",
  },
  {
    name: "Testimonials",
    file: section("testimonials"),
    purpose:
      'What clients say, each quote a figure with its name and detail. "feature" sets the first quote large beside the heading and the rest smaller beneath (one strong quote, two or three others); "grid" flows four or more quotes of different lengths through columns. Real quotes only; never invent them.',
    props:
      '{ id?: string; title: string; items: { quote: string; name: string; detail?: string }[]; variant?: "feature" | "grid"; headingLevel?: HeadingLevel }',
  },
  {
    name: "Pricing",
    file: section("pricing"),
    purpose:
      "Plans or packages as wide rows: the name and who it's for, what's included, then the price with its period and a button (from lg; at md the price and button share a row beneath). Mark at most one tier highlighted; highlightLabel is required whenever a tier is highlighted (e.g. \"Most popular\", in the site's language). It's the badge that says so in words, and without it no badge shows, leaving only the border and button to tell. For one-off prices per service use ServiceList instead.",
    props:
      "{ id?: string; eyebrow?: string; title: string; lede?: string; tiers: { name: string; price: string; period?: string; description: string; features: string[]; cta: NavLink; highlighted?: boolean }[]; note?: string; highlightLabel?: string; headingLevel?: HeadingLevel }",
  },
  {
    name: "Faq",
    file: section("faq"),
    purpose:
      "Common questions that open to their answers, one at a time, with the heading in a side rail from md up. Built on the kit's Accordion, so the questions are real buttons inside headings. Keep answers to a short paragraph; line breaks in an answer are kept.",
    props: "{ id?: string; title: string; items: { question: string; answer: string }[]; headingLevel?: HeadingLevel }",
  },
  {
    name: "Team",
    file: section("team"),
    purpose:
      "The people. List the owner or lead first: they get a large portrait with their bio beside it, and the rest follow as smaller portraits in a grid. Portrait (3:4) photos work best; a member without a photo shows by name and role alone, so pass photos for all or none.",
    props:
      "{ id?: string; eyebrow?: string; title: string; lede?: string; members: { name: string; role: string; bio?: string; image?: SectionImage }[]; headingLevel?: HeadingLevel }",
  },
  {
    name: "Gallery",
    file: section("gallery"),
    purpose:
      'Photos of the place or the work. "grid" crops them to squares, and with five or more the first is twice the size, so lead with the best photo; "masonry" flows them through columns at their own shapes, for mixed portrait and landscape work (portfolios, interiors, food). Every image needs real alt text. Until the photos exist, placeholders names each one still to come (e.g. "Treatment room"), shown after any images as a labelled, token-coloured block that assistive tech skips; swap each for an image once there is one.',
    props:
      '{ id?: string; title: string; images: SectionImage[]; placeholders?: string[]; variant?: "grid" | "masonry"; headingLevel?: HeadingLevel }',
  },
  {
    name: "BookingWidget",
    file: section("booking-widget"),
    purpose:
      'The booking form for an appointment business: services as a list of choices with their price and length, a calendar from the business\'s current date (or the "yyyy-MM-dd" today prop, if later) to maxDays ahead (default 60) with closedWeekdays (0 = Sunday) shut, the day\'s times ("HH:mm") as toggle buttons with taken[date] ones disabled and named labels.taken, then name, email, phone and notes. Pass timeZone, the business\'s IANA zone (e.g. "Europe/London"), so "today" and the times already past today (hidden; labels.noTimes when none are left) are the business\'s, not the visitor\'s; now is only for tests. labels.required is both the hidden word after each required group\'s name and the message under a missing answer, so make it "Required" in the site\'s language; labels.invalidEmail shows under an email that isn\'t one. Dates, times and the calendar follow <html lang dir>. onSubmit gets a BookingRequest = { serviceId; date (yyyy-MM-dd); time (HH:mm); name; email; phone?; notes?; website?; idempotencyKey } and must return a Promise<BookingOutcome>, where BookingOutcome = void | "taken": resolve it with "taken" when the time was booked by someone else first (a conflict on the slot), which shows labels.taken under the times, clears the time and starts a new key; reject it to show labels.error and keep what was entered (a rejected error with code "conflict", a reused key, also starts a new key). A chosen time that turns up in taken for its day is cleared. website is a honeypot that people never see, sent as typed; the server must drop any booking where it isn\'t empty (readForm does). It is a function, so pass it from a client component or as a Server Function. The widget only collects input; the server re-checks the slot and rate-limits, and the key is kept across retries of one booking, so the server must refuse a repeated idempotencyKey whose details differ (409 conflict); only an identical repeat returns the original booking.',
    props:
      "{ title: string; services: { id: string; name: string; duration?: string; price?: string }[]; times: string[]; taken?: Record<string, string[]>; today?: string; maxDays?: number; closedWeekdays?: number[]; now?: Date; timeZone?: string; onSubmit: (booking: BookingRequest) => Promise<BookingOutcome>; labels: { service: string; date: string; time: string; name: string; email: string; phone: string; notes: string; submit: string; submitting: string; success: string; error: string; taken: string; required: string; invalidEmail: string; noTimes: string }; headingLevel?: HeadingLevel }",
    client: true,
  },
  {
    name: "ContactSection",
    file: section("contact-section"),
    purpose:
      "The contact page's section: the heading and lede with the details in an <address> (address line breaks kept, the phone and email as links, opening hours as lines) beside a name, email and message form, all required: a blank one shows labels.required and an email that isn't one labels.invalidEmail, and focus moves to the first. onSubmit gets a ContactRequest = { name; email; message; website } and must return a promise: reject it to show labels.error and keep the message. website is a honeypot that people never see; the server must drop any message where it isn't empty. Like BookingWidget's, onSubmit is a function, so pass it from a client component or as a Server Function.",
    props:
      "{ title: string; lede?: string; details?: { address?: string; phone?: string; email?: string; hours?: string[] }; onSubmit: (message: ContactRequest) => Promise<void>; labels: { name: string; email: string; message: string; submit: string; submitting: string; success: string; error: string; required: string; invalidEmail: string }; headingLevel?: HeadingLevel }",
    client: true,
  },
]

/** The section library's own helpers and shared types, which pages may import but which aren't sections. */
const SECTION_HELPER_FILES = ["components/sections/form-parts.tsx", "components/sections/mobile-nav.tsx", "components/sections/nav-links.tsx", "components/sections/types.ts"]

/** Every file in the template's components/sections. */
export const SITE_SECTION_FILES: readonly string[] = [...new Set([...SECTION_LIBRARY.map((entry) => entry.file), ...SECTION_HELPER_FILES])]

/**
 * What each kit and section file exports, values and types alike, so an import of a name a file doesn't have is caught
 * before tsc runs. None has a default export. Kept equal to the template's files by a test.
 */
export const SITE_TEMPLATE_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "components/ui/accordion.tsx": ["Accordion", "AccordionContent", "AccordionItem", "AccordionTrigger"],
  "components/ui/badge.tsx": ["Badge", "badgeVariants"],
  "components/ui/button.tsx": ["Button", "buttonVariants"],
  "components/ui/calendar.tsx": ["Calendar", "CalendarDayButton"],
  "components/ui/card.tsx": ["Card", "CardContent", "CardDescription", "CardFooter", "CardHeader", "CardTitle"],
  "components/ui/checkbox.tsx": ["Checkbox"],
  "components/ui/dialog.tsx": ["Dialog", "DialogClose", "DialogContent", "DialogDescription", "DialogFooter", "DialogHeader", "DialogTitle", "DialogTrigger"],
  "components/ui/field.tsx": ["Field", "FieldControlProps"],
  "components/ui/image-placeholder.tsx": ["ImagePlaceholder"],
  "components/ui/input.tsx": ["Input"],
  "components/ui/label.tsx": ["Label"],
  "components/ui/native-select.tsx": ["NativeSelect"],
  "components/ui/section-heading.tsx": ["SectionHeading"],
  "components/ui/separator.tsx": ["Separator"],
  "components/ui/sheet.tsx": ["Sheet", "SheetClose", "SheetContent", "SheetDescription", "SheetFooter", "SheetHeader", "SheetTitle", "SheetTrigger"],
  "components/ui/skeleton.tsx": ["Skeleton"],
  "components/ui/skip-link.tsx": ["SkipLink"],
  "components/ui/textarea.tsx": ["Textarea"],
  "components/ui/theme-provider.tsx": ["ThemeProvider"],
  "components/ui/theme-toggle.tsx": ["ThemeToggle"],
  "components/sections/booking-widget.tsx": ["BookingOutcome", "BookingRequest", "BookingWidget", "BookingWidgetProps"],
  "components/sections/contact-section.tsx": ["ContactRequest", "ContactSection", "ContactSectionProps"],
  "components/sections/cta-band.tsx": ["CtaBand", "CtaBandProps"],
  "components/sections/faq.tsx": ["Faq", "FaqProps"],
  "components/sections/feature-grid.tsx": ["FeatureGrid", "FeatureGridProps"],
  "components/sections/form-parts.tsx": [
    "FieldProblem",
    "FieldProblems",
    "FormStatus",
    "SubmitButton",
    "SubmitState",
    "pageLocale",
    "problemMessage",
    "textFieldProblems",
    "useFieldProblems",
    "useMounted",
    "useSubmission",
  ],
  "components/sections/gallery.tsx": ["Gallery", "GalleryProps"],
  "components/sections/hero-editorial.tsx": ["HeroEditorial", "HeroEditorialProps"],
  "components/sections/hero-media.tsx": ["HeroMedia", "HeroMediaProps"],
  "components/sections/hero-split.tsx": ["HeroSplit", "HeroSplitProps"],
  "components/sections/hero-statement.tsx": ["HeroStatement", "HeroStatementProps"],
  "components/sections/mobile-nav.tsx": ["MobileNav", "closeWhenWide"],
  "components/sections/nav-links.tsx": ["NavLinks"],
  "components/sections/pricing.tsx": ["Pricing", "PricingProps"],
  "components/sections/service-list.tsx": ["ServiceList", "ServiceListProps"],
  "components/sections/site-footer.tsx": ["SiteFooter", "SiteFooterProps"],
  "components/sections/site-header.tsx": ["HEADER_NAV_LIMITS", "SiteHeader", "SiteHeaderProps", "barNavFrom"],
  "components/sections/team.tsx": ["Team", "TeamProps"],
  "components/sections/testimonials.tsx": ["Testimonials", "TestimonialsProps"],
  "components/sections/types.ts": ["HeadingLevel", "NavLink", "SectionImage"],
}