/**
 * The account that owns the build.
 *
 * There is no server to ask. The entitlements function has never been deployed,
 * so a tier here comes from a redeemed code or a trial, and neither survives a
 * cleared browser or follows you to another device. This is the gap that fills:
 * the account that owns Simtoad gets everything, everywhere, without redeeming
 * anything.
 *
 * The address is not in this file. The repository is public and its bundle is
 * served to anyone, so an email written here would be published, and a private
 * address is not something to publish for a convenience. Only a digest of it
 * ships, and the comparison happens on the device against the address the
 * session already holds.
 *
 * Be clear-eyed about what that is, in the same terms as the redemption codes
 * above it: obfuscation, not security. Somebody who reads the bundle can see
 * that an owner check exists and could edit their own copy to pass it. What
 * they would get is the paid features on their own device, which anybody
 * determined can already give themselves by editing local storage. It exposes
 * no other account's data and bills nobody. The real fix is the same one the
 * codes are waiting on: a verifier that decides this server-side.
 */
import type { Entitlements } from './tiers';

/** FNV-1a, 32-bit — the same digest the redemption codes use. */
export function digest(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Digests of the accounts that own the build. */
const OWNERS = new Set(['a9b4972f']);

/**
 * Is this the owner? Null, undefined and a signed-out session are all "no":
 * the check is on a real address from a real session, never on nothing.
 */
export function isOwner(email: string | null | undefined): boolean {
  if (!email) return false;
  return OWNERS.has(digest(email.trim().toLowerCase()));
}

/**
 * Everything, with no meter.
 *
 * Deliberately written out rather than spread from the top tier: Desk sells an
 * eight-leg parlay, and the owner's build runs the fifteen the performance
 * tracker is built around. Spreading would have quietly inherited the eight and
 * the cap would have been a mystery later.
 */
export const OWNER_ENTITLEMENTS: Entitlements = {
  simsPerDay: Infinity,
  simDepth: 50000,
  edgeBoardDepth: Infinity,
  crossSportPicks: Infinity,
  lockOfDay: true,
  historyDays: 36500,
  calibration: true,
  props: true,
  parlayLegs: 15,
  lineMoves: true,
  lab: true,
  shareCards: 'branded',
  follows: Infinity,
  apiAccess: true,
  customWeights: true,
};
