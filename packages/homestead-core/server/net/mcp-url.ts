/**
 * Which addresses an MCP server may live at.
 *
 * Unlike a URL a member pastes into an import form (`./safe-fetch`, public
 * internet only), an MCP server is added by a superuser, and the household's
 * own services are the point: Home Assistant at `homeassistant.local`, a NAS,
 * something on the tailnet. So home-network addresses are allowed. What stays
 * fenced is what no household service lives at and an attacker would want:
 *
 *   - loopback — Homestead itself (its engine, its own `/api/mcp`);
 *   - link-local — including the cloud metadata service (169.254.169.254);
 *   - "this network", multicast, and reserved space.
 *
 * Every request the MCP client makes goes through {@link mcpFetch}, which
 * re-checks the address and refuses redirects, so a server can't bounce the
 * connection somewhere fenced. An operator who runs an MCP server on the same
 * box lists its host in `HOMESTEAD_MCP_TRUSTED_HOSTS` (comma-separated), which
 * skips the address check for that host only. The DNS-rebinding caveat in
 * `./safe-fetch` applies here too.
 */

import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { parseHttpUrl, UnsafeUrlError } from './safe-fetch';

export { UnsafeUrlError } from './safe-fetch';

function isAllowedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0) return false; // "this network"
  if (a === 127) return false; // loopback: Homestead itself
  if (a === 169 && b === 254) return false; // link-local, incl. cloud metadata
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true; // public, private LAN (10/8, 172.16/12, 192.168/16), CGNAT/tailnet
}

/** Expand an IPv6 address (with optional `::` and dotted-quad tail) into 8 16-bit groups. */
function parseIPv6Groups(raw: string): number[] | null {
  const addr = raw.toLowerCase().split('%')[0];
  let work = addr;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into two hex groups.
  const dotIdx = work.lastIndexOf(':');
  if (dotIdx !== -1 && work.slice(dotIdx + 1).includes('.')) {
    const v4 = work.slice(dotIdx + 1).split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    work = `${work.slice(0, dotIdx)}:${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const parts = [...left, ...Array<string>(missing).fill('0'), ...right];
  const groups = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? parseInt(p, 16) : -1));
  return groups.some((g) => g < 0) ? null : groups;
}

function groupsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isAllowedIPv6(ip: string): boolean {
  const g = parseIPv6Groups(ip);
  if (!g) return false;
  const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // Unspecified (::) and loopback (::1)
  if (allZeroPrefix && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return false;
  // IPv4-mapped (::ffff:0:0/96) — handles both dotted and hex-canonicalized forms
  if (allZeroPrefix && g[5] === 0xffff) return isAllowedIPv4(groupsToIPv4(g[6], g[7]));
  // IPv4-translated (::ffff:0:0:0/96)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isAllowedIPv4(groupsToIPv4(g[6], g[7]));
  }
  // IPv4-compatible (::/96)
  if (allZeroPrefix && g[5] === 0) return isAllowedIPv4(groupsToIPv4(g[6], g[7]));
  // NAT64 well-known prefix (64:ff9b::/96)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isAllowedIPv4(groupsToIPv4(g[6], g[7]));
  }
  // 6to4 (2002::/16) embeds IPv4 in groups 1..2
  if (g[0] === 0x2002) return isAllowedIPv4(groupsToIPv4(g[1], g[2]));
  if ((g[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
  return true; // public and fc00::/7 unique-local (home networks)
}

/** Whether an MCP server may be reached at `ip`. */
export function isAllowedMcpAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isAllowedIPv4(ip);
  if (version === 6) return isAllowedIPv6(ip.replace(/^\[|\]$/g, ''));
  return false;
}

/** Hosts (`name` or `name:port`) an operator trusts outright: `HOMESTEAD_MCP_TRUSTED_HOSTS`. */
export function trustedMcpHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env.HOMESTEAD_MCP_TRUSTED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Parse an MCP server URL and check where it points. Throws
 * {@link UnsafeUrlError} with a message fit to show the superuser.
 */
export async function assertMcpUrl(input: string, trusted = trustedMcpHosts()): Promise<URL> {
  const url = parseHttpUrl(input);
  const host = url.hostname.toLowerCase();
  if (trusted.has(host) || trusted.has(url.host.toLowerCase())) return url;

  const literal = host.replace(/^\[|\]$/g, '');
  if (isIP(literal)) {
    if (!isAllowedMcpAddress(literal)) {
      throw new UnsafeUrlError(`MCP servers can't be at ${literal} (loopback, link-local or reserved)`);
    }
    return url;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new UnsafeUrlError(`Could not resolve ${host}`);
  }
  if (addresses.length === 0) throw new UnsafeUrlError(`Could not resolve ${host}`);
  for (const { address } of addresses) {
    if (!isAllowedMcpAddress(address)) {
      throw new UnsafeUrlError(
        `MCP servers can't be at ${host}: it resolves to ${address} (loopback, link-local or reserved)`,
      );
    }
  }
  return url;
}

/**
 * The `fetch` the MCP client uses: every request's URL is checked before it's
 * sent, and redirects are refused rather than followed.
 */
export function mcpFetch(trusted = trustedMcpHosts()): typeof fetch {
  const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const target = input instanceof Request ? input.url : String(input);
    await assertMcpUrl(target, trusted);
    // Read globalThis.fetch per call: the VM test tier installs its shim after import.
    return globalThis.fetch(input, { ...init, redirect: 'error' });
  };
  return guarded as typeof fetch;
}
