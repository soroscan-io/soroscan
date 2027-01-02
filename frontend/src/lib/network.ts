export type NetworkId = "mainnet" | "testnet" | "futurenet";

export interface NetworkConfig {
  id: NetworkId;
  label: string;
  /** what tells one network from another in all that is signed or derived */
  passphrase: string;
  horizonUrls: string[];
  rpcUrls: string[];
  /** soroscan's own index of contract invocations; empty = not indexed */
  indexerUrls: string[];
  /** where soroscan tells how a transaction was signed; empty = not here */
  signatureUrls: string[];
  /** where soroscan follows money to all of its ends; empty = not here */
  trailUrls: string[];
  /** soroscan's own list of names and reports; empty = none here */
  labelUrls: string[];
  /** the contract that lets other contracts hold and move XLM */
  xlmContract: string;
}

// only where somebody runs the table of transfers
const TRAIL_URL = import.meta.env.VITE_TRAIL_URL;

// URL order is the failover order; none of the public endpoints carry an SLA
export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  mainnet: {
    id: "mainnet",
    label: "Mainnet",
    passphrase: "Public Global Stellar Network ; September 2015",
    horizonUrls: [
      "https://horizon.stellar.org",
      "https://horizon.stellar.lobstr.co",
    ],
    rpcUrls: [
      "https://mainnet.sorobanrpc.com",
      "https://rpc.ankr.com/stellar_soroban",
      "https://soroban-rpc.mainnet.stellar.gateway.fm",
      "https://stellar.api.onfinality.io/public",
    ],
    indexerUrls: ["https://api.soroscan.io"],
    signatureUrls: ["https://api.soroscan.io"],
    trailUrls: TRAIL_URL ? [TRAIL_URL] : [],
    labelUrls: [
      "https://soroscan-io.github.io/directory",
      // where the list was before, as long as it still is
      "https://soroscan-io.github.io/address-labels",
    ],
    xlmContract: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
  },
  testnet: {
    id: "testnet",
    label: "Testnet",
    passphrase: "Test SDF Network ; September 2015",
    horizonUrls: ["https://horizon-testnet.stellar.org"],
    rpcUrls: ["https://soroban-testnet.stellar.org"],
    indexerUrls: [],
    signatureUrls: ["https://api.soroscan.io/testnet"],
    trailUrls: [],
    labelUrls: [],
    xlmContract: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  },
  futurenet: {
    id: "futurenet",
    label: "Futurenet",
    passphrase: "Test SDF Future Network ; October 2022",
    horizonUrls: ["https://horizon-futurenet.stellar.org"],
    rpcUrls: ["https://rpc-futurenet.stellar.org"],
    indexerUrls: [],
    signatureUrls: [],
    trailUrls: [],
    labelUrls: [],
    xlmContract: "CB64D3G7SM2RTH6JSGG34DDTFTQ5CFDKVDZJZSODMCX4NJ2HV2KN7OHT",
  },
};

export const NETWORK_IDS = Object.keys(NETWORKS) as NetworkId[];

export const DEFAULT_NETWORK: NetworkId = "mainnet";

// bare domain = mainnet, a network.* subdomain otherwise.
// The query param covers local dev and preview deploys without DNS.
const SUBDOMAIN_HOSTS: Record<NetworkId, string> = {
  mainnet: "soroscan.io",
  testnet: "testnet.soroscan.io",
  futurenet: "futurenet.soroscan.io",
};

export function resolveNetwork(hostname: string, search: string): NetworkId {
  if (hostname.startsWith("testnet.")) return "testnet";
  if (hostname.startsWith("futurenet.")) return "futurenet";
  const param = new URLSearchParams(search).get("network");
  if (param === "testnet" || param === "futurenet") return param;
  return DEFAULT_NETWORK;
}

export const ACTIVE_NETWORK: NetworkId = resolveNetwork(
  window.location.hostname,
  window.location.search,
);

/**
 * Whether what happens on the network is worth finding with a search. Testnet
 * starts over a few times a year, and its transactions, accounts and ledgers
 * are gone then.
 */
export const IS_LASTING = ACTIVE_NETWORK !== "testnet";

const onNetworkSubdomain =
  window.location.hostname.startsWith("testnet.") ||
  window.location.hostname.startsWith("futurenet.");

/**
 * Internal navigation target that keeps the selected network in the URL,
 * so a shared link always opens on the sender's network.
 */
export function appPath(path: string): string {
  if (ACTIVE_NETWORK !== DEFAULT_NETWORK && !onNetworkSubdomain) {
    return (
      path + (path.includes("?") ? "&" : "?") + `network=${ACTIVE_NETWORK}`
    );
  }
  return path;
}

/**
 * URL that opens the current page on `target`: a dedicated subdomain in
 * production, a query param for local dev and preview deploys.
 */
export function networkUrl(
  location: { hostname: string; pathname: string; search: string },
  target: NetworkId,
): string {
  const params = new URLSearchParams(location.search);
  params.delete("network");
  if (location.hostname.endsWith("soroscan.io")) {
    const query = params.toString();
    return `https://${SUBDOMAIN_HOSTS[target]}${location.pathname}${query ? "?" + query : ""}`;
  }
  if (target !== DEFAULT_NETWORK) {
    params.set("network", target);
  }
  const query = params.toString();
  return `${location.pathname}${query ? "?" + query : ""}`;
}
