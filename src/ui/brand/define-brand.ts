export type BrandLogos = {
  /** Used in light mode, and in dark mode when `dark` isn't set. */
  light?: string;
  dark?: string;
  /** Compact form, such as for a collapsed sidebar. */
  mark?: string;
};

export type BrandConfig = {
  name: string;
  logo?: BrandLogos;
};

export type Brand = Readonly<BrandConfig>;

/** Declares a product's brand. Colors live in a separate CSS file, imported after the package stylesheet. */
export function defineBrand(config: BrandConfig): Brand {
  if (!config.name.trim()) {
    throw new Error("defineBrand: name must not be empty.");
  }
  return config;
}
