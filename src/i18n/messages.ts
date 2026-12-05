// The live message table that t() reads. The startup catalogs are in it from the start; a lazily loaded
// area (tools, files, settings, onboarding) adds its own catalog when its code loads, so those strings stay
// out of the startup bundle. Kept apart from index.ts so a catalog can register without a circular import.
import { en, type PluralForms } from './en';

export const messages: Record<string, string | PluralForms> = { ...en };

export function registerMessages(catalog: Record<string, string | PluralForms>): void {
  Object.assign(messages, catalog);
}
