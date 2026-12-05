// The English catalog. The startup areas (common, nav, devices) are merged here; every other area registers itself
// when the code that shows it loads (see ../messages.ts), so its strings stay out of the startup bundle.
// AllMessages is the type of every key, eager or lazy, so a missing key is still a compile error.
import { common } from './common';
import { nav } from './nav';
import { devices } from './devices';
import type { notifications } from './notifications';
import type { commands } from './commands';
import type { settings } from './settings';
import type { onboarding } from './onboarding';
import type { files } from './files';
import type { tools } from './tools';
import type { joystick } from './joystick';
import type { control } from './control';
import type { remote } from './remote';
import type { walkie } from './walkie';

/** A message whose wording depends on a count; picked with Intl.PluralRules. */
export interface PluralForms {
  zero?: string;
  one?: string;
  other: string;
}

export type Catalog = Record<string, string | PluralForms>;

export const en = {
  ...common,
  ...nav,
  ...devices,
} satisfies Catalog;

export type AllMessages = typeof en &
  typeof notifications &
  typeof commands &
  typeof settings &
  typeof onboarding &
  typeof files &
  typeof tools &
  typeof joystick &
  typeof control &
  typeof remote &
  typeof walkie;
