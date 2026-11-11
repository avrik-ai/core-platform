export type BrandLogos = {
  /** Used in light mode, and in dark mode when `dark` isn't set. */
  light?: string;
  dark?: string;
  /** Compact form, such as for a collapsed sidebar. */
  mark?: string;
};

/** A `#rrggbb` color. Brands hold literal colors only where CSS variables can't reach, such as emails. */
export type HexColor = `#${string}`;

/** Font family names. The product loads the files with `next/font`, which sets `--font-sans` and `--font-mono`. */
export type BrandFonts = { sans?: string; mono?: string };

export type BrandEmail = {
  /** The sender's display name. Defaults to the brand's name. */
  fromName?: string;
  footer?: string;
  /** The button color in emails, which can't use CSS variables. */
  color?: HexColor;
};

/** Absolute `https:` URLs, or paths starting with `/`. `sales` must be an `https:` URL. */
export type BrandLinks = {
  docs?: string;
  support?: string;
  terms?: string;
  privacy?: string;
  /** Feature 009: where the upgrade screen sends people when a paid module gives no link of its own. */
  sales?: string;
};

/** The backgrounds module and org accent colors are checked against. Defaults to the platform's tokens. */
export type BrandBackgrounds = {
  light?: HexColor;
  dark?: HexColor;
  sidebarLight?: HexColor;
  sidebarDark?: HexColor;
};

export type BrandConfig = {
  name: string;
  logo?: BrandLogos;
  tagline?: string;
  /** A public path or absolute URL. */
  favicon?: string;
  fonts?: BrandFonts;
  email?: BrandEmail;
  links?: BrandLinks;
  /** Lets org admins set an org logo and accent color (feature 007, FR-031). Off unless set. */
  orgCustomization?: boolean;
  backgrounds?: BrandBackgrounds;
};

export type Brand = Readonly<BrandConfig>;

const HEX = /^#[0-9a-fA-F]{6}$/;

function checkHex(field: string, value: string | undefined) {
  if (value !== undefined && !HEX.test(value)) {
    throw new Error(`defineBrand: ${field} must be a #rrggbb color, not ${JSON.stringify(value)}.`);
  }
}

function checkLink(field: string, value: string | undefined) {
  if (value === undefined) return;
  const path = value.startsWith("/") && !value.startsWith("//");
  if (!path && !value.startsWith("https://")) {
    throw new Error(`defineBrand: the ${field} link must be an https: URL or a path starting with /.`);
  }
}

/** Declares a product's brand. Colors live in a separate CSS file, imported after the package stylesheet. */
export function defineBrand(config: BrandConfig): Brand {
  if (!config.name.trim()) {
    throw new Error("defineBrand: name must not be empty.");
  }
  checkHex("email.color", config.email?.color);
  for (const [key, value] of Object.entries(config.backgrounds ?? {})) checkHex(`backgrounds.${key}`, value);
  for (const [key, value] of Object.entries(config.links ?? {})) checkLink(key, value);
  if (config.links?.sales !== undefined && !config.links.sales.startsWith("https://")) {
    throw new Error("defineBrand: the sales link must be an https: URL.");
  }
  return config;
}
