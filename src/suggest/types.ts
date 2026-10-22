/** Text in both UI languages. */
export interface L10n {
  en: string;
  ru: string;
}

export type ArgKind = "path" | "dir" | "none";

export interface SpecOption {
  name: string[];
  description: L10n;
  /** The option takes a value (e.g. `-n 10`). */
  takesValue?: boolean;
}

export interface SpecCommand {
  name: string;
  description: L10n;
  subcommands?: SpecCommand[];
  options?: SpecOption[];
  /** What positional arguments look like; "path" by default. */
  args?: ArgKind;
}

export interface Recipe {
  id: string;
  command: string;
  description: L10n;
  tags: string[];
}

export const l = (en: string, ru: string): L10n => ({ en, ru });
