/** The addresses this device reports for itself (see LocalIdentity). */
export interface LocalAddresses {
  ipAddress?: string;
  ipAddresses?: string[];
}

/**
 * Every address this device answers on, primary first. A PC is often on several networks at once (Wi-Fi, a mobile
 * hotspot it hosts, a VPN), and the other device can only reach the one it shares.
 */
export function portalAddresses(identity: LocalAddresses | undefined): string[] {
  if (identity?.ipAddresses && identity.ipAddresses.length > 0) {
    return Array.from(new Set([identity.ipAddress, ...identity.ipAddresses].filter((ip): ip is string => !!ip)));
  }
  return [identity?.ipAddress || '127.0.0.1'];
}

/** The web portal's address on `ip`. HTTPS: the portal encrypts everything, and its port only redirects plain HTTP. */
export const portalUrl = (ip: string, port: number): string => `https://${ip}:${port}`;
