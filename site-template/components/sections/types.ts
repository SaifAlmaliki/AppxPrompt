// Shapes the sections share. Every one is plain data, so it can cross into client components.

export type NavLink = { label: string; href: string };

export type SectionImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

export type HeadingLevel = 2 | 3;
