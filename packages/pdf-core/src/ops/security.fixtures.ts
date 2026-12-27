import type { ProtectionPermissions } from './security';

/** Every permission granted. */
export const ALL_PERMISSIONS: ProtectionPermissions = {
  print: true,
  printHighQuality: true,
  copy: true,
  modify: true,
  annotate: true,
  form: true,
  assemble: true,
  accessibility: true,
};
